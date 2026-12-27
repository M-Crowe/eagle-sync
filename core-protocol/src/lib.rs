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

/// Dominant palette color extracted by Eagle, with coverage expressed in permille (`0..=1000`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(default)]
pub struct PaletteColor {
    pub color: [u8; 3],
    pub ratio_permille: u16,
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
    pub annotation: String,
    pub url: String,
    pub palettes: Vec<PaletteColor>,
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

/// Request body for single-item `PATCH /v2/items/:id` updates.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateItemRequest {
    pub folders: Option<Vec<String>>,
    pub tags: Option<Vec<String>>,
    pub tags_add: Option<Vec<String>>,
    pub tags_remove: Option<Vec<String>>,
    pub star: Option<u8>,
    pub annotation: Option<String>,
    #[serde(alias = "url")]
    pub website: Option<String>,
}

/// Request body for `POST /v2/items/batch-update`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct BatchUpdateItemsRequest {
    pub item_ids: Vec<String>,
    pub folders: Option<Vec<String>>,
    pub tags: Option<Vec<String>>,
    pub tags_add: Option<Vec<String>>,
    pub tags_remove: Option<Vec<String>>,
    pub star: Option<u8>,
    pub annotation: Option<String>,
    #[serde(alias = "url")]
    pub website: Option<String>,
}

/// Internal bridge request body for `POST /internal/item/update`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct InternalUpdateItemRequest {
    pub item_id: String,
    pub item_ids: Vec<String>,
    pub folders: Option<Vec<String>>,
    pub tags: Option<Vec<String>>,
    pub tags_add: Option<Vec<String>>,
    pub tags_remove: Option<Vec<String>>,
    pub star: Option<u8>,
    pub annotation: Option<String>,
    #[serde(alias = "url")]
    pub website: Option<String>,
}

/// Response body for `PATCH /v2/items/:id`, `POST /v2/items/batch-update`, and `POST /internal/item/update`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdateItemResponse {
    pub ok: bool,
    pub updated_ids: Vec<String>,
    pub failed: Vec<String>,
    pub error: Option<String>,
}

/// Request body for `POST /v2/note` and `POST /internal/note` (bookmark or text-only note).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CreateNoteRequest {
    pub title: Option<String>,
    #[serde(alias = "url")]
    pub website: Option<String>,
    pub annotation: String,
    pub folders: Vec<String>,
    pub tags: Vec<String>,
    pub star: u8,
}

/// Response body for `POST /v2/note`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CreateNoteResponse {
    pub ok: bool,
    pub task_id: String,
    pub item_id: Option<String>,
    pub error: Option<String>,
}

/// Maximum Hamming distance (out of 64 bits) treated as visually similar.
pub const DHASH_MAX_DISTANCE: u32 = 6;

/// Compute a 64-bit difference hash (dHash) from a 9x8 row-major grayscale luminance buffer.
pub fn compute_dhash_from_luma_9x8(luma: &[u8]) -> Option<u64> {
    if luma.len() < 9 * 8 {
        return None;
    }
    let mut hash: u64 = 0;
    for y in 0..8usize {
        let row = y * 9;
        for x in 0..8usize {
            if luma[row + x] > luma[row + x + 1] {
                hash |= 1u64 << (y * 8 + x);
            }
        }
    }
    Some(hash)
}

/// Format a 64-bit dHash as a 16-char lowercase hexadecimal string.
pub fn format_dhash_hex(hash: u64) -> String {
    format!("{:016x}", hash)
}

/// Parse a 16-char hexadecimal dHash string.
pub fn parse_dhash_hex(raw: &str) -> Option<u64> {
    let trimmed = raw.trim().trim_start_matches("0x").trim_start_matches("0X");
    if trimmed.is_empty() || trimmed.len() > 16 {
        return None;
    }
    u64::from_str_radix(trimmed, 16).ok()
}

/// Hamming distance between two 64-bit dHash fingerprints.
pub fn dhash_hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// Convert a 64-bit dHash Hamming distance into a 0..=100 similarity percentage.
pub fn dhash_similarity_percent(distance: u32) -> u8 {
    let clamped = distance.min(64);
    (((64 - clamped) * 100) / 64) as u8
}

