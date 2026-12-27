use crate::config::{save_config, EngineConfig};
use crate::index::LibraryIndex;
use crate::mdns::MdnsAdvertiser;
use core_protocol::{
    CreateNoteRequest, FolderNode, InternalImportRequest, InternalImportResponse,
    InternalMetaResponse, InternalUpdateItemRequest, LibraryMeta, UpdateItemResponse, UploadMeta,
    WsEvent, HEADER_BRIDGE_TOKEN,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, mpsc, watch, Mutex, RwLock};

#[derive(Debug)]
pub struct ImportJob {
    pub task_id: String,
    pub temp_path: PathBuf,
    pub meta: UploadMeta,
}

pub struct AppState {
    pub config_dir: PathBuf,
    pub config: RwLock<EngineConfig>,
    pub device_name: String,
    pub port: u16,
    pub bridge_port: u16,
    pub bridge_token: String,
    pub http_client: reqwest::Client,
    pub library_name: RwLock<String>,
    pub library_path: RwLock<Option<String>>,
    pub index: RwLock<LibraryIndex>,
    pub mdns: Mutex<MdnsAdvertiser>,
    pub ws_tx: broadcast::Sender<WsEvent>,
    pub token_gen_tx: watch::Sender<u64>,
    pub shutdown_tx: watch::Sender<bool>,
    pub client_count: AtomicUsize,
    pub visual_hash_indexed: AtomicUsize,
    pub visual_hash_total: AtomicUsize,
    pub visual_hash_running: AtomicBool,
    pub import_tx: mpsc::Sender<ImportJob>,
}

impl AppState {
    pub fn new(
        config_dir: PathBuf,
        config: EngineConfig,
        device_name: String,
        port: u16,
        bridge_port: u16,
        bridge_token: String,
        import_tx: mpsc::Sender<ImportJob>,
        shutdown_tx: watch::Sender<bool>,
    ) -> Arc<Self> {
        let mdns = MdnsAdvertiser::new(config.device_id.clone(), device_name.clone(), port);
        let (ws_tx, _) = broadcast::channel(256);
        let (token_gen_tx, _) = watch::channel(0u64);
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("failed to build reqwest client");

        Arc::new(Self {
            config_dir,
            config: RwLock::new(config),
            device_name,
            port,
            bridge_port,
            bridge_token,
            http_client,
            library_name: RwLock::new("Eagle Library".to_string()),
            library_path: RwLock::new(None),
            index: RwLock::new(LibraryIndex::default()),
            mdns: Mutex::new(mdns),
            ws_tx,
            token_gen_tx,
            shutdown_tx,
            client_count: AtomicUsize::new(0),
            visual_hash_indexed: AtomicUsize::new(0),
            visual_hash_total: AtomicUsize::new(0),
            visual_hash_running: AtomicBool::new(false),
            import_tx,
        })
    }

    pub async fn device_id(&self) -> String {
        self.config.read().await.device_id.clone()
    }

    pub async fn auth_token(&self) -> String {
        self.config.read().await.auth_token.clone()
    }

    pub async fn verify_auth_token(&self, candidate: &str) -> bool {
        let token = self.config.read().await.auth_token.clone();
        !candidate.is_empty() && token.eq_ignore_ascii_case(candidate.trim())
    }

    pub fn verify_bridge_token(&self, candidate: &str) -> bool {
        !candidate.is_empty() && candidate == self.bridge_token
    }

    pub async fn rotate_auth_token(&self) -> std::io::Result<String> {
        let new_token = crate::config::generate_auth_token();
        let updated = {
            let mut cfg = self.config.write().await;
            cfg.auth_token = new_token.clone();
            cfg.clone()
        };
        save_config(&self.config_dir, &updated)?;
        let next_gen = *self.token_gen_tx.borrow() + 1;
        let _ = self.token_gen_tx.send(next_gen);
        Ok(new_token)
    }

