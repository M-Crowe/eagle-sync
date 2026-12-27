use crate::store::PairedDevice;
use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use core_protocol::{
    BatchUpdateItemsRequest, CreateNoteRequest, CreateNoteResponse, DeviceInfo, DuplicateCandidate,
    DuplicateCheckRequest, DuplicateCheckResponse, ItemExifResponse, LibraryMeta,
    PagedItemsResponse, UpdateItemRequest, UpdateItemResponse, UploadMeta, HEADER_AUTH_TOKEN,
    HEADER_UPLOAD_META,
};
use futures_util::future::join_all;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::io::AsyncWriteExt;
use tokio::sync::Semaphore;
use tokio_util::io::ReaderStream;
use uuid::Uuid;

pub const EVENT_UPLOAD_PROGRESS: &str = "upload-progress";
pub const EVENT_DOWNLOAD_PROGRESS: &str = "download-progress";
const MAX_CONCURRENT_TRANSFERS: usize = 5;

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct UploadFileInput {
    pub path: String,
    pub filename: Option<String>,
    pub meta: Option<UploadMetaInput>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UploadMetaInput {
    pub folders: Vec<String>,
    pub tags: Vec<String>,
    pub star: u8,
    pub annotation: String,
    pub website: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadProgressEvent {
    pub batch_id: String,
    pub file_path: String,
    pub filename: String,
    pub sent_bytes: u64,
    pub total_bytes: u64,
    pub overall_sent_bytes: u64,
    pub overall_total_bytes: u64,
    pub speed_mbps: f64,
    pub status: String,
    pub task_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadFileResult {
    pub file_path: String,
    pub filename: String,
    pub ok: bool,
    pub task_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadBatchResult {
    pub batch_id: String,
    pub results: Vec<UploadFileResult>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct DownloadItemInput {
    pub id: String,
    pub filename: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadProgressEvent {
    pub batch_id: String,
    pub item_id: String,
    pub filename: String,
    pub received_bytes: u64,
    pub total_bytes: u64,
    pub overall_received_bytes: u64,
    pub speed_mbps: f64,
    pub status: String,
    pub path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct StreamAckResponse {
    #[serde(default)]
    ok: bool,
    task_id: Option<String>,
    error: Option<String>,
}

pub fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .expect("failed to build reqwest client")
}

pub fn base_url(ip: &str, port: u16) -> String {
    let trimmed = ip.trim();
    if trimmed.contains(':') && !trimmed.starts_with('[') {
        format!("http://[{}]:{}", trimmed, port)
    } else {
        format!("http://{}:{}", trimmed, port)
    }
}

pub fn encode_upload_meta_header(meta: &UploadMeta) -> Result<String, String> {
    let json = serde_json::to_vec(meta)
        .map_err(|e| format!("failed to serialize UploadMeta: {}", e))?;
    Ok(STANDARD.encode(json))
}

pub fn decode_base64_bytes(raw: &str) -> Result<Vec<u8>, String> {
    let clean = raw
        .trim()
        .split_once(";base64,")
        .map(|(_, b)| b)
        .unwrap_or(raw.trim());
    STANDARD
        .decode(clean)
        .or_else(|_| STANDARD_NO_PAD.decode(clean))
        .or_else(|_| URL_SAFE.decode(clean))
        .or_else(|_| URL_SAFE_NO_PAD.decode(clean))
        .map_err(|e| format!("invalid base64 payload: {}", e))
}

pub fn resolve_upload_filename(path: &str, explicit: Option<&str>) -> String {
    if let Some(name) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return name.to_string();
    }
    Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("upload.bin")
        .to_string()
}

pub fn sanitize_filename(name: &str, fallback_id: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.').trim();
    if trimmed.is_empty() {
        format!("{}.bin", fallback_id)
    } else {
        trimmed.to_string()
    }
}

fn calc_speed_mbps(bytes: u64, started: Instant) -> f64 {
    let secs = started.elapsed().as_secs_f64();
    if secs <= 0.001 || bytes == 0 {
        return 0.0;
    }
    ((bytes as f64) / secs) / (1024.0 * 1024.0)
}

pub async fn ping_device(
    client: &reqwest::Client,
    ip: &str,
    port: u16,
    token: &str,
) -> Result<DeviceInfo, String> {
    let url = format!("{}/v2/ping", base_url(ip, port));
    let resp = client
        .get(&url)
        .header(HEADER_AUTH_TOKEN, token.trim())
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| format!("connection to {} failed: {}", url, e))?;

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Unauthorized: invalid pairing token".to_string());
    }
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("ping failed ({}): {}", status, text));
    }
    resp.json::<DeviceInfo>()
        .await
        .map_err(|e| format!("invalid /v2/ping JSON: {}", e))
}

pub async fn fetch_library_meta(
    client: &reqwest::Client,
    device: &PairedDevice,
) -> Result<LibraryMeta, String> {
    let url = format!("{}/v2/meta", base_url(&device.last_ip, device.port));
    let resp = client
        .get(&url)
        .header(HEADER_AUTH_TOKEN, device.token.trim())
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("request to {} failed: {}", url, e))?;

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Unauthorized: pairing token rejected".to_string());
    }
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("GET /v2/meta failed ({}): {}", status, text));
    }
    resp.json::<LibraryMeta>()
        .await
        .map_err(|e| format!("invalid /v2/meta JSON: {}", e))
}

