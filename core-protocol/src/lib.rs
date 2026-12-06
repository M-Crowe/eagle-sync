//! Shared protocol constants, HTTP/Bridge contracts, and WebSocket events for Eagle Sync v2.

use serde::{Deserialize, Serialize};

/// mDNS service type advertised by the desktop sync engine.
pub const MDNS_SERVICE_TYPE: &str = "_eaglesync._tcp.local.";

/// Current Eagle Sync wire protocol version.
pub const PROTOCOL_VERSION: u16 = 2;

/// HTTP header carrying the pairing / session auth token.
pub const HEADER_AUTH_TOKEN: &str = "x-auth-token";

/// HTTP header carrying Base64-encoded UTF-8 JSON [`UploadMeta`].
pub const HEADER_UPLOAD_META: &str = "x-upload-meta";

/// HTTP header carrying the local IPC bridge token between `desktop-engine` and `eagle-plugin`.
pub const HEADER_BRIDGE_TOKEN: &str = "x-bridge-token";

/// Device discovery and handshake metadata returned by ping/discover endpoints.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DeviceInfo {
    pub device_id: String,
    pub device_name: String,
    pub library_name: String,
    pub library_path: Option<String>,
    pub port: u16,
    pub protocol_version: u16,
}

/// Upload metadata decoded from `x-upload-meta` and forwarded to the Eagle bridge.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UploadMeta {
    pub filename: String,
    pub folders: Vec<String>,
    pub tags: Vec<String>,
    pub star: u8,
    pub annotation: String,
    pub website: Option<String>,
}

/// Hierarchical folder node from the active Eagle library.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct FolderNode {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub icon_color: String,
    pub children: Vec<FolderNode>,
}

/// Tag summary with item count and display color.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct TagItem {
    pub name: String,
    pub count: u64,
    pub color: String,
}

/// Public library metadata snapshot exposed to paired clients.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LibraryMeta {
    pub library_name: String,
    pub folders: Vec<FolderNode>,
    pub tags: Vec<TagItem>,
}

/// Lightweight item representation for paginated library browsing.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ItemSummary {
    pub id: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub width: u32,
    pub height: u32,
    pub star: u8,
    pub tags: Vec<String>,
    pub folders: Vec<String>,
    pub has_thumbnail: bool,
    pub mtime: i64,
}

/// Paginated item query response.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PagedItemsResponse {
    pub total: usize,
    pub page: usize,
    pub limit: usize,
    pub has_more: bool,
    pub items: Vec<ItemSummary>,
}

/// Internal bridge response from `GET /internal/meta`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct InternalMetaResponse {
    pub library_name: String,
    pub library_path: String,
    pub folders: Vec<FolderNode>,
    pub tags: Vec<TagItem>,
}

/// Internal bridge request body for `POST /internal/import`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct InternalImportRequest {
    pub temp_path: String,
    pub meta: UploadMeta,
}

/// Internal bridge response body for `POST /internal/import`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct InternalImportResponse {
    pub ok: bool,
    pub item_id: Option<String>,
    pub error: Option<String>,
}

/// Internal bridge request body for `POST /internal/item/update`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct InternalUpdateItemRequest {
    pub item_id: String,
    pub folders: Option<Vec<String>>,
    pub tags: Option<Vec<String>>,
    pub star: Option<u8>,
    pub annotation: Option<String>,
    pub website: Option<String>,
}

/// Real-time WebSocket event pushed over `/v2/ws`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "snake_case")]
pub enum WsEvent {
    Connected {
        device_id: String,
        library_name: String,
    },
    MetaUpdated(LibraryMeta),
    LibrarySwitched {
        library_name: String,
        library_path: String,
    },
    ImportSuccess {
        task_id: String,
        item_id: String,
        filename: String,
    },
    ImportFailed {
        task_id: String,
        filename: String,
        error: String,
    },
    Ping,
    Pong,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constants_match_spec() {
        assert_eq!(MDNS_SERVICE_TYPE, "_eaglesync._tcp.local.");
        assert_eq!(PROTOCOL_VERSION, 2);
        assert_eq!(HEADER_AUTH_TOKEN, "x-auth-token");
        assert_eq!(HEADER_UPLOAD_META, "x-upload-meta");
        assert_eq!(HEADER_BRIDGE_TOKEN, "x-bridge-token");
    }