    pub async fn fetch_bridge_meta(&self) -> Result<InternalMetaResponse, String> {
        let url = format!("http://127.0.0.1:{}/internal/meta", self.bridge_port);
        let resp = self
            .http_client
            .get(&url)
            .header(HEADER_BRIDGE_TOKEN, &self.bridge_token)
            .send()
            .await
            .map_err(|e| format!("bridge request failed: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("bridge /internal/meta returned {}: {}", status, body));
        }

        resp.json::<InternalMetaResponse>()
            .await
            .map_err(|e| format!("invalid /internal/meta JSON: {}", e))
    }

    pub async fn fetch_merged_bridge_meta(&self) -> Result<InternalMetaResponse, String> {
        let mut meta = self.fetch_bridge_meta().await?;
        let lib_path = if !meta.library_path.trim().is_empty() {
            Some(meta.library_path.clone())
        } else {
            self.library_path.read().await.clone()
        };

        if let Some(path_str) = lib_path.filter(|s| !s.trim().is_empty()) {
            let disk_path = PathBuf::from(path_str);
            let disk_folders =
                tokio::task::spawn_blocking(move || read_folders_from_library_metadata(&disk_path))
                    .await
                    .unwrap_or_default();
            if !disk_folders.is_empty() {
                meta.folders = merge_folder_trees(meta.folders, disk_folders);
            }
        }

        Ok(meta)
    }

    pub async fn broadcast_meta_update(&self) {
        if let Ok(meta) = self.fetch_merged_bridge_meta().await {
            let new_name = if meta.library_name.trim().is_empty() {
                "Eagle Library".to_string()
            } else {
                meta.library_name.clone()
            };
            let _ = self.ws_tx.send(WsEvent::MetaUpdated(LibraryMeta {
                library_name: new_name,
                folders: meta.folders,
                tags: meta.tags,
            }));
        }
    }

    pub async fn update_items_via_bridge(
        &self,
        req: &InternalUpdateItemRequest,
    ) -> Result<(u16, UpdateItemResponse), String> {
        let url = format!("http://127.0.0.1:{}/internal/item/update", self.bridge_port);
        let resp = self
            .http_client
            .post(&url)
            .header(HEADER_BRIDGE_TOKEN, &self.bridge_token)
            .json(req)
            .send()
            .await
            .map_err(|e| format!("bridge request failed: {}", e))?;

        let status_code = resp.status().as_u16();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("failed reading bridge response: {}", e))?;

        let parsed: UpdateItemResponse = serde_json::from_str(&text).unwrap_or_else(|_| {
            UpdateItemResponse {
                ok: false,
                updated_ids: Vec::new(),
                failed: Vec::new(),
                error: Some(if text.trim().is_empty() {
                    format!("bridge /internal/item/update returned {}", status_code)
                } else {
                    text
                }),
            }
        });

        Ok((status_code, parsed))
    }

    pub async fn create_note_via_bridge(
        &self,
        req: &CreateNoteRequest,
    ) -> Result<InternalImportResponse, (u16, String)> {
        let url = format!("http://127.0.0.1:{}/internal/note", self.bridge_port);
        let resp = self
            .http_client
            .post(&url)
            .header(HEADER_BRIDGE_TOKEN, &self.bridge_token)
            .json(req)
            .send()
            .await
            .map_err(|e| (502, format!("bridge request failed: {}", e)))?;

        let status_code = resp.status().as_u16();
        let text = resp
            .text()
            .await
            .map_err(|e| (502, format!("failed reading bridge response: {}", e)))?;

        let parsed: InternalImportResponse = serde_json::from_str(&text).map_err(|e| {
            (
                if status_code >= 400 { status_code } else { 502 },
                format!("invalid /internal/note JSON: {} ({})", e, text),
            )
        })?;

        if status_code >= 400 || !parsed.ok {
            return Err((
                if status_code >= 400 { status_code } else { 500 },
                parsed
                    .error
                    .unwrap_or_else(|| format!("bridge /internal/note returned {}", status_code)),
            ));
        }

        Ok(parsed)
    }