#[derive(Debug, Clone, Default)]
pub struct ItemsFilterParams {
    pub q: Option<String>,
    pub folder: Option<String>,
    pub tag: Option<String>,
    pub unfiled: Option<bool>,
    pub star: Option<u8>,
    pub min_star: Option<u8>,
    pub ext: Option<String>,
    pub sort: Option<String>,
    pub color: Option<String>,
    pub tolerance: Option<f64>,
    pub page: Option<usize>,
    pub limit: Option<usize>,
}

pub fn build_items_query(params: &ItemsFilterParams) -> Vec<(&'static str, String)> {
    let mut query: Vec<(&'static str, String)> = Vec::new();
    if let Some(q_val) = params.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push(("q", q_val.to_string()));
    }
    if let Some(f_val) = params.folder.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push(("folder", f_val.to_string()));
    }
    if let Some(t_val) = params.tag.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push(("tag", t_val.to_string()));
    }
    if params.unfiled == Some(true) {
        query.push(("unfiled", "true".to_string()));
    }
    if let Some(star) = params.star {
        query.push(("star", star.min(5).to_string()));
    }
    if let Some(min_star) = params.min_star {
        query.push(("min_star", min_star.clamp(1, 5).to_string()));
    }
    if let Some(ext_val) = params.ext.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push(("ext", ext_val.to_string()));
    }
    if let Some(sort_val) = params.sort.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push(("sort", sort_val.to_string()));
    }
    if let Some(color_val) = params.color.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        query.push(("color", color_val.to_string()));
        if let Some(tol) = params.tolerance {
            if tol.is_finite() && tol >= 0.0 {
                query.push(("tolerance", tol.to_string()));
            }
        }
    }
    query.push(("page", params.page.unwrap_or(1).max(1).to_string()));
    query.push(("limit", params.limit.unwrap_or(60).clamp(1, 200).to_string()));
    query
}

pub async fn fetch_items(
    client: &reqwest::Client,
    device: &PairedDevice,
    params: ItemsFilterParams,
) -> Result<PagedItemsResponse, String> {
    let url = format!("{}/v2/items", base_url(&device.last_ip, device.port));
    let query = build_items_query(&params);

    let resp = client
        .get(&url)
        .header(HEADER_AUTH_TOKEN, device.token.trim())
        .query(&query)
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("request to {} failed: {}", url, e))?;

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Unauthorized: pairing token rejected".to_string());
    }
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("GET /v2/items failed ({}): {}", status, text));
    }
    resp.json::<PagedItemsResponse>()
        .await
        .map_err(|e| format!("invalid /v2/items JSON: {}", e))
}

pub async fn fetch_item_exif(
    client: &reqwest::Client,
    device: &PairedDevice,
    item_id: &str,
) -> Result<ItemExifResponse, String> {
    let clean_id = item_id.trim();
    if clean_id.is_empty() {
        return Err("item_id cannot be empty".to_string());
    }
    let url = format!(
        "{}/v2/items/{}/exif",
        base_url(&device.last_ip, device.port),
        urlencoding::encode(clean_id)
    );
    let resp = client
        .get(&url)
        .header(HEADER_AUTH_TOKEN, device.token.trim())
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("GET /v2/items/{}/exif failed: {}", clean_id, e))?;

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Unauthorized: pairing token rejected".to_string());
    }
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "GET /v2/items/{}/exif failed ({}): {}",
            clean_id, status, text
        ));
    }
    resp.json::<ItemExifResponse>()
        .await
        .map_err(|e| format!("invalid /v2/items/:id/exif JSON: {}", e))
}