    #[test]
    fn upload_meta_defaults_and_unicode_roundtrip() {
        let minimal: UploadMeta = serde_json::from_str(r#"{"filename":"测试.png"}"#).unwrap();
        assert_eq!(minimal.filename, "测试.png");
        assert!(minimal.folders.is_empty());
        assert!(minimal.tags.is_empty());
        assert_eq!(minimal.star, 0);
        assert_eq!(minimal.annotation, "");
        assert_eq!(minimal.website, None);

        let full = UploadMeta {
            filename: "测试灵感_图集.png".to_string(),
            folders: vec!["f-1".to_string()],
            tags: vec!["UI".to_string(), "中文标签".to_string()],
            star: 5,
            annotation: "灵感参考".to_string(),
            website: Some("https://example.com".to_string()),
        };
        let json = serde_json::to_string(&full).unwrap();
        let decoded: UploadMeta = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, full);
    }

    #[test]
    fn ws_event_serialization_format() {
        let connected = WsEvent::Connected {
            device_id: "dev-1".to_string(),
            library_name: "相片".to_string(),
        };
        let v: serde_json::Value = serde_json::to_value(&connected).unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "type": "connected",
                "data": {
                    "device_id": "dev-1",
                    "library_name": "相片"
                }
            })
        );

        let meta_updated = WsEvent::MetaUpdated(LibraryMeta {
            library_name: "相片".to_string(),
            folders: vec![FolderNode {
                id: "f-1".to_string(),
                name: "Inbox".to_string(),
                icon: "".to_string(),
                icon_color: "#3B82F6".to_string(),
                children: vec![],
            }],
            tags: vec![TagItem {
                name: "UI".to_string(),
                count: 12,
                color: "".to_string(),
            }],
        });
        let meta_json = serde_json::to_string(&meta_updated).unwrap();
        let meta_back: WsEvent = serde_json::from_str(&meta_json).unwrap();
        assert_eq!(meta_back, meta_updated);

        let ping_json = serde_json::to_string(&WsEvent::Ping).unwrap();
        assert_eq!(ping_json, r#"{"type":"ping"}"#);
        let pong_json = serde_json::to_string(&WsEvent::Pong).unwrap();
        assert_eq!(pong_json, r#"{"type":"pong"}"#);
    }

    #[test]
    fn internal_and_paged_contracts_roundtrip() {
        let req = InternalUpdateItemRequest {
            item_id: "item-1".to_string(),
            folders: Some(vec!["f-1".to_string()]),
            tags: None,
            star: Some(4),
            annotation: None,
            website: Some("https://eagle.cool".to_string()),
        };
        let req_json = serde_json::to_string(&req).unwrap();
        let req_back: InternalUpdateItemRequest = serde_json::from_str(&req_json).unwrap();
        assert_eq!(req_back, req);

        let paged = PagedItemsResponse {
            total: 1,
            page: 1,
            limit: 50,
            has_more: false,
            items: vec![ItemSummary {
                id: "item-1".to_string(),
                name: "sample".to_string(),
                ext: "png".to_string(),
                size: 1024,
                width: 800,
                height: 600,
                star: 5,
                tags: vec!["UI".to_string()],
                folders: vec!["f-1".to_string()],
                has_thumbnail: true,
                mtime: 1700000000,
            }],
        };
        let paged_json = serde_json::to_string(&paged).unwrap();
        let paged_back: PagedItemsResponse = serde_json::from_str(&paged_json).unwrap();
        assert_eq!(paged_back, paged);
    }
}