    pub async fn rebuild_index_from_path(self: &Arc<Self>, path: &str) -> usize {
        let lib_path = PathBuf::from(path);
        let lib_key = path.to_string();
        let config_dir = self.config_dir.clone();
        let (rebuilt, has_pending) = tokio::task::spawn_blocking(move || {
            let mut idx = LibraryIndex::build_from_library(&lib_path);
            let cache = crate::visual_hash::load_hash_cache(&config_dir, &lib_key);
            idx.apply_cached_hashes(&cache);
            let has_pending = !idx.pending_dhash_jobs().is_empty();
            (idx, has_pending)
        })
        .await
        .unwrap_or_default();

        let count = rebuilt.len();
        *self.index.write().await = rebuilt;

        if has_pending {
            self.spawn_visual_hash_warmup(path.to_string());
        }

        count
    }

    /// Current `(indexed, total, running)` progress for background `dHash` warmup.
    pub fn visual_hash_progress(&self) -> (usize, usize, bool) {
        (
            self.visual_hash_indexed.load(Ordering::Relaxed),
            self.visual_hash_total.load(Ordering::Relaxed),
            self.visual_hash_running.load(Ordering::Relaxed),
        )
    }

    /// Spawn a background worker that computes missing `dHash` values from thumbnails
    /// and persists them into `<config_dir>/visual-hash-cache.json`.
    pub fn spawn_visual_hash_warmup(self: &Arc<Self>, library_key: String) {
        let state = Arc::clone(self);
        tokio::spawn(async move {
            let (jobs, total_lib) = {
                let idx = state.index.read().await;
                let pending = idx.pending_dhash_jobs();
                let total = idx.len();
                (pending, total)
            };
            let already_indexed = total_lib.saturating_sub(jobs.len());
            state.visual_hash_total.store(total_lib, Ordering::Relaxed);
            state
                .visual_hash_indexed
                .store(already_indexed, Ordering::Relaxed);
            if jobs.is_empty() {
                state.visual_hash_running.store(false, Ordering::Relaxed);
                return;
            }
            state.visual_hash_running.store(true, Ordering::Relaxed);
            let total = jobs.len();
            let mut computed_count = 0usize;
            let mut since_save = 0usize;
            for chunk in jobs.chunks(64) {
                let chunk_vec: Vec<(String, u64, i64, PathBuf)> = chunk.to_vec();
                let results = tokio::task::spawn_blocking(move || {
                    let mut out = Vec::with_capacity(chunk_vec.len());
                    for (id, _size, _mtime, path) in chunk_vec {
                        if let Some(hash) = crate::visual_hash::compute_dhash_from_path(&path) {
                            out.push((id, hash));
                        }
                    }
                    out
                })
                .await
                .unwrap_or_default();

                let processed = chunk.len();
                let prev_indexed = state
                    .visual_hash_indexed
                    .fetch_add(processed, Ordering::Relaxed);
                let _ = prev_indexed;

                if !results.is_empty() {
                    let batch_len = results.len();
                    let snapshot_opt = {
                        let mut idx = state.index.write().await;
                        for (id, hash) in results {
                            idx.set_item_dhash(&id, hash);
                            computed_count += 1;
                            since_save += 1;
                        }
                        if since_save >= 256 || batch_len == 0 {
                            since_save = 0;
                            Some(idx.export_hash_cache())
                        } else {
                            None
                        }
                    };
                    if let Some(snapshot) = snapshot_opt {
                        let config_dir = state.config_dir.clone();
                        let key = library_key.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            crate::visual_hash::save_hash_cache(&config_dir, &key, &snapshot);
                        })
                        .await;
                    }
                }
            }

            state.visual_hash_indexed.store(total_lib, Ordering::Relaxed);
            state.visual_hash_running.store(false, Ordering::Relaxed);

            if computed_count > 0 {
                let snapshot = {
                    let idx = state.index.read().await;
                    idx.export_hash_cache()
                };
                let config_dir = state.config_dir.clone();
                let key = library_key.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    crate::visual_hash::save_hash_cache(&config_dir, &key, &snapshot);
                })
                .await;
                eprintln!(
                    "[desktop-engine] visual hash warmup done: {}/{} images indexed",
                    computed_count, total
                );
            }
        });
    }

    /// Lazily compute and cache SHA-256 hashes only for library items sharing a candidate byte size.
    pub async fn ensure_sha256_for_sizes(&self, sizes: &HashSet<u64>) {
        if sizes.is_empty() {
            return;
        }
        let jobs = {
            let idx = self.index.read().await;
            idx.same_size_items_missing_sha(sizes)
        };
        if jobs.is_empty() {
            return;
        }

        let computed = tokio::task::spawn_blocking(move || {
            let mut out = Vec::with_capacity(jobs.len());
            for (id, _size, _mtime, path) in jobs {
                if let Some(sha) = crate::visual_hash::compute_sha256_file(&path) {
                    out.push((id, sha));
                }
            }
            out
        })
        .await
        .unwrap_or_default();

        if computed.is_empty() {
            return;
        }

        let snapshot = {
            let mut idx = self.index.write().await;
            for (id, sha) in computed {
                idx.set_item_sha256(&id, sha);
            }
            idx.export_hash_cache()
        };

        if let Some(lib_key) = self.library_path.read().await.clone() {
            let config_dir = self.config_dir.clone();
            let _ = tokio::task::spawn_blocking(move || {
                crate::visual_hash::save_hash_cache(&config_dir, &lib_key, &snapshot);
            })
            .await;
        }
    }

    /// Fetch library metadata from the Eagle bridge, update state/index/mDNS,
    /// and optionally broadcast `MetaUpdated` + `LibrarySwitched` WebSocket events.
    pub async fn sync_library(
        self: &Arc<Self>,
        broadcast_events: bool,
    ) -> Result<(InternalMetaResponse, usize), String> {
        let meta = self.fetch_merged_bridge_meta().await?;
        let new_name = if meta.library_name.trim().is_empty() {
            "Eagle Library".to_string()
        } else {
            meta.library_name.clone()
        };

        let prev_name = self.library_name.read().await.clone();
        *self.library_name.write().await = new_name.clone();
        if !meta.library_path.trim().is_empty() {
            *self.library_path.write().await = Some(meta.library_path.clone());
        }

        let indexed_items = if !meta.library_path.trim().is_empty() {
            self.rebuild_index_from_path(&meta.library_path).await
        } else {
            self.index.read().await.len()
        };

        if broadcast_events || new_name != prev_name {
            let mut mdns = self.mdns.lock().await;
            mdns.register(&new_name);
        }

        if broadcast_events {
            let public_meta = LibraryMeta {
                library_name: new_name.clone(),
                folders: meta.folders.clone(),
                tags: meta.tags.clone(),
            };
            let _ = self.ws_tx.send(WsEvent::MetaUpdated(public_meta));
            let _ = self.ws_tx.send(WsEvent::LibrarySwitched {
                library_name: new_name,
                library_path: meta.library_path.clone(),
            });
        }

        Ok((meta, indexed_items))
    }

    pub fn active_ws_clients(&self) -> usize {
        self.client_count.load(Ordering::Relaxed)
    }
}