pub async fn update_library_items(
    client: &reqwest::Client,
    device: &PairedDevice,
    mut req: BatchUpdateItemsRequest,
) -> Result<UpdateItemResponse, String> {
    req.item_ids = req
        .item_ids
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if req.item_ids.is_empty() {
        return Err("item_ids cannot be empty".to_string());
    }
    if let Some(star) = req.star {
        req.star = Some(star.min(5));
    }

    let base = base_url(&device.last_ip, device.port);
    let resp = if req.item_ids.len() == 1 {
        let id = &req.item_ids[0];
        let url = format!("{}/v2/items/{}", base, urlencoding::encode(id));
        let single = UpdateItemRequest {
            folders: req.folders,
            tags: req.tags,
            tags_add: req.tags_add,
            tags_remove: req.tags_remove,
            star: req.star,
            annotation: req.annotation,
            website: req.website,
        };
        client
            .patch(&url)
            .header(HEADER_AUTH_TOKEN, device.token.trim())
            .json(&single)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("PATCH /v2/items/{} failed: {}", id, e))?
    } else {
        let url = format!("{}/v2/items/batch-update", base);
        client
            .post(&url)
            .header(HEADER_AUTH_TOKEN, device.token.trim())
            .json(&req)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|e| format!("POST /v2/items/batch-update failed: {}", e))?
    };

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Unauthorized: pairing token rejected".to_string());
    }
    let text = resp
        .text()
        .await
        .map_err(|e| format!("failed reading item update response: {}", e))?;
    if !status.is_success() {
        if let Ok(parsed) = serde_json::from_str::<UpdateItemResponse>(&text) {
            if let Some(err) = parsed.error {
                return Err(err);
            }
        }
        return Err(format!("item update failed ({}): {}", status, text));
    }

    serde_json::from_str::<UpdateItemResponse>(&text)
        .map_err(|e| format!("invalid item update JSON ({}): {}", e, text))
}

pub async fn send_note_or_bookmark(
    client: &reqwest::Client,
    device: &PairedDevice,
    mut note: CreateNoteRequest,
) -> Result<CreateNoteResponse, String> {
    note.website = note
        .website
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    note.annotation = note.annotation.trim().to_string();
    note.star = note.star.min(5);

    if note.website.is_none() && note.annotation.is_empty() {
        return Err("website or annotation is required".to_string());
    }

    let url = format!("{}/v2/note", base_url(&device.last_ip, device.port));
    let resp = client
        .post(&url)
        .header(HEADER_AUTH_TOKEN, device.token.trim())
        .json(&note)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("POST /v2/note failed: {}", e))?;

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Unauthorized: pairing token rejected".to_string());
    }
    let text = resp
        .text()
        .await
        .map_err(|e| format!("failed reading /v2/note response: {}", e))?;
    if !status.is_success() {
        if let Ok(parsed) = serde_json::from_str::<CreateNoteResponse>(&text) {
            if let Some(err) = parsed.error {
                return Err(err);
            }
        }
        return Err(format!("POST /v2/note failed ({}): {}", status, text));
    }

    serde_json::from_str::<CreateNoteResponse>(&text)
        .map_err(|e| format!("invalid /v2/note JSON ({}): {}", e, text))
}

/// Compute `SHA-256` and perceptual `dHash` on local staged files for duplicate comparison.
pub fn hydrate_candidate_hashes(
    mut candidates: Vec<DuplicateCandidate>,
    local_paths: &std::collections::HashMap<String, String>,
) -> Vec<DuplicateCandidate> {
    use core_protocol::{compute_dhash_from_luma_9x8, format_dhash_hex};
    use image::imageops::FilterType;
    use sha2::{Digest, Sha256};
    use std::io::Read;

    for cand in &mut candidates {
        let Some(path_str) = local_paths.get(&cand.client_id) else {
            continue;
        };
        let path = Path::new(path_str);
        if !path.is_file() {
            continue;
        }

        if cand.sha256.is_none() {
            if let Ok(mut file) = std::fs::File::open(path) {
                let mut hasher = Sha256::new();
                let mut buf = [0u8; 64 * 1024];
                let mut ok = true;
                loop {
                    match file.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => hasher.update(&buf[..n]),
                        Err(_) => {
                            ok = false;
                            break;
                        }
                    }
                }
                if ok {
                    let digest = hasher.finalize();
                    let mut hex = String::with_capacity(64);
                    for byte in digest {
                        use std::fmt::Write;
                        let _ = write!(&mut hex, "{:02x}", byte);
                    }
                    cand.sha256 = Some(hex);
                }
            }
        }

        if cand.dhash.is_none() {
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            let is_image = matches!(
                ext.as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"
            );
            if is_image {
                if let Ok(reader) = image::ImageReader::open(path) {
                    if let Ok(reader) = reader.with_guessed_format() {
                        if let Ok(img) = reader.decode() {
                            let gray = img.resize_exact(9, 8, FilterType::Triangle).into_luma8();
                            if let Some(hash) = compute_dhash_from_luma_9x8(gray.as_raw()) {
                                cand.dhash = Some(format_dhash_hex(hash));
                            }
                        }
                    }
                }
            }
        }
    }

    candidates
}

pub async fn check_duplicates(
    client: &reqwest::Client,
    device: &PairedDevice,
    candidates: Vec<DuplicateCandidate>,
) -> Result<DuplicateCheckResponse, String> {
    if candidates.is_empty() {
        return Ok(DuplicateCheckResponse {
            matches: Vec::new(),
            ..Default::default()
        });
    }

    let url = format!("{}/v2/items/check-duplicates", base_url(&device.last_ip, device.port));
    let resp = client
        .post(&url)
        .header(HEADER_AUTH_TOKEN, device.token.trim())
        .json(&DuplicateCheckRequest { candidates })
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("POST /v2/items/check-duplicates failed: {}", e))?;

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Unauthorized: pairing token rejected".to_string());
    }
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("POST /v2/items/check-duplicates failed ({}): {}", status, text));
    }

    resp.json::<DuplicateCheckResponse>()
        .await
        .map_err(|e| format!("invalid /v2/items/check-duplicates JSON: {}", e))
}

