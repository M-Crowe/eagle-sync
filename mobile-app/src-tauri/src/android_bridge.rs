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

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct ShareFilesArgs {
    paths: Vec<String>,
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

/// Open Android native multi-media picker and copy chosen URIs to `cacheDir/shared_in/`.
pub async fn pick_media_files<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<StagedFile>, String> {
    #[cfg(target_os = "android")]
    {
        let bridge = app.state::<ShareBridgeHandle<R>>();
        let resp: PickFilesResponse = bridge
            .0
            .run_mobile_plugin_async("pickFiles", serde_json::json!({}))
            .await
            .map_err(|e| format!("Android pickFiles failed: {}", e))?;
        return Ok(resp.files);
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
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
        assert_eq!(merged.website.as_deref(), Some("https://example.com"));
        assert_eq!(merged.text.as_deref(), Some("note"));
        assert!(merge_inbound_payloads(vec![]).is_none());
    }
}
