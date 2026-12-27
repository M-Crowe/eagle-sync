use crate::android_bridge::{
    self, DeleteOriginalsResult, InboundSharePayload, SaveToGalleryResult, ShareOutResult,
    StagedFile,
};
use crate::mdns::{DiscoveredDevice, NetworkManager, EVENT_DEVICE_RECONNECTED};
use crate::store::{now_ms, PairedDevice, PairedStore};
use crate::transfer::{
    self, DownloadItemInput, ItemsFilterParams, UploadBatchResult, UploadFileInput,
    UploadFileResult, UploadMetaInput,
};
use core_protocol::{
    BatchUpdateItemsRequest, CreateNoteRequest, CreateNoteResponse, DuplicateCandidate,
    DuplicateCheckResponse, ItemExifResponse, LibraryMeta, PagedItemsResponse, UpdateItemResponse,
};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

pub struct AppCore {
    pub store: Arc<PairedStore>,
    pub network: Arc<NetworkManager>,
    pub http: reqwest::Client,
}

fn require_device(store: &PairedStore, device_id: &str) -> Result<PairedDevice, String> {
    store
        .get(device_id)
        .ok_or_else(|| format!("device '{}' is not paired", device_id))
}

#[tauri::command]
pub async fn get_paired_devices(state: State<'_, AppCore>) -> Result<Vec<PairedDevice>, String> {
    Ok(state.store.list())
}

#[tauri::command]
pub async fn discover_devices(
    app: AppHandle,
    state: State<'_, AppCore>,
) -> Result<Vec<DiscoveredDevice>, String> {
    Ok(state.network.discover_devices(&app).await)
}

#[tauri::command]
pub async fn pair_and_connect(
    app: AppHandle,
    state: State<'_, AppCore>,
    ip: String,
    port: u16,
    token: String,
) -> Result<PairedDevice, String> {
    let clean_ip = ip.trim().to_string();
    let clean_token = token.trim().to_string();
    if clean_ip.is_empty() {
        return Err("IP address cannot be empty".to_string());
    }
    if port == 0 {
        return Err("Port must be greater than 0".to_string());
    }
    if clean_token.is_empty() {
        return Err("Pairing token cannot be empty".to_string());
    }

    let info = transfer::ping_device(&state.http, &clean_ip, port, &clean_token).await?;
    let device = PairedDevice {
        device_id: info.device_id,
        device_name: info.device_name,
        last_ip: clean_ip,
        port,
        token: clean_token,
        library_name: info.library_name,
        last_seen_ms: now_ms(),
    };

    state.store.upsert(device.clone())?;
    state.network.ensure_ws_connected(app, device.clone()).await;
    Ok(device)
}

#[tauri::command]
pub async fn connect_saved_device(
    app: AppHandle,
    state: State<'_, AppCore>,
    device_id: String,
) -> Result<PairedDevice, String> {
    let saved = require_device(&state.store, &device_id)?;

    let mut candidate_ip = saved.last_ip.clone();
    let mut candidate_port = saved.port;
    let mut ping_res =
        transfer::ping_device(&state.http, &candidate_ip, candidate_port, &saved.token).await;

    if ping_res.is_err() {
        if let Some(discovered) = state.network.find_discovered(&device_id) {
            if discovered.ip != candidate_ip || discovered.port != candidate_port {
                if let Ok(info) = transfer::ping_device(
                    &state.http,
                    &discovered.ip,
                    discovered.port,
                    &saved.token,
                )
                .await
                {
                    candidate_ip = discovered.ip;
                    candidate_port = discovered.port;
                    ping_res = Ok(info);
                }
            }
        }
    }

    let info = ping_res?;
    let endpoint_changed = candidate_ip != saved.last_ip || candidate_port != saved.port;
    let updated = PairedDevice {
        device_id: saved.device_id,
        device_name: if info.device_name.trim().is_empty() {
            saved.device_name
        } else {
            info.device_name
        },
        last_ip: candidate_ip,
        port: candidate_port,
        token: saved.token,
        library_name: if info.library_name.trim().is_empty() {
            saved.library_name
        } else {
            info.library_name
        },
        last_seen_ms: now_ms(),
    };

    state.store.upsert(updated.clone())?;
    if endpoint_changed {
        let _ = app.emit(EVENT_DEVICE_RECONNECTED, &updated);
    }
    state
        .network
        .ensure_ws_connected(app, updated.clone())
        .await;
    Ok(updated)
}

#[tauri::command]
pub async fn remove_paired_device(
    state: State<'_, AppCore>,
    device_id: String,
) -> Result<(), String> {
    state.network.disconnect_ws(&device_id).await;
    state.store.remove(&device_id)?;
    Ok(())
}