pub async fn upload_files<R: Runtime>(
    app: &AppHandle<R>,
    client: &reqwest::Client,
    device: &PairedDevice,
    files: Vec<UploadFileInput>,
    meta_input: UploadMetaInput,
) -> Result<UploadBatchResult, String> {
    let batch_id = Uuid::new_v4().to_string();
    if files.is_empty() {
        return Ok(UploadBatchResult {
            batch_id,
            results: Vec::new(),
        });
    }

    let mut sizes = Vec::with_capacity(files.len());
    let mut overall_total_bytes = 0u64;
    for f in &files {
        let size = tokio::fs::metadata(&f.path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        overall_total_bytes = overall_total_bytes.saturating_add(size);
        sizes.push(size);
    }

    let overall_sent = Arc::new(AtomicU64::new(0));
    let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_TRANSFERS));
    let started = Instant::now();
    let endpoint = format!("{}/v2/stream", base_url(&device.last_ip, device.port));
    let cache_dir = resolve_cache_dir(app);

    let tasks = files.into_iter().zip(sizes).map(|(input, total_bytes)| {
        let app = app.clone();
        let client = client.clone();
        let sem = Arc::clone(&semaphore);
        let overall_sent = Arc::clone(&overall_sent);
        let batch_id = batch_id.clone();
        let endpoint = endpoint.clone();
        let token = device.token.clone();
        let meta_input = meta_input.clone();
        let cache_dir = cache_dir.clone();

        async move {
            let _permit = sem.acquire_owned().await.expect("semaphore closed");
            let filename = resolve_upload_filename(&input.path, input.filename.as_deref());
            let file_path = input.path.clone();
            let effective_meta = resolve_effective_meta(input.meta.as_ref(), &meta_input);

            let emit_progress = {
                let app = app.clone();
                let batch_id = batch_id.clone();
                let file_path = file_path.clone();
                let filename = filename.clone();
                let overall_sent = Arc::clone(&overall_sent);
                move |sent_bytes: u64,
                      total_bytes: u64,
                      status: &str,
                      task_id: Option<String>,
                      error: Option<String>| {
                    let overall_now = overall_sent.load(Ordering::Relaxed);
                    let _ = app.emit(
                        EVENT_UPLOAD_PROGRESS,
                        &UploadProgressEvent {
                            batch_id: batch_id.clone(),
                            file_path: file_path.clone(),
                            filename: filename.clone(),
                            sent_bytes,
                            total_bytes,
                            overall_sent_bytes: overall_now,
                            overall_total_bytes,
                            speed_mbps: calc_speed_mbps(overall_now, started),
                            status: status.to_string(),
                            task_id,
                            error,
                        },
                    );
                }
            };

            emit_progress(0, total_bytes, "uploading", None, None);

            let stream_cb = {
                let emit = emit_progress.clone();
                move |sent_bytes| {
                    emit(sent_bytes, total_bytes, "uploading", None, None);
                }
            };

            let res = stream_single_file(
                &client,
                &endpoint,
                &token,
                &file_path,
                &filename,
                total_bytes,
                effective_meta,
                &overall_sent,
                stream_cb,
            )
            .await;

            match res {
                Ok(task_id) => {
                    emit_progress(total_bytes, total_bytes, "queued", Some(task_id.clone()), None);
                    if is_within_staged_cache(Path::new(&file_path), &cache_dir, &["shared_in"]) {
                        let _ = tokio::fs::remove_file(&file_path).await;
                    }
                    UploadFileResult {
                        file_path,
                        filename,
                        ok: true,
                        task_id: Some(task_id),
                        error: None,
                    }
                }
                Err(err) => {
                    let sent_now = total_bytes.min(overall_sent.load(Ordering::Relaxed));
                    emit_progress(sent_now, total_bytes, "failed", None, Some(err.clone()));
                    UploadFileResult {
                        file_path,
                        filename,
                        ok: false,
                        task_id: None,
                        error: Some(err),
                    }
                }
            }
        }
    });

    let results = join_all(tasks).await;
    Ok(UploadBatchResult { batch_id, results })
}