pub async fn run_import_worker(state: Arc<AppState>, mut rx: mpsc::Receiver<ImportJob>) {
    let url = format!("http://127.0.0.1:{}/internal/import", state.bridge_port);

    while let Some(job) = rx.recv().await {
        let filename = job.meta.filename.clone();
        let temp_path_str = job.temp_path.to_string_lossy().to_string();

        let payload = InternalImportRequest {
            temp_path: temp_path_str,
            meta: job.meta,
        };

        let outcome: Result<String, String> = async {
            let resp = state
                .http_client
                .post(&url)
                .header(HEADER_BRIDGE_TOKEN, &state.bridge_token)
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("bridge request failed: {}", e))?;

            let status = resp.status();
            let text = resp
                .text()
                .await
                .map_err(|e| format!("failed reading bridge response: {}", e))?;

            if !status.is_success() {
                return Err(format!("bridge returned {}: {}", status, text));
            }

            let parsed: InternalImportResponse = serde_json::from_str(&text)
                .map_err(|e| format!("invalid bridge response JSON: {} ({})", e, text))?;

            if parsed.ok {
                Ok(parsed.item_id.unwrap_or_default())
            } else {
                Err(parsed
                    .error
                    .unwrap_or_else(|| "Eagle import returned ok=false".to_string()))
            }
        }
        .await;

        // Guarantee temp file cleanup in every outcome.
        if let Err(err) = tokio::fs::remove_file(&job.temp_path).await {
            if err.kind() != std::io::ErrorKind::NotFound {
                eprintln!(
                    "[desktop-engine] failed to delete temp file {}: {}",
                    job.temp_path.display(),
                    err
                );
            }
        }

        match outcome {
            Ok(item_id) => {
                let _ = state.ws_tx.send(WsEvent::ImportSuccess {
                    task_id: job.task_id,
                    item_id,
                    filename,
                });
                if let Some(lib_path) = state.library_path.read().await.clone() {
                    let state_clone = Arc::clone(&state);
                    tokio::spawn(async move {
                        let _ = state_clone.rebuild_index_from_path(&lib_path).await;
                    });
                }
            }
            Err(error) => {
                let _ = state.ws_tx.send(WsEvent::ImportFailed {
                    task_id: job.task_id,
                    filename,
                    error,
                });
            }
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawLibraryMetadataFile {
    folders: Vec<RawFolderNode>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawFolderNode {
    id: String,
    name: String,
    icon: String,
    #[serde(alias = "iconColor")]
    icon_color: String,
    children: Vec<RawFolderNode>,
}

impl RawFolderNode {
    fn into_folder_node(self) -> Option<FolderNode> {
        let id = self.id.trim().to_string();
        if id.is_empty() {
            return None;
        }
        let name = if self.name.trim().is_empty() {
            "Untitled Folder".to_string()
        } else {
            self.name
        };
        let children = self
            .children
            .into_iter()
            .filter_map(Self::into_folder_node)
            .collect();
        Some(FolderNode {
            id,
            name,
            icon: self.icon,
            icon_color: self.icon_color,
            children,
        })
    }
}

pub fn read_folders_from_library_metadata(library_path: &Path) -> Vec<FolderNode> {
    let meta_path = library_path.join("metadata.json");
    let Ok(bytes) = std::fs::read(&meta_path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_slice::<RawLibraryMetadataFile>(&bytes) else {
        return Vec::new();
    };
    parsed
        .folders
        .into_iter()
        .filter_map(RawFolderNode::into_folder_node)
        .collect()
}

fn collect_folder_ids(folders: &[FolderNode], out: &mut HashSet<String>) {
    for folder in folders {
        if !folder.id.trim().is_empty() {
            out.insert(folder.id.clone());
        }
        collect_folder_ids(&folder.children, out);
    }
}

fn index_fallback_nodes<'a>(folders: &'a [FolderNode], map: &mut HashMap<&'a str, &'a FolderNode>) {
    for folder in folders {
        if !folder.id.trim().is_empty() {
            map.entry(folder.id.as_str()).or_insert(folder);
        }
        index_fallback_nodes(&folder.children, map);
    }
}

fn prune_existing_subtree(node: FolderNode, seen_ids: &mut HashSet<String>) -> Option<FolderNode> {
    if node.id.trim().is_empty() || !seen_ids.insert(node.id.clone()) {
        return None;
    }
    let children = node
        .children
        .into_iter()
        .filter_map(|child| prune_existing_subtree(child, seen_ids))
        .collect();
    Some(FolderNode {
        id: node.id,
        name: node.name,
        icon: node.icon,
        icon_color: node.icon_color,
        children,
    })
}

fn merge_existing_node(
    node: &mut FolderNode,
    fallback_map: &HashMap<&str, &FolderNode>,
    seen_ids: &mut HashSet<String>,
) {
    if let Some(fb) = fallback_map.get(node.id.as_str()) {
        if node.name.trim().is_empty() && !fb.name.trim().is_empty() {
            node.name = fb.name.clone();
        }
        if node.icon.trim().is_empty() && !fb.icon.trim().is_empty() {
            node.icon = fb.icon.clone();
        }
        if node.icon_color.trim().is_empty() && !fb.icon_color.trim().is_empty() {
            node.icon_color = fb.icon_color.clone();
        }
        for child in &mut node.children {
            merge_existing_node(child, fallback_map, seen_ids);
        }
        for fb_child in &fb.children {
            if !seen_ids.contains(&fb_child.id) {
                if let Some(pruned) = prune_existing_subtree(fb_child.clone(), seen_ids) {
                    node.children.push(pruned);
                }
            }
        }
    } else {
        for child in &mut node.children {
            merge_existing_node(child, fallback_map, seen_ids);
        }
    }
}

/// Merge read-only `metadata.json` folders into bridge folders without duplicating existing IDs.
pub fn merge_folder_trees(mut primary: Vec<FolderNode>, fallback: Vec<FolderNode>) -> Vec<FolderNode> {
    if fallback.is_empty() {
        return primary;
    }
    if primary.is_empty() {
        return fallback;
    }

    let mut seen_ids = HashSet::new();
    collect_folder_ids(&primary, &mut seen_ids);

    let mut fallback_map = HashMap::new();
    index_fallback_nodes(&fallback, &mut fallback_map);

    for node in &mut primary {
        merge_existing_node(node, &fallback_map, &mut seen_ids);
    }

    for fb_root in fallback {
        if !seen_ids.contains(&fb_root.id) {
            if let Some(pruned) = prune_existing_subtree(fb_root, &mut seen_ids) {
                primary.push(pruned);
            }
        }
    }

    primary
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn library_metadata_folders_merge_missing_roots_and_children() {
        let tmp =
            std::env::temp_dir().join(format!("eaglesync-meta-merge-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();

        std::fs::write(
            tmp.join("metadata.json"),
            r#"{"folders":[{"id":"f-1","name":"手机相册","icon":"","iconColor":"blue","children":[{"id":"f-1-1","name":"2026年上半年","children":[],"iconColor":"blue"},{"id":"f-1-2","name":"2026年下半年","children":[],"iconColor":"purple"}]},{"id":"MX9VLO0A4DKMA","name":"二次元插画","children":[{"id":"MX9VLO0A4CHILD","name":"草稿","children":[],"iconColor":"yellow"}],"iconColor":"green"}]}"#,
        )
        .unwrap();

        let disk_folders = read_folders_from_library_metadata(&tmp);
        assert_eq!(disk_folders.len(), 2);
        assert_eq!(disk_folders[1].id, "MX9VLO0A4DKMA");
        assert_eq!(disk_folders[1].name, "二次元插画");
        assert_eq!(disk_folders[1].icon_color, "green");

        // Bridge returned f-1 with only f-1-1, missing f-1-2 and root MX9VLO0A4DKMA.
        let bridge_folders = vec![FolderNode {
            id: "f-1".to_string(),
            name: "手机相册".to_string(),
            icon: String::new(),
            icon_color: String::new(),
            children: vec![FolderNode {
                id: "f-1-1".to_string(),
                name: "2026年上半年".to_string(),
                icon: String::new(),
                icon_color: "#3B82F6".to_string(),
                children: vec![],
            }],
        }];

        let merged = merge_folder_trees(bridge_folders, disk_folders);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].id, "f-1");
        assert_eq!(merged[0].icon_color, "blue");
        assert_eq!(merged[0].children.len(), 2);
        assert_eq!(merged[0].children[0].icon_color, "#3B82F6");
        assert_eq!(merged[0].children[1].id, "f-1-2");
        assert_eq!(merged[0].children[1].name, "2026年下半年");
        assert_eq!(merged[1].id, "MX9VLO0A4DKMA");
        assert_eq!(merged[1].name, "二次元插画");
        assert_eq!(merged[1].children[0].id, "MX9VLO0A4CHILD");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
