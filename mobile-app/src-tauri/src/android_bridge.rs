use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{
    plugin::{Builder as PluginBuilder, TauriPlugin},
    AppHandle, Manager, Runtime,
};

#[cfg(target_os = "android")]
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    plugin::PluginHandle,
    Emitter,
};

pub const SHARE_BRIDGE_PLUGIN_NAME: &str = "share-bridge";
pub const EVENT_SHARED_INBOUND: &str = "shared-inbound";

/// Single staged file returned from Android Share Intent or file picker.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct StagedFile {
    pub path: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    #[serde(alias = "sourceUri")]
    pub source_uri: Option<String>,
}

/// Inbound payload delivered by `ACTION_SEND` / `ACTION_SEND_MULTIPLE`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct InboundSharePayload {
    pub files: Vec<StagedFile>,
    pub text: Option<String>,
    pub website: Option<String>,
}

/// Result returned by `download_and_share_items`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShareOutResult {
    pub paths: Vec<String>,
    pub shared: bool,
}

/// Result returned by `save_items_to_gallery`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SaveToGalleryResult {
    pub saved: usize,
    pub failed: usize,
}

pub type GallerySaveResult = SaveToGalleryResult;

/// Result returned by `request_delete_originals`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DeleteOriginalsResult {
    pub deleted: usize,
    pub cancelled: bool,
    pub skipped: usize,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct ShareFilesArgs {
    paths: Vec<String>,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct RequestDeleteOriginalsArgs {
    uris: Vec<String>,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct OpenExternalUrlArgs {
    url: String,
}

#[cfg(target_os = "android")]
#[derive(Deserialize, Default)]
#[serde(default)]
struct OpenExternalUrlResponse {
    opened: bool,
}

#[cfg(target_os = "android")]
#[derive(Deserialize, Default)]
#[serde(default)]
struct PickFilesResponse {
    files: Vec<StagedFile>,
}

#[cfg(target_os = "android")]
#[derive(Deserialize, Default)]
#[serde(default)]
struct ShareFilesResponse {
    shared: bool,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct SetInboundChannelArgs {
    channel: Channel<serde_json::Value>,
}

#[cfg(target_os = "android")]
pub struct ShareBridgeHandle<R: Runtime>(pub PluginHandle<R>);

/// In-memory queue holding inbound share payloads until consumed by the frontend.
#[derive(Default)]
pub struct InboundShareQueue {
    pending: Mutex<Vec<InboundSharePayload>>,
}

impl InboundShareQueue {
    pub fn push(&self, payload: InboundSharePayload) {
        if let Ok(mut guard) = self.pending.lock() {
            guard.push(payload);
        }
    }

    pub fn drain_merged(&self) -> Option<InboundSharePayload> {
        let items: Vec<InboundSharePayload> = self
            .pending
            .lock()
            .ok()
            .map(|mut g| g.drain(..).collect())
            .unwrap_or_default();
        merge_inbound_payloads(items)
    }
}

pub fn merge_inbound_payloads(items: Vec<InboundSharePayload>) -> Option<InboundSharePayload> {
    if items.is_empty() {
        return None;
    }
    let mut merged = InboundSharePayload::default();
    for item in items {
        merged.files.extend(item.files);
        if merged.text.is_none() {
            merged.text = item.text.filter(|s| !s.trim().is_empty());
        }
        if merged.website.is_none() {
            merged.website = item.website.filter(|s| !s.trim().is_empty());
        }
    }
    if merged.files.is_empty() && merged.text.is_none() && merged.website.is_none() {
        None
    } else {
        Some(merged)
    }
}

/// Initialize the `share-bridge` Tauri plugin and register `ShareBridgePlugin` on Android.
pub fn init_plugin<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new(SHARE_BRIDGE_PLUGIN_NAME)
        .setup(|app, api| {
            app.manage(Arc::new(InboundShareQueue::default()));
            #[cfg(target_os = "android")]
            {
                let handle = api.register_android_plugin("com.eaglesync.mobile", "ShareBridgePlugin")?;
                app.manage(ShareBridgeHandle(handle.clone()));

                let app_handle = app.clone();
                let inbound_channel = Channel::new(move |body| {
                    if let InvokeResponseBody::Json(json) = body {
                        if let Ok(payload) = serde_json::from_str::<InboundSharePayload>(&json) {
                            if !payload.files.is_empty()
                                || payload.text.is_some()
                                || payload.website.is_some()
                            {
                                let _ = app_handle.emit(EVENT_SHARED_INBOUND, &payload);
                            }
                        }
                    }
                    Ok(())
                });

                tauri::async_runtime::spawn(async move {
                    let _ = handle
                        .run_mobile_plugin_async::<serde_json::Value>(
                            "setInboundChannel",
                            SetInboundChannelArgs {
                                channel: inbound_channel,
                            },
                        )
                        .await;
                });
            }
            #[cfg(not(target_os = "android"))]
            let _ = api;
            Ok(())
        })
        .build()
}

/// Trigger Android `Intent.createChooser` for downloaded files in `shared_out/`.
pub async fn share_files<R: Runtime>(
    app: &AppHandle<R>,
    paths: Vec<String>,
) -> Result<ShareOutResult, String> {
    if paths.is_empty() {
        return Ok(ShareOutResult {
            paths,
            shared: false,
        });
    }

    #[cfg(target_os = "android")]
    {
        let bridge = app.state::<ShareBridgeHandle<R>>();
        let resp: ShareFilesResponse = bridge
            .0
            .run_mobile_plugin_async("shareFiles", ShareFilesArgs { paths: paths.clone() })
            .await
            .map_err(|e| format!("Android shareFiles failed: {}", e))?;
        return Ok(ShareOutResult {
            paths,
            shared: resp.shared,
        });
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(ShareOutResult {
            paths,
            shared: false,
        })
    }
}

/// Open Android native picker (`"gallery"` or `"file"`) and copy chosen URIs to `cacheDir/shared_in/`.
pub async fn pick_media_files<R: Runtime>(
    app: &AppHandle<R>,
    mode: Option<String>,
) -> Result<Vec<StagedFile>, String> {
    #[cfg(target_os = "android")]
    {
        let bridge = app.state::<ShareBridgeHandle<R>>();
        let payload = serde_json::json!({
            "mode": mode.unwrap_or_else(|| "gallery".to_string())
        });
        let resp: PickFilesResponse = bridge
            .0
            .run_mobile_plugin_async("pickFiles", payload)
            .await
            .map_err(|e| format!("Android pickFiles failed: {}", e))?;
        return Ok(resp.files);
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, mode);
        Ok(Vec::new())
    }
}

/// Drain any pending inbound share payloads queued during cold start or desktop testing.
pub async fn consume_pending_inbound<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Option<InboundSharePayload>, String> {
    let mut batches = Vec::new();
    if let Some(queue) = app.try_state::<Arc<InboundShareQueue>>() {
        if let Some(item) = queue.drain_merged() {
            batches.push(item);
        }
    }

    #[cfg(target_os = "android")]
    {
        let bridge = app.state::<ShareBridgeHandle<R>>();
        let mobile_pending: Option<InboundSharePayload> = bridge
            .0
            .run_mobile_plugin_async("consumePendingInbound", serde_json::json!({}))
            .await
            .map_err(|e| format!("Android consumePendingInbound failed: {}", e))?;
        if let Some(item) = mobile_pending {
            batches.push(item);
        }
    }

    Ok(merge_inbound_payloads(batches))
}

/// Save downloaded files from `shared_out/` into the device's system gallery (`Pictures/Eagle Sync`).
pub async fn save_to_gallery<R: Runtime>(
    app: &AppHandle<R>,
    paths: Vec<String>,
) -> Result<SaveToGalleryResult, String> {
    if paths.is_empty() {
        return Ok(SaveToGalleryResult {
            saved: 0,
            failed: 0,
        });
    }

    #[cfg(target_os = "android")]
    {
        let bridge = app.state::<ShareBridgeHandle<R>>();
        let resp: SaveToGalleryResult = bridge
            .0
            .run_mobile_plugin_async("saveToGallery", ShareFilesArgs { paths })
            .await
            .map_err(|e| format!("Android saveToGallery failed: {}", e))?;
        return Ok(resp);
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(SaveToGalleryResult {
            saved: paths.len(),
            failed: 0,
        })
    }
}

pub fn partition_content_uris(uris: Vec<String>) -> (Vec<String>, usize) {
    let total = uris.len();
    let valid: Vec<String> = uris
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("content://"))
        .collect();
    let skipped = total.saturating_sub(valid.len());
    (valid, skipped)
}