#[tauri::command]
pub async fn fetch_library_meta(
    state: State<'_, AppCore>,
    device_id: String,
) -> Result<LibraryMeta, String> {
    let device = require_device(&state.store, &device_id)?;
    let meta = transfer::fetch_library_meta(&state.http, &device).await?;
    if !meta.library_name.trim().is_empty() && meta.library_name != device.library_name {
        let _ = state.store.update_network_info(
            &device_id,
            &device.last_ip,
            device.port,
            Some(&meta.library_name),
        );
    }
    Ok(meta)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn fetch_items(
    state: State<'_, AppCore>,
    device_id: String,
    q: Option<String>,
    folder: Option<String>,
    tag: Option<String>,
    unfiled: Option<bool>,
    star: Option<u8>,
    min_star: Option<u8>,
    ext: Option<String>,
    sort: Option<String>,
    color: Option<String>,
    tolerance: Option<f64>,
    page: Option<usize>,
    limit: Option<usize>,
) -> Result<PagedItemsResponse, String> {
    let device = require_device(&state.store, &device_id)?;
    transfer::fetch_items(
        &state.http,
        &device,
        ItemsFilterParams {
            q,
            folder,
            tag,
            unfiled,
            star,
            min_star,
            ext,
            sort,
            color,
            tolerance,
            page,
            limit,
        },
    )
    .await
}

#[tauri::command]
pub async fn update_library_items(
    state: State<'_, AppCore>,
    device_id: String,
    req: BatchUpdateItemsRequest,
) -> Result<UpdateItemResponse, String> {
    let device = require_device(&state.store, &device_id)?;
    transfer::update_library_items(&state.http, &device, req).await
}

#[tauri::command]
pub async fn send_note_or_bookmark(
    state: State<'_, AppCore>,
    device_id: String,
    note: CreateNoteRequest,
) -> Result<CreateNoteResponse, String> {
    let device = require_device(&state.store, &device_id)?;
    transfer::send_note_or_bookmark(&state.http, &device, note).await
}

#[tauri::command]
pub async fn check_duplicates(
    state: State<'_, AppCore>,
    device_id: String,
    mut candidates: Vec<DuplicateCandidate>,
    local_paths: Option<std::collections::HashMap<String, String>>,
) -> Result<DuplicateCheckResponse, String> {
    let device = require_device(&state.store, &device_id)?;
    if let Some(paths_map) = local_paths.filter(|m| !m.is_empty()) {
        candidates = tokio::task::spawn_blocking(move || {
            transfer::hydrate_candidate_hashes(candidates, &paths_map)
        })
        .await
        .map_err(|e| format!("hash task failed: {}", e))?;
    }
    transfer::check_duplicates(&state.http, &device, candidates).await
}

#[tauri::command]
pub async fn save_items_to_gallery(
    app: AppHandle,
    state: State<'_, AppCore>,
    device_id: String,
    items: Vec<DownloadItemInput>,
) -> Result<SaveToGalleryResult, String> {
    let device = require_device(&state.store, &device_id)?;
    let cache_dir = transfer::resolve_cache_dir(&app);
    let paths =
        transfer::download_items_to_cache(&app, &state.http, &device, &cache_dir, items).await?;
    let res = android_bridge::save_to_gallery(&app, paths.clone()).await?;
    let _ = transfer::cleanup_staged_files_in_dir(&cache_dir, &paths).await;
    Ok(res)
}

#[tauri::command]
pub async fn request_delete_originals(
    app: AppHandle,
    uris: Vec<String>,
) -> Result<DeleteOriginalsResult, String> {
    android_bridge::request_delete_originals(&app, uris).await
}

#[tauri::command]
pub async fn upload_files(
    app: AppHandle,
    state: State<'_, AppCore>,
    device_id: String,
    files: Vec<UploadFileInput>,
    meta: UploadMetaInput,
) -> Result<UploadBatchResult, String> {
    let device = require_device(&state.store, &device_id)?;
    transfer::upload_files(&app, &state.http, &device, files, meta).await
}

#[tauri::command]
pub async fn upload_bytes(
    app: AppHandle,
    state: State<'_, AppCore>,
    device_id: String,
    filename: String,
    bytes_base64: String,
    meta: UploadMetaInput,
) -> Result<UploadFileResult, String> {
    let device = require_device(&state.store, &device_id)?;
    transfer::upload_bytes(&app, &state.http, &device, filename, bytes_base64, meta).await
}

#[tauri::command]
pub async fn download_and_share_items(
    app: AppHandle,
    state: State<'_, AppCore>,
    device_id: String,
    items: Vec<DownloadItemInput>,
) -> Result<ShareOutResult, String> {
    let device = require_device(&state.store, &device_id)?;
    let cache_dir = transfer::resolve_cache_dir(&app);
    let paths =
        transfer::download_items_to_cache(&app, &state.http, &device, &cache_dir, items).await?;
    android_bridge::share_files(&app, paths).await
}

#[tauri::command]
pub async fn cleanup_staged_files(app: AppHandle, paths: Vec<String>) -> Result<usize, String> {
    let cache_dir = transfer::resolve_cache_dir(&app);
    Ok(transfer::cleanup_staged_files_in_dir(&cache_dir, &paths).await)
}

#[tauri::command]
pub async fn pick_media_files(
    app: AppHandle,
    mode: Option<String>,
) -> Result<Vec<StagedFile>, String> {
    android_bridge::pick_media_files(&app, mode).await
}

#[tauri::command]
pub async fn consume_pending_inbound(
    app: AppHandle,
) -> Result<Option<InboundSharePayload>, String> {
    android_bridge::consume_pending_inbound(&app).await
}

#[tauri::command]
pub async fn fetch_item_exif(
    state: State<'_, AppCore>,
    device_id: String,
    item_id: String,
) -> Result<ItemExifResponse, String> {
    let device = require_device(&state.store, &device_id)?;
    transfer::fetch_item_exif(&state.http, &device, &item_id).await
}

#[tauri::command]
pub async fn open_external_url(app: AppHandle, url: String) -> Result<bool, String> {
    android_bridge::open_external_url(&app, url).await
}