/// Candidate file metadata sent by a client to check for existing library duplicates.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DuplicateCandidate {
    pub client_id: String,
    pub filename: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dhash: Option<String>,
}

/// Matched duplicate entry found in the active library index.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DuplicateMatch {
    pub client_id: String,
    pub existing_item_id: String,
    pub existing_name: String,
    /// Match method: `"exact_hash"`, `"filename_size"`, `"visual_exact"`, or `"visual_similar"`.
    pub match_kind: String,
    /// Similarity percentage (`100` for exact matches).
    pub similarity: u8,
    /// Hamming distance (`0..=64`) when matched via perceptual `dHash`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distance: Option<u8>,
    pub existing_ext: String,
    pub existing_size: u64,
    pub existing_width: u32,
    pub existing_height: u32,
}

/// Request body for `POST /v2/items/check-duplicates`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DuplicateCheckRequest {
    pub candidates: Vec<DuplicateCandidate>,
}

/// Response body for `POST /v2/items/check-duplicates`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DuplicateCheckResponse {
    pub matches: Vec<DuplicateMatch>,
    pub visual_indexed: usize,
    pub visual_total: usize,
    pub visual_indexing: bool,
}

/// Extracted EXIF metadata fields for an image item.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ItemExifInfo {
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens_model: Option<String>,
    pub focal_length: Option<String>,
    pub f_number: Option<String>,
    pub exposure_time: Option<String>,
    pub iso: Option<u32>,
    pub taken_at: Option<String>,
    pub software: Option<String>,
}