/// Prompt Android `MediaStore.createDeleteRequest` for staged originals with valid `content://` URIs.
pub async fn request_delete_originals<R: Runtime>(
    app: &AppHandle<R>,
    uris: Vec<String>,
) -> Result<DeleteOriginalsResult, String> {
    let (valid_uris, invalid_skipped) = partition_content_uris(uris);
    if valid_uris.is_empty() {
        return Ok(DeleteOriginalsResult {
            deleted: 0,
            cancelled: false,
            skipped: invalid_skipped,
        });
    }

    #[cfg(target_os = "android")]
    {
        let bridge = app.state::<ShareBridgeHandle<R>>();
        let mut resp: DeleteOriginalsResult = bridge
            .0
            .run_mobile_plugin_async(
                "requestDeleteOriginals",
                RequestDeleteOriginalsArgs { uris: valid_uris },
            )
            .await
            .map_err(|e| format!("Android requestDeleteOriginals failed: {}", e))?;
        resp.skipped = resp.skipped.saturating_add(invalid_skipped);
        return Ok(resp);
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(DeleteOriginalsResult {
            deleted: 0,
            cancelled: false,
            skipped: valid_uris.len().saturating_add(invalid_skipped),
        })
    }
}

pub fn validate_external_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL cannot be empty".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("Only http:// or https:// URLs can be opened externally".to_string());
    }
    Ok(trimmed.to_string())
}

