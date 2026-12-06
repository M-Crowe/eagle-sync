use crate::config::{save_config, EngineConfig};
use crate::index::LibraryIndex;
use crate::mdns::MdnsAdvertiser;
use core_protocol::{
    CreateNoteRequest, InternalImportRequest, InternalImportResponse, InternalMetaResponse,
    InternalUpdateItemRequest, LibraryMeta, UpdateItemResponse, UploadMeta, WsEvent,
    HEADER_BRIDGE_TOKEN,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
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

    pub async fn broadcast_meta_update(&self) {
        if let Ok(meta) = self.fetch_bridge_meta().await {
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

    pub async fn rebuild_index_from_path(&self, path: &str) -> usize {
        let lib_path = PathBuf::from(path);
        let rebuilt = tokio::task::spawn_blocking(move || LibraryIndex::build_from_library(&lib_path))
            .await
            .unwrap_or_default();
        let count = rebuilt.len();
        *self.index.write().await = rebuilt;
        count
    }

    /// Fetch library metadata from the Eagle bridge, update state/index/mDNS,
    /// and optionally broadcast `MetaUpdated` + `LibrarySwitched` WebSocket events.
    pub async fn sync_library(
        &self,
        broadcast_events: bool,
    ) -> Result<(InternalMetaResponse, usize), String> {
        let meta = self.fetch_bridge_meta().await?;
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