/// Response body for `GET /v2/items/:id/exif`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ItemExifResponse {
    pub ok: bool,
    pub has_exif: bool,
    pub exif: ItemExifInfo,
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
    ItemUpdated {
        item_ids: Vec<String>,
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
            item_ids: vec!["item-1".to_string(), "item-2".to_string()],
            folders: Some(vec!["f-1".to_string()]),
            tags: None,
            tags_add: Some(vec!["NewTag".to_string()]),
            tags_remove: Some(vec!["OldTag".to_string()]),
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
                annotation: "note".to_string(),
                url: "https://eagle.cool".to_string(),
                palettes: vec![PaletteColor {
                    color: [255, 128, 0],
                    ratio_permille: 420,
                }],
            }],
        };
        let paged_json = serde_json::to_string(&paged).unwrap();
        let paged_back: PagedItemsResponse = serde_json::from_str(&paged_json).unwrap();
        assert_eq!(paged_back, paged);
    }

    #[test]
    fn v120_contracts_defaults_and_roundtrip() {
        // Legacy ItemSummary JSON without annotation/url/palettes must still deserialize cleanly.
        let legacy_summary: ItemSummary =
            serde_json::from_str(r#"{"id":"legacy-1","name":"old","ext":"jpg"}"#).unwrap();
        assert_eq!(legacy_summary.id, "legacy-1");
        assert_eq!(legacy_summary.annotation, "");
        assert_eq!(legacy_summary.url, "");
        assert!(legacy_summary.palettes.is_empty());

        let batch = BatchUpdateItemsRequest {
            item_ids: vec!["a".to_string(), "b".to_string()],
            folders: Some(vec!["f-1".to_string()]),
            tags: None,
            tags_add: Some(vec!["UI".to_string()]),
            tags_remove: Some(vec!["Temp".to_string()]),
            star: Some(5),
            annotation: Some("updated".to_string()),
            website: Some("https://example.com".to_string()),
        };
        let batch_back: BatchUpdateItemsRequest =
            serde_json::from_str(&serde_json::to_string(&batch).unwrap()).unwrap();
        assert_eq!(batch_back, batch);

        let update_resp = UpdateItemResponse {
            ok: true,
            updated_ids: vec!["a".to_string()],
            failed: vec!["b".to_string()],
            error: Some("b not found".to_string()),
        };
        let update_resp_back: UpdateItemResponse =
            serde_json::from_str(&serde_json::to_string(&update_resp).unwrap()).unwrap();
        assert_eq!(update_resp_back, update_resp);

        let note_req = CreateNoteRequest {
            title: Some("Ref link".to_string()),
            website: Some("https://example.com".to_string()),
            annotation: "Great UI inspiration".to_string(),
            folders: vec!["f-1".to_string()],
            tags: vec!["Bookmark".to_string()],
            star: 4,
        };
        let note_req_back: CreateNoteRequest =
            serde_json::from_str(&serde_json::to_string(&note_req).unwrap()).unwrap();
        assert_eq!(note_req_back, note_req);

        let note_resp = CreateNoteResponse {
            ok: true,
            task_id: "task-1".to_string(),
            item_id: Some("item-99".to_string()),
            error: None,
        };
        let note_resp_back: CreateNoteResponse =
            serde_json::from_str(&serde_json::to_string(&note_resp).unwrap()).unwrap();
        assert_eq!(note_resp_back, note_resp);

        let dup_req = DuplicateCheckRequest {
            candidates: vec![DuplicateCandidate {
                client_id: "c-1".to_string(),
                filename: "photo.png".to_string(),
                size: 12345,
                sha256: Some("a".repeat(64)),
                dhash: Some("0123456789abcdef".to_string()),
            }],
        };
        let dup_req_back: DuplicateCheckRequest =
            serde_json::from_str(&serde_json::to_string(&dup_req).unwrap()).unwrap();
        assert_eq!(dup_req_back, dup_req);

        let dup_resp = DuplicateCheckResponse {
            matches: vec![DuplicateMatch {
                client_id: "c-1".to_string(),
                existing_item_id: "item-1".to_string(),
                existing_name: "photo".to_string(),
                match_kind: "visual_similar".to_string(),
                similarity: 96,
                distance: Some(2),
                existing_ext: "png".to_string(),
                existing_size: 12345,
                existing_width: 1920,
                existing_height: 1080,
            }],
            visual_indexed: 100,
            visual_total: 100,
            visual_indexing: false,
        };
        let dup_resp_back: DuplicateCheckResponse =
            serde_json::from_str(&serde_json::to_string(&dup_resp).unwrap()).unwrap();
        assert_eq!(dup_resp_back, dup_resp);

        let sample_luma: Vec<u8> = (0..72u8).collect();
        let h = compute_dhash_from_luma_9x8(&sample_luma).unwrap();
        assert_eq!(dhash_hamming_distance(h, h), 0);
        assert_eq!(parse_dhash_hex(&format_dhash_hex(h)), Some(h));
        assert_eq!(dhash_similarity_percent(0), 100);
        assert_eq!(dhash_similarity_percent(6), 90);

        let evt = WsEvent::ItemUpdated {
            item_ids: vec!["item-1".to_string(), "item-2".to_string()],
        };
        let evt_val = serde_json::to_value(&evt).unwrap();
        assert_eq!(
            evt_val,
            serde_json::json!({
                "type": "item_updated",
                "data": { "item_ids": ["item-1", "item-2"] }
            })
        );
        let evt_back: WsEvent = serde_json::from_value(evt_val).unwrap();
        assert_eq!(evt_back, evt);

        let exif_resp = ItemExifResponse {
            ok: true,
            has_exif: true,
            exif: ItemExifInfo {
                camera_make: Some("SONY".to_string()),
                camera_model: Some("ILCE-7M4".to_string()),
                lens_model: Some("FE 35mm F1.4 GM".to_string()),
                focal_length: Some("35mm".to_string()),
                f_number: Some("f/1.8".to_string()),
                exposure_time: Some("1/250s".to_string()),
                iso: Some(100),
                taken_at: Some("2026-12-01 14:30:00".to_string()),
                software: Some("Lightroom".to_string()),
            },
        };
        let exif_back: ItemExifResponse =
            serde_json::from_str(&serde_json::to_string(&exif_resp).unwrap()).unwrap();
        assert_eq!(exif_back, exif_resp);
    }
}