/// Open an external `http://` or `https://` URL in the system browser.
pub async fn open_external_url<R: Runtime>(
    app: &AppHandle<R>,
    url: String,
) -> Result<bool, String> {
    let validated = validate_external_url(&url)?;

    #[cfg(target_os = "android")]
    {
        let bridge = app.state::<ShareBridgeHandle<R>>();
        let resp: OpenExternalUrlResponse = bridge
            .0
            .run_mobile_plugin_async("openExternalUrl", OpenExternalUrlArgs { url: validated })
            .await
            .map_err(|e| format!("Android openExternalUrl failed: {}", e))?;
        return Ok(resp.opened);
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, validated);
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_inbound_combines_files_and_metadata() {
        let merged = merge_inbound_payloads(vec![
            InboundSharePayload {
                files: vec![StagedFile {
                    path: "/cache/shared_in/a.png".to_string(),
                    name: "a.png".to_string(),
                    mime: "image/png".to_string(),
                    size: 123,
                    source_uri: Some("content://media/external/images/media/42".to_string()),
                }],
                text: None,
                website: Some("https://example.com".to_string()),
            },
            InboundSharePayload {
                files: vec![],
                text: Some("note".to_string()),
                website: None,
            },
        ])
        .unwrap();

        assert_eq!(merged.files.len(), 1);
        assert_eq!(
            merged.files[0].source_uri.as_deref(),
            Some("content://media/external/images/media/42")
        );
        assert_eq!(merged.website.as_deref(), Some("https://example.com"));
        assert_eq!(merged.text.as_deref(), Some("note"));
        assert!(merge_inbound_payloads(vec![]).is_none());
    }

    #[test]
    fn staged_file_deserializes_source_uri_aliases_and_partitions_uris() {
        let snake: StagedFile = serde_json::from_str(
            r#"{"path":"/a.jpg","name":"a.jpg","mime":"image/jpeg","size":10,"source_uri":"content://media/1"}"#,
        )
        .unwrap();
        let camel: StagedFile = serde_json::from_str(
            r#"{"path":"/a.jpg","name":"a.jpg","mime":"image/jpeg","size":10,"sourceUri":"content://media/1"}"#,
        )
        .unwrap();
        assert_eq!(snake, camel);

        let (valid, skipped) = partition_content_uris(vec![
            "content://media/external/images/media/1".to_string(),
            "file:///sdcard/a.jpg".to_string(),
            "".to_string(),
        ]);
        assert_eq!(valid, vec!["content://media/external/images/media/1"]);
        assert_eq!(skipped, 2);
    }

    #[test]
    fn validate_external_url_allows_http_and_rejects_unsafe_schemes() {
        assert_eq!(
            validate_external_url("  https://eagle.cool/test ").unwrap(),
            "https://eagle.cool/test"
        );
        assert_eq!(
            validate_external_url("HTTP://192.168.1.2:8080/a").unwrap(),
            "HTTP://192.168.1.2:8080/a"
        );
        assert!(validate_external_url("").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///etc/passwd").is_err());
    }
}
