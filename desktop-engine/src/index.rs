use core_protocol::{ItemSummary, PagedItemsResponse};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const IMAGE_FALLBACK_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif",
];

#[derive(Debug, Clone)]
pub struct IndexedItem {
    pub summary: ItemSummary,
    pub annotation_lower: String,
    pub name_lower: String,
    pub ext_lower: String,
    pub tags_lower: Vec<String>,
    pub thumb_path: Option<PathBuf>,
    pub file_path: Option<PathBuf>,
}

#[derive(Debug, Default)]
pub struct LibraryIndex {
    /// Sorted newest-first (`mtime` descending) for fast pagination.
    items: Vec<IndexedItem>,
    by_id: HashMap<String, usize>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawMetadataJson {
    id: String,
    name: String,
    ext: String,
    size: u64,
    width: u32,
    height: u32,
    star: u8,
    tags: Vec<String>,
    folders: Vec<String>,
    annotation: String,
    mtime: i64,
    #[serde(rename = "modificationTime")]
    modification_time: i64,
    btime: i64,
    #[serde(rename = "isDeleted")]
    is_deleted: bool,
    #[serde(rename = "noThumbnail")]
    no_thumbnail: bool,
}

#[derive(Debug, Default, Clone)]
pub struct ItemQuery {
    pub q: Option<String>,
    pub folder: Option<String>,
    pub tag: Option<String>,
    pub unfiled: bool,
    pub page: usize,
    pub limit: usize,
}

impl LibraryIndex {
    /// Scan `<library_path>/images/*.info/metadata.json` read-only and build an in-memory index.
    pub fn build_from_library(library_path: &Path) -> Self {
        let images_dir = library_path.join("images");
        let entries = match fs::read_dir(&images_dir) {
            Ok(rd) => rd,
            Err(err) => {
                eprintln!(
                    "[desktop-engine] failed to read library images dir {}: {}",
                    images_dir.display(),
                    err
                );
                return Self::default();
            }
        };

        let mut items = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(dir_name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if !dir_name.ends_with(".info") {
                continue;
            }
            let dir_id = dir_name.trim_end_matches(".info");
            if let Some(indexed) = load_info_dir(&path, dir_id) {
                items.push(indexed);
            }
        }

        // Sort newest first by mtime descending, then id for deterministic order.
        items.sort_by(|a, b| {
            b.summary
                .mtime
                .cmp(&a.summary.mtime)
                .then_with(|| a.summary.id.cmp(&b.summary.id))
        });

        let mut by_id = HashMap::with_capacity(items.len());
        for (idx, item) in items.iter().enumerate() {
            by_id.insert(item.summary.id.clone(), idx);
        }

        Self { items, by_id }
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn query(&self, params: &ItemQuery) -> PagedItemsResponse {
        let q_lower = params
            .q
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_lowercase());
        let folder_filter = params
            .folder
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let tag_filter = params
            .tag
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let page = params.page.max(1);
        let limit = params.limit.clamp(1, 200);
        let offset = (page - 1) * limit;

        let mut matched: Vec<ItemSummary> = Vec::new();
        let mut total = 0usize;

        for item in &self.items {
            if params.unfiled && !item.summary.folders.is_empty() {
                continue;
            }
            if let Some(folder) = folder_filter {
                if !item.summary.folders.iter().any(|f| f == folder) {
                    continue;
                }
            }
            if let Some(tag) = tag_filter {
                if !item
                    .summary
                    .tags
                    .iter()
                    .any(|t| t == tag || t.eq_ignore_ascii_case(tag))
                {
                    continue;
                }
            }
            if let Some(ref q) = q_lower {
                let hit = item.name_lower.contains(q)
                    || item.ext_lower.contains(q)
                    || item.annotation_lower.contains(q)
                    || item.tags_lower.iter().any(|t| t.contains(q));
                if !hit {
                    continue;
                }
            }

            if total >= offset && matched.len() < limit {
                matched.push(item.summary.clone());
            }
            total += 1;
        }

        let has_more = offset + matched.len() < total;
        PagedItemsResponse {
            total,
            page,
            limit,
            has_more,
            items: matched,
        }
    }

    pub fn resolve_thumb_path(&self, id: &str) -> Option<(PathBuf, String)> {
        let idx = *self.by_id.get(id)?;
        let item = &self.items[idx];
        if let Some(ref thumb) = item.thumb_path {
            if thumb.exists() {
                return Some((thumb.clone(), "png".to_string()));
            }
        }
        if IMAGE_FALLBACK_EXTS.contains(&item.ext_lower.as_str()) {
            if let Some(ref file) = item.file_path {
                if file.exists() {
                    return Some((file.clone(), item.ext_lower.clone()));
                }
            }
        }
        None
    }