#[allow(clippy::too_many_arguments)]
async fn stream_single_file<F>(
    client: &reqwest::Client,
    endpoint: &str,
    token: &str,
    path: &str,
    filename: &str,
    total_bytes: u64,
    meta_input: &UploadMetaInput,
    overall_sent: &Arc<AtomicU64>,
    mut on_progress: F,
) -> Result<String, String>
where
    F: FnMut(u64) + Send + 'static,
{
    let meta = UploadMeta {
        filename: filename.to_string(),
        folders: meta_input.folders.clone(),
        tags: meta_input.tags.clone(),
        star: meta_input.star.min(5),
        annotation: meta_input.annotation.clone(),
        website: meta_input
            .website
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    };
    let meta_header = encode_upload_meta_header(&meta)?;

    let file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("failed to open {}: {}", path, e))?;
    let reader_stream = ReaderStream::with_capacity(file, 64 * 1024);

    let overall_clone = Arc::clone(overall_sent);
    let mut file_sent = 0u64;
    let mut last_emit = Instant::now();

    let tracked_stream = reader_stream.map(move |chunk_res| {
        if let Ok(ref bytes) = chunk_res {
            let n = bytes.len() as u64;
            file_sent = file_sent.saturating_add(n);
            overall_clone.fetch_add(n, Ordering::Relaxed);
            if last_emit.elapsed() >= Duration::from_millis(80) || file_sent >= total_bytes {
                last_emit = Instant::now();
                on_progress(file_sent);
            }
        }
        chunk_res
    });

    let body = reqwest::Body::wrap_stream(tracked_stream);
    let mut req = client
        .put(endpoint)
        .header(HEADER_AUTH_TOKEN, token.trim())
        .header(HEADER_UPLOAD_META, meta_header);
    if total_bytes > 0 {
        req = req.header(reqwest::header::CONTENT_LENGTH, total_bytes);
    }

    let resp = req
        .body(body)
        .send()
        .await
        .map_err(|e| format!("PUT /v2/stream failed: {}", e))?;

    parse_stream_ack(resp).await
}

pub async fn upload_bytes<R: Runtime>(
    app: &AppHandle<R>,
    client: &reqwest::Client,
    device: &PairedDevice,
    filename: String,
    bytes_base64: String,
    meta_input: UploadMetaInput,
) -> Result<UploadFileResult, String> {
    let bytes = decode_base64_bytes(&bytes_base64)?;
    let total_bytes = bytes.len() as u64;
    let clean_name = resolve_upload_filename(&filename, Some(&filename));
    let batch_id = Uuid::new_v4().to_string();
    let file_path = format!("memory://{}", clean_name);
    let started = Instant::now();

    let emit_progress = |sent_bytes: u64,
                         status: &str,
                         task_id: Option<String>,
                         error: Option<String>| {
        let _ = app.emit(
            EVENT_UPLOAD_PROGRESS,
            &UploadProgressEvent {
                batch_id: batch_id.clone(),
                file_path: file_path.clone(),
                filename: clean_name.clone(),
                sent_bytes,
                total_bytes,
                overall_sent_bytes: sent_bytes,
                overall_total_bytes: total_bytes,
                speed_mbps: calc_speed_mbps(sent_bytes, started),
                status: status.to_string(),
                task_id,
                error,
            },
        );
    };

    emit_progress(0, "uploading", None, None);

    let meta = UploadMeta {
        filename: clean_name.clone(),
        folders: meta_input.folders,
        tags: meta_input.tags,
        star: meta_input.star.min(5),
        annotation: meta_input.annotation,
        website: meta_input
            .website
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    };
    let meta_header = encode_upload_meta_header(&meta)?;
    let endpoint = format!("{}/v2/stream", base_url(&device.last_ip, device.port));

    let resp = client
        .put(&endpoint)
        .header(HEADER_AUTH_TOKEN, device.token.trim())
        .header(HEADER_UPLOAD_META, meta_header)
        .header(reqwest::header::CONTENT_LENGTH, total_bytes)
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("PUT /v2/stream failed: {}", e))?;

    match parse_stream_ack(resp).await {
        Ok(task_id) => {
            emit_progress(total_bytes, "queued", Some(task_id.clone()), None);
            Ok(UploadFileResult {
                file_path,
                filename: clean_name,
                ok: true,
                task_id: Some(task_id),
                error: None,
            })
        }
        Err(err) => {
            emit_progress(0, "failed", None, Some(err.clone()));
            Err(err)
        }
    }
}

async fn parse_stream_ack(resp: reqwest::Response) -> Result<String, String> {
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("failed reading stream ack: {}", e))?;

    if !status.is_success() {
        return Err(format!("server returned {}: {}", status, text));
    }

    let ack: StreamAckResponse = serde_json::from_str(&text)
        .map_err(|e| format!("invalid /v2/stream JSON ({}): {}", e, text))?;
    if !ack.ok {
        return Err(ack.error.unwrap_or_else(|| "upload rejected".to_string()));
    }
    Ok(ack.task_id.unwrap_or_default())
}

pub async fn download_items_to_cache<R: Runtime>(
    app: &AppHandle<R>,
    client: &reqwest::Client,
    device: &PairedDevice,
    cache_dir: &Path,
    items: Vec<DownloadItemInput>,
) -> Result<Vec<String>, String> {
    if items.is_empty() {
        return Ok(Vec::new());
    }

    let out_dir = cache_dir.join("shared_out");
    purge_dir_contents(&out_dir).await?;

    let mut used_names = HashSet::new();
    let planned: Vec<(DownloadItemInput, PathBuf, String)> = items
        .into_iter()
        .map(|item| {
            let clean = sanitize_filename(&item.filename, &item.id);
            let unique = deduplicate_filename(&clean, &mut used_names);
            let dest = out_dir.join(&unique);
            (item, dest, unique)
        })
        .collect();

    let batch_id = Uuid::new_v4().to_string();
    let overall_received = Arc::new(AtomicU64::new(0));
    let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_TRANSFERS));
    let started = Instant::now();
    let base = base_url(&device.last_ip, device.port);

    let tasks = planned.into_iter().map(|(item, dest, filename)| {
        let app = app.clone();
        let client = client.clone();
        let sem = Arc::clone(&semaphore);
        let overall_received = Arc::clone(&overall_received);
        let batch_id = batch_id.clone();
        let base = base.clone();
        let token = device.token.clone();

        async move {
            let _permit = sem.acquire_owned().await.expect("semaphore closed");
            let url = format!("{}/v2/items/{}/file", base, urlencoding::encode(&item.id));

            let emit_progress = |received_bytes: u64,
                                 total_bytes: u64,
                                 status: &str,
                                 path: Option<String>,
                                 error: Option<String>| {
                let overall_now = overall_received.load(Ordering::Relaxed);
                let _ = app.emit(
                    EVENT_DOWNLOAD_PROGRESS,
                    &DownloadProgressEvent {
                        batch_id: batch_id.clone(),
                        item_id: item.id.clone(),
                        filename: filename.clone(),
                        received_bytes,
                        total_bytes,
                        overall_received_bytes: overall_now,
                        speed_mbps: calc_speed_mbps(overall_now, started),
                        status: status.to_string(),
                        path,
                        error,
                    },
                );
            };

            emit_progress(0, 0, "downloading", None, None);

            let resp = match client
                .get(&url)
                .header(HEADER_AUTH_TOKEN, token.trim())
                .send()
                .await
            {
                Ok(r) => r,
                Err(err) => {
                    let msg = format!("download request failed for {}: {}", item.id, err);
                    emit_progress(0, 0, "failed", None, Some(msg.clone()));
                    return Err(msg);
                }
            };

            let status = resp.status();
            if !status.is_success() {
                let body = resp.text().await.unwrap_or_default();
                let msg = format!("GET /v2/items/{}/file failed ({}): {}", item.id, status, body);
                emit_progress(0, 0, "failed", None, Some(msg.clone()));
                return Err(msg);
            }

            let total_bytes = resp.content_length().unwrap_or(0);
            let mut file = match tokio::fs::File::create(&dest).await {
                Ok(f) => f,
                Err(err) => {
                    let msg = format!("failed creating {}: {}", dest.display(), err);
                    emit_progress(0, total_bytes, "failed", None, Some(msg.clone()));
                    return Err(msg);
                }
            };

            let mut received_bytes = 0u64;
            let mut last_emit = Instant::now();
            let mut stream = resp.bytes_stream();

            while let Some(chunk_res) = stream.next().await {
                let chunk = match chunk_res {
                    Ok(c) => c,
                    Err(err) => {
                        let _ = tokio::fs::remove_file(&dest).await;
                        let msg = format!("stream error for {}: {}", item.id, err);
                        emit_progress(received_bytes, total_bytes, "failed", None, Some(msg.clone()));
                        return Err(msg);
                    }
                };
                if let Err(err) = file.write_all(&chunk).await {
                    let _ = tokio::fs::remove_file(&dest).await;
                    let msg = format!("write error {}: {}", dest.display(), err);
                    emit_progress(received_bytes, total_bytes, "failed", None, Some(msg.clone()));
                    return Err(msg);
                }
                let n = chunk.len() as u64;
                received_bytes = received_bytes.saturating_add(n);
                overall_received.fetch_add(n, Ordering::Relaxed);
                if last_emit.elapsed() >= Duration::from_millis(80) {
                    last_emit = Instant::now();
                    emit_progress(received_bytes, total_bytes, "downloading", None, None);
                }
            }

            if let Err(err) = file.flush().await {
                let _ = tokio::fs::remove_file(&dest).await;
                let msg = format!("flush error {}: {}", dest.display(), err);
                emit_progress(received_bytes, total_bytes, "failed", None, Some(msg.clone()));
                return Err(msg);
            }

            let dest_str = dest.to_string_lossy().to_string();
            emit_progress(
                received_bytes,
                total_bytes.max(received_bytes),
                "completed",
                Some(dest_str.clone()),
                None,
            );
            Ok(dest_str)
        }
    });

    let outcomes = join_all(tasks).await;
    let mut paths = Vec::new();
    let mut first_err = None;
    for outcome in outcomes {
        match outcome {
            Ok(p) => paths.push(p),
            Err(e) => {
                if first_err.is_none() {
                    first_err = Some(e);
                }
            }
        }
    }

    if paths.is_empty() {
        if let Some(err) = first_err {
            return Err(err);
        }
    }
    Ok(paths)
}