    pub fn resolve_file_path(&self, id: &str) -> Option<PathBuf> {
        let idx = *self.by_id.get(id)?;
        let item = &self.items[idx];
        item.file_path.as_ref().filter(|p| p.exists()).cloned()
    }
}

fn load_info_dir(info_dir: &Path, dir_id: &str) -> Option<IndexedItem> {
    let meta_path = info_dir.join("metadata.json");
    let raw_bytes = fs::read(&meta_path).ok()?;
    let raw: RawMetadataJson = serde_json::from_slice(&raw_bytes).ok()?;
    if raw.is_deleted {
        return None;
    }

    let id = if raw.id.trim().is_empty() {
        dir_id.to_string()
    } else {
        raw.id.trim().to_string()
    };

    let ext = raw.ext.trim().trim_start_matches('.').to_string();
    let ext_lower = ext.to_lowercase();

    let (thumb_path, file_path) = resolve_assets_in_info_dir(info_dir, &raw.name, &ext_lower);

    let has_thumbnail = if raw.no_thumbnail {
        thumb_path.is_some()
    } else {
        thumb_path.is_some()
            || (IMAGE_FALLBACK_EXTS.contains(&ext_lower.as_str()) && file_path.is_some())
    };

    let mtime = if raw.modification_time > 0 {
        raw.modification_time
    } else if raw.mtime > 0 {
        raw.mtime
    } else {
        raw.btime
    };

    let name_lower = raw.name.to_lowercase();
    let annotation_lower = raw.annotation.to_lowercase();
    let tags_lower = raw.tags.iter().map(|t| t.to_lowercase()).collect();

    let summary = ItemSummary {
        id,
        name: raw.name,
        ext,
        size: raw.size,
        width: raw.width,
        height: raw.height,
        star: raw.star,
        tags: raw.tags,
        folders: raw.folders,
        has_thumbnail,
        mtime,
    };

    Some(IndexedItem {
        summary,
        annotation_lower,
        name_lower,
        ext_lower,
        tags_lower,
        thumb_path,
        file_path,
    })
}

fn resolve_assets_in_info_dir(
    info_dir: &Path,
    name: &str,
    ext_lower: &str,
) -> (Option<PathBuf>, Option<PathBuf>) {
    let mut thumb_path = None;
    let mut file_path = None;

    if !name.is_empty() {
        let exact_thumb = info_dir.join(format!("{}_thumbnail.png", name));
        if exact_thumb.is_file() {
            thumb_path = Some(exact_thumb);
        }
        if !ext_lower.is_empty() {
            let exact_file = info_dir.join(format!("{}.{}", name, ext_lower));
            if exact_file.is_file() {
                file_path = Some(exact_file);
            }
        }
    }

    if thumb_path.is_some() && file_path.is_some() {
        return (thumb_path, file_path);
    }

    let mut fallback_file = None;
    if let Ok(entries) = fs::read_dir(info_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let Some(fname) = p.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if fname.eq_ignore_ascii_case("metadata.json") {
                continue;
            }
            if fname.ends_with("_thumbnail.png") {
                if thumb_path.is_none() {
                    thumb_path = Some(p);
                }
                continue;
            }
            if file_path.is_none() {
                if !ext_lower.is_empty() {
                    if let Some(fext) = p.extension().and_then(|s| s.to_str()) {
                        if fext.eq_ignore_ascii_case(ext_lower) {
                            file_path = Some(p);
                            continue;
                        }
                    }
                }
                if fallback_file.is_none() {
                    fallback_file = Some(p);
                }
            }
        }
    }

    (thumb_path, file_path.or(fallback_file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn library_index_filters_deleted_and_queries() {
        let tmp = std::env::temp_dir().join(format!("eaglesync-idx-test-{}", uuid::Uuid::new_v4()));
        let info1 = tmp.join("images").join("item1.info");
        let info2 = tmp.join("images").join("item2.info");
        let info3 = tmp.join("images").join("item3.info");
        fs::create_dir_all(&info1).unwrap();
        fs::create_dir_all(&info2).unwrap();
        fs::create_dir_all(&info3).unwrap();

        fs::write(
            info1.join("metadata.json"),
            r#"{"id":"item1","name":"测试灵感","ext":"png","size":100,"width":10,"height":10,"star":5,"tags":["UI","中文标签"],"folders":["f-1"],"isDeleted":false,"mtime":2000}"#,
        )
        .unwrap();
        fs::write(info1.join("测试灵感_thumbnail.png"), b"PNG").unwrap();
        fs::write(info1.join("测试灵感.png"), b"PNGDATA").unwrap();

        fs::write(
            info2.join("metadata.json"),
            r#"{"id":"item2","name":"unfiled_shot","ext":"jpg","size":200,"width":20,"height":20,"star":0,"tags":[],"folders":[],"isDeleted":false,"mtime":3000}"#,
        )
        .unwrap();
        fs::write(info2.join("unfiled_shot.jpg"), b"JPGDATA").unwrap();

        fs::write(
            info3.join("metadata.json"),
            r#"{"id":"item3","name":"deleted_item","ext":"png","isDeleted":true,"mtime":4000}"#,
        )
        .unwrap();

        let idx = LibraryIndex::build_from_library(&tmp);
        assert_eq!(idx.len(), 2);

        let all = idx.query(&ItemQuery {
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(all.total, 2);
        assert_eq!(all.items[0].id, "item2");
        assert_eq!(all.items[1].id, "item1");
        assert!(all.items[0].has_thumbnail);
        assert!(all.items[1].has_thumbnail);

        let q_zh = idx.query(&ItemQuery {
            q: Some("中文".to_string()),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(q_zh.total, 1);
        assert_eq!(q_zh.items[0].id, "item1");

        let unfiled = idx.query(&ItemQuery {
            unfiled: true,
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(unfiled.total, 1);
        assert_eq!(unfiled.items[0].id, "item2");

        let _ = fs::remove_dir_all(&tmp);
    }
}