fn deduplicate_filename(filename: &str, used: &mut HashSet<String>) -> String {
    if used.insert(filename.to_string()) {
        return filename.to_string();
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    for idx in 1..10000 {
        let candidate = if ext.is_empty() {
            format!("{}_{}", stem, idx)
        } else {
            format!("{}_{}.{}", stem, idx, ext)
        };
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
    format!("{}_{}", Uuid::new_v4(), filename)
}

pub fn resolve_cache_dir<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("eagle-sync-mobile-cache"))
}

pub fn resolve_effective_meta<'a>(
    item_meta: Option<&'a UploadMetaInput>,
    batch_meta: &'a UploadMetaInput,
) -> &'a UploadMetaInput {
    item_meta.unwrap_or(batch_meta)
}

pub fn is_within_staged_cache(path: &Path, cache_dir: &Path, subdirs: &[&str]) -> bool {
    let Ok(canon_path) = std::fs::canonicalize(path) else {
        return false;
    };
    if !canon_path.is_file() {
        return false;
    }
    subdirs.iter().any(|sub| {
        let dir = cache_dir.join(sub);
        match std::fs::canonicalize(&dir) {
            Ok(canon_dir) => canon_path != canon_dir && canon_path.starts_with(&canon_dir),
            Err(_) => false,
        }
    })
}

pub async fn cleanup_staged_files_in_dir(cache_dir: &Path, paths: &[String]) -> usize {
    let mut deleted = 0usize;
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = Path::new(trimmed);
        if is_within_staged_cache(p, cache_dir, &["shared_in", "shared_out"])
            && tokio::fs::remove_file(p).await.is_ok()
        {
            deleted += 1;
        }
    }
    deleted
}

pub async fn purge_dir_contents(dir: &Path) -> Result<(), String> {
    if tokio::fs::try_exists(dir).await.unwrap_or(false) {
        tokio::fs::remove_dir_all(dir)
            .await
            .map_err(|e| format!("failed to purge {}: {}", dir.display(), e))?;
    }
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| format!("failed to create {}: {}", dir.display(), e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upload_meta_base64_utf8_roundtrip() {
        let meta = UploadMeta {
            filename: "中文海报_final.png".to_string(),
            folders: vec!["folder-1".to_string()],
            tags: vec!["设计".to_string(), "UI".to_string()],
            star: 4,
            annotation: "手机分享备注".to_string(),
            website: Some("https://eagle.cool/test".to_string()),
        };
        let encoded = encode_upload_meta_header(&meta).unwrap();
        let bytes = STANDARD.decode(encoded).unwrap();
        let decoded: UploadMeta = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(decoded, meta);
    }

    #[test]
    fn filename_sanitization_and_dedup() {
        assert_eq!(sanitize_filename("../etc/passwd?.png", "id1"), "passwd_.png");
        assert_eq!(sanitize_filename("", "id2"), "id2.bin");

        let mut used = HashSet::new();
        assert_eq!(deduplicate_filename("photo.jpg", &mut used), "photo.jpg");
        assert_eq!(deduplicate_filename("photo.jpg", &mut used), "photo_1.jpg");
        assert_eq!(deduplicate_filename("photo.jpg", &mut used), "photo_2.jpg");
    }

    #[test]
    fn base64_data_uri_and_plain_decode() {
        let raw = STANDARD.encode(b"hello-eagle");
        assert_eq!(decode_base64_bytes(&raw).unwrap(), b"hello-eagle");
        let uri = format!("data:image/png;base64,{}", raw);
        assert_eq!(decode_base64_bytes(&uri).unwrap(), b"hello-eagle");
    }

    #[test]
    fn per_item_meta_override_or_batch_fallback() {
        let batch_meta = UploadMetaInput {
            folders: vec!["f-batch".to_string()],
            tags: vec!["batch".to_string()],
            star: 3,
            annotation: "batch note".to_string(),
            website: Some("https://batch.example".to_string()),
        };
        let item_meta = UploadMetaInput {
            folders: vec!["f-item".to_string()],
            tags: vec!["hero".to_string(), "UI".to_string()],
            star: 5,
            annotation: "item note".to_string(),
            website: None,
        };

        assert_eq!(resolve_effective_meta(None, &batch_meta), &batch_meta);
        assert_eq!(
            resolve_effective_meta(Some(&item_meta), &batch_meta),
            &item_meta
        );

        let parsed: UploadFileInput = serde_json::from_str(
            r#"{"path":"/tmp/a.png","filename":"custom.png","meta":{"tags":["t1"],"star":5}}"#,
        )
        .unwrap();
        assert_eq!(parsed.filename.as_deref(), Some("custom.png"));
        assert_eq!(parsed.meta.as_ref().unwrap().star, 5);
        assert_eq!(parsed.meta.as_ref().unwrap().tags, vec!["t1".to_string()]);
    }

    #[tokio::test]
    async fn cleanup_staged_files_scopes_strictly_to_cache_subdirs() {
        let root = std::env::temp_dir().join(format!("eaglesync-cleanup-test-{}", Uuid::new_v4()));
        let cache_dir = root.join("cache");
        let shared_in = cache_dir.join("shared_in");
        let shared_out = cache_dir.join("shared_out");
        let outside_dir = root.join("user_gallery");

        std::fs::create_dir_all(&shared_in).unwrap();
        std::fs::create_dir_all(&shared_out).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let in_file = shared_in.join("picked.jpg");
        let out_file = shared_out.join("exported.png");
        let outside_file = outside_dir.join("keep.png");
        let cache_root_file = cache_dir.join("other.db");

        std::fs::write(&in_file, b"in").unwrap();
        std::fs::write(&out_file, b"out").unwrap();
        std::fs::write(&outside_file, b"keep").unwrap();
        std::fs::write(&cache_root_file, b"db").unwrap();

        let traversal = shared_in
            .join("..")
            .join("..")
            .join("user_gallery")
            .join("keep.png");

        let deleted = cleanup_staged_files_in_dir(
            &cache_dir,
            &[
                in_file.to_string_lossy().to_string(),
                out_file.to_string_lossy().to_string(),
                outside_file.to_string_lossy().to_string(),
                cache_root_file.to_string_lossy().to_string(),
                traversal.to_string_lossy().to_string(),
                "".to_string(),
            ],
        )
        .await;

        assert_eq!(deleted, 2);
        assert!(!in_file.exists());
        assert!(!out_file.exists());
        assert!(outside_file.exists());
        assert!(cache_root_file.exists());

        // Purge test for shared_out
        std::fs::create_dir_all(shared_out.join("nested")).unwrap();
        std::fs::write(shared_out.join("stale.png"), b"old").unwrap();
        std::fs::write(shared_out.join("nested").join("stale2.png"), b"old2").unwrap();
        purge_dir_contents(&shared_out).await.unwrap();
        assert!(shared_out.exists());
        assert_eq!(std::fs::read_dir(&shared_out).unwrap().count(), 0);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn items_query_builder_forwards_filters_and_skips_empty() {
        let query = build_items_query(&ItemsFilterParams {
            q: Some("  hero ".to_string()),
            folder: Some("".to_string()),
            tag: Some("UI".to_string()),
            unfiled: Some(false),
            star: Some(5),
            min_star: Some(4),
            ext: Some("png,jpg".to_string()),
            sort: Some("star_desc".to_string()),
            color: Some("#3B82F6".to_string()),
            tolerance: Some(120.5),
            page: Some(2),
            limit: Some(60),
        });
        assert_eq!(
            query,
            vec![
                ("q", "hero".to_string()),
                ("tag", "UI".to_string()),
                ("star", "5".to_string()),
                ("min_star", "4".to_string()),
                ("ext", "png,jpg".to_string()),
                ("sort", "star_desc".to_string()),
                ("color", "#3B82F6".to_string()),
                ("tolerance", "120.5".to_string()),
                ("page", "2".to_string()),
                ("limit", "60".to_string()),
            ]
        );

        let minimal = build_items_query(&ItemsFilterParams {
            color: Some("   ".to_string()),
            tolerance: Some(90.0),
            ..Default::default()
        });
        assert_eq!(
            minimal,
            vec![("page", "1".to_string()), ("limit", "60".to_string())]
        );
    }

    #[tokio::test]
    async fn update_and_note_validate_empty_inputs_before_http() {
        let client = build_http_client();
        let dev = PairedDevice {
            device_id: "d1".to_string(),
            last_ip: "127.0.0.1".to_string(),
            port: 1,
            token: "tok".to_string(),
            ..Default::default()
        };

        let upd_err = update_library_items(
            &client,
            &dev,
            BatchUpdateItemsRequest {
                item_ids: vec!["   ".to_string()],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert!(upd_err.contains("item_ids"));

        let note_err = send_note_or_bookmark(
            &client,
            &dev,
            CreateNoteRequest {
                website: Some("  ".to_string()),
                annotation: "   ".to_string(),
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert!(note_err.contains("website or annotation"));

        let dup_empty = check_duplicates(&client, &dev, vec![]).await.unwrap();
        assert!(dup_empty.matches.is_empty());

        let exif_err = fetch_item_exif(&client, &dev, "   ").await.unwrap_err();
        assert!(exif_err.contains("item_id"));
    }
}
