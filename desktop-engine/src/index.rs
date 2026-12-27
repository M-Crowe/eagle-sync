use crate::visual_hash::{compute_sha256_file, CachedVisualHash};
use core_protocol::{
    dhash_hamming_distance, dhash_similarity_percent, parse_dhash_hex, DuplicateCandidate,
    DuplicateMatch, InternalUpdateItemRequest, ItemSummary, PagedItemsResponse, PaletteColor,
    DHASH_MAX_DISTANCE,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

const IMAGE_FALLBACK_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif",
];

const DEFAULT_COLOR_TOLERANCE: f64 = 100.0;

#[derive(Debug, Clone)]
pub struct IndexedItem {
    pub summary: ItemSummary,
    pub annotation_lower: String,
    pub url_lower: String,
    pub name_lower: String,
    pub ext_lower: String,
    pub tags_lower: Vec<String>,
    pub thumb_path: Option<PathBuf>,
    pub file_path: Option<PathBuf>,
    pub dhash: Option<u64>,
    pub sha256: Option<String>,
}

#[derive(Debug, Default)]
pub struct LibraryIndex {
    /// Sorted newest-first (`mtime` descending) for fast pagination.
    items: Vec<IndexedItem>,
    by_id: HashMap<String, usize>,
    /// O(1) duplicate lookup keyed by `(stem_lower, ext_lower, size)`.
    dedup_map: HashMap<(String, String, u64), usize>,
    /// Size buckets for instant O(1) lazy SHA-256 duplicate comparison.
    size_map: HashMap<u64, Vec<usize>>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawPaletteJson {
    color: Option<[u8; 3]>,
    ratio: Option<f64>,
    ratio_permille: Option<u16>,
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
    url: String,
    palettes: Vec<RawPaletteJson>,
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
    pub star: Option<u8>,
    pub min_star: Option<u8>,
    pub ext: Option<String>,
    pub sort: Option<String>,
    pub color: Option<String>,
    pub tolerance: Option<f64>,
    pub page: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SortMode {
    MtimeDesc,
    MtimeAsc,
    SizeDesc,
    StarDesc,
    ColorAsc,
}

impl SortMode {
    fn parse(raw: Option<&str>, has_color: bool) -> Self {
        match raw.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) if s.eq_ignore_ascii_case("mtime_asc") => Self::MtimeAsc,
            Some(s) if s.eq_ignore_ascii_case("size_desc") => Self::SizeDesc,
            Some(s) if s.eq_ignore_ascii_case("star_desc") => Self::StarDesc,
            Some(s) if s.eq_ignore_ascii_case("color_asc") => Self::ColorAsc,
            Some(s) if s.eq_ignore_ascii_case("mtime_desc") => Self::MtimeDesc,
            _ if has_color => Self::ColorAsc,
            _ => Self::MtimeDesc,
        }
    }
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
        let mut dedup_map = HashMap::with_capacity(items.len());
        let mut size_map: HashMap<u64, Vec<usize>> = HashMap::new();
        for (idx, item) in items.iter().enumerate() {
            by_id.insert(item.summary.id.clone(), idx);
            let stem_lower = derive_stem_lower(&item.summary.name, &item.ext_lower);
            if !stem_lower.is_empty() {
                dedup_map
                    .entry((stem_lower, item.ext_lower.clone(), item.summary.size))
                    .or_insert(idx);
            }
            if item.summary.size > 0 {
                size_map.entry(item.summary.size).or_default().push(idx);
            }
        }

        Self {
            items,
            by_id,
            dedup_map,
            size_map,
        }
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// Apply cached visual/content hashes when `size` and `mtime` still match.
    pub fn apply_cached_hashes(&mut self, cache: &HashMap<String, CachedVisualHash>) {
        for item in &mut self.items {
            if let Some(entry) = cache.get(&item.summary.id) {
                if entry.size == item.summary.size && entry.mtime == item.summary.mtime {
                    if let Some(ref hex) = entry.dhash {
                        item.dhash = parse_dhash_hex(hex);
                    }
                    if let Some(ref sha) = entry.sha256 {
                        if !sha.trim().is_empty() {
                            item.sha256 = Some(sha.trim().to_ascii_lowercase());
                        }
                    }
                }
            }
        }
    }

    /// Return `(item_id, size, mtime, source_path)` for image items missing a cached `dHash`.
    pub fn pending_dhash_jobs(&self) -> Vec<(String, u64, i64, PathBuf)> {
        let mut jobs = Vec::new();
        for item in &self.items {
            if item.dhash.is_some() {
                continue;
            }
            let source = item.thumb_path.clone().or_else(|| {
                if IMAGE_FALLBACK_EXTS.contains(&item.ext_lower.as_str()) {
                    item.file_path.clone()
                } else {
                    None
                }
            });
            if let Some(path) = source {
                jobs.push((item.summary.id.clone(), item.summary.size, item.summary.mtime, path));
            }
        }
        jobs
    }

    pub fn set_item_dhash(&mut self, item_id: &str, dhash: u64) {
        if let Some(&idx) = self.by_id.get(item_id) {
            self.items[idx].dhash = Some(dhash);
        }
    }

    pub fn set_item_sha256(&mut self, item_id: &str, sha256: String) {
        if let Some(&idx) = self.by_id.get(item_id) {
            self.items[idx].sha256 = Some(sha256.to_ascii_lowercase());
        }
    }

    /// Return `(item_id, size, mtime, path)` for items matching a candidate byte size that lack `sha256`.
    pub fn same_size_items_missing_sha(&self, sizes: &HashSet<u64>) -> Vec<(String, u64, i64, PathBuf)> {
        let mut jobs = Vec::new();
        let mut seen = HashSet::new();
        for size in sizes {
            if let Some(indices) = self.size_map.get(size) {
                for &idx in indices {
                    let item = &self.items[idx];
                    if item.sha256.is_none() && seen.insert(idx) {
                        if let Some(ref path) = item.file_path {
                            jobs.push((
                                item.summary.id.clone(),
                                item.summary.size,
                                item.summary.mtime,
                                path.clone(),
                            ));
                        }
                    }
                }
            }
        }
        jobs
    }

    pub fn export_hash_cache(&self) -> HashMap<String, CachedVisualHash> {
        let mut out = HashMap::new();
        for item in &self.items {
            if item.dhash.is_some() || item.sha256.is_some() {
                out.insert(
                    item.summary.id.clone(),
                    CachedVisualHash {
                        size: item.summary.size,
                        mtime: item.summary.mtime,
                        dhash: item.dhash.map(core_protocol::format_dhash_hex),
                        sha256: item.sha256.clone(),
                    },
                );
            }
        }
        out
    }

    /// Check duplicate candidates using multi-tier matching:
    /// 1. Exact `SHA-256` content hash (within same-size bucket)
    /// 2. Exact `(stem_lower, ext_lower, size)`
    /// 3. Perceptual 64-bit `dHash` (Hamming distance `<= DHASH_MAX_DISTANCE`)
    pub fn check_duplicates(&self, candidates: &[DuplicateCandidate]) -> Vec<DuplicateMatch> {
        let mut matches = Vec::new();
        for candidate in candidates {
            let matched = self
                .match_by_sha256(candidate)
                .or_else(|| self.match_by_filename_size(candidate))
                .or_else(|| self.match_by_dhash(candidate));
            if let Some(m) = matched {
                matches.push(m);
            }
        }
        matches
    }

    fn build_duplicate_match(
        client_id: &str,
        item: &IndexedItem,
        match_kind: &str,
        similarity: u8,
        distance: Option<u8>,
    ) -> DuplicateMatch {
        DuplicateMatch {
            client_id: client_id.to_string(),
            existing_item_id: item.summary.id.clone(),
            existing_name: item.summary.name.clone(),
            match_kind: match_kind.to_string(),
            similarity,
            distance,
            existing_ext: item.summary.ext.clone(),
            existing_size: item.summary.size,
            existing_width: item.summary.width,
            existing_height: item.summary.height,
        }
    }

    fn match_by_sha256(&self, candidate: &DuplicateCandidate) -> Option<DuplicateMatch> {
        let sha = candidate
            .sha256
            .as_deref()
            .map(str::trim)
            .filter(|s| s.len() == 64)
            .map(|s| s.to_ascii_lowercase())?;
        let indices = self.size_map.get(&candidate.size)?;
        for &idx in indices {
            let item = &self.items[idx];
            if item.sha256.as_deref() == Some(sha.as_str()) {
                return Some(Self::build_duplicate_match(
                    &candidate.client_id,
                    item,
                    "exact_hash",
                    100,
                    Some(0),
                ));
            }
        }
        None
    }

    fn match_by_filename_size(&self, candidate: &DuplicateCandidate) -> Option<DuplicateMatch> {
        let (stem_lower, ext_lower) = split_filename_stem_ext(&candidate.filename);
        if stem_lower.is_empty() {
            return None;
        }
        let &idx = self
            .dedup_map
            .get(&(stem_lower, ext_lower, candidate.size))?;
        Some(Self::build_duplicate_match(
            &candidate.client_id,
            &self.items[idx],
            "filename_size",
            100,
            None,
        ))
    }

    fn match_by_dhash(&self, candidate: &DuplicateCandidate) -> Option<DuplicateMatch> {
        let cand_hash = parse_dhash_hex(candidate.dhash.as_deref()?)?;
        let mut best: Option<(u32, usize)> = None;
        for (idx, item) in self.items.iter().enumerate() {
            let Some(item_hash) = item.dhash else {
                continue;
            };
            let dist = dhash_hamming_distance(cand_hash, item_hash);
            if dist <= DHASH_MAX_DISTANCE {
                match best {
                    None => best = Some((dist, idx)),
                    Some((best_dist, _)) if dist < best_dist => best = Some((dist, idx)),
                    _ => {}
                }
            }
        }
        let (dist, idx) = best?;
        let kind = if dist == 0 {
            "visual_exact"
        } else {
            "visual_similar"
        };
        let sim = dhash_similarity_percent(dist);
        Some(Self::build_duplicate_match(
            &candidate.client_id,
            &self.items[idx],
            kind,
            sim,
            Some(dist as u8),
        ))
    }

    /// Compute missing SHA-256 hashes lazily for items in `sizes` (for direct calls/tests).
    #[allow(dead_code)]
    pub fn hydrate_sha256_for_sizes(&mut self, sizes: &HashSet<u64>) {
        let jobs = self.same_size_items_missing_sha(sizes);
        for (id, _, _, path) in jobs {
            if let Some(sha) = compute_sha256_file(&path) {
                self.set_item_sha256(&id, sha);
            }
        }
    }

    /// Synchronize in-memory metadata for items modified via `/internal/item/update` without full rescan.
    pub fn apply_item_update(
        &mut self,
        item_ids: &[String],
        req: &InternalUpdateItemRequest,
    ) -> Vec<String> {
        let folders_normalized = req.folders.as_ref().map(|f| clean_unique_strings(f));
        let tags_replaced = req.tags.as_ref().map(|t| clean_unique_strings(t));
        let tags_add = req
            .tags_add
            .as_ref()
            .map(|t| clean_unique_strings(t))
            .unwrap_or_default();
        let tags_remove: HashSet<String> = req
            .tags_remove
            .as_ref()
            .map(|t| clean_unique_strings(t).into_iter().collect())
            .unwrap_or_default();
        let has_tags_change =
            tags_replaced.is_some() || !tags_add.is_empty() || !tags_remove.is_empty();

        let mut updated = Vec::new();
        for id in item_ids {
            let Some(&idx) = self.by_id.get(id) else {
                continue;
            };
            let item = &mut self.items[idx];

            if let Some(ref folders) = folders_normalized {
                item.summary.folders = folders.clone();
            }

            if has_tags_change {
                let mut next_tags = match tags_replaced {
                    Some(ref replaced) => replaced.clone(),
                    None => clean_unique_strings(&item.summary.tags),
                };
                if !tags_add.is_empty() {
                    let mut existing: HashSet<String> = next_tags.iter().cloned().collect();
                    for tag in &tags_add {
                        if existing.insert(tag.clone()) {
                            next_tags.push(tag.clone());
                        }
                    }
                }
                if !tags_remove.is_empty() {
                    next_tags.retain(|t| !tags_remove.contains(t));
                }
                item.tags_lower = next_tags.iter().map(|t| t.to_lowercase()).collect();
                item.summary.tags = next_tags;
            }

            if let Some(star) = req.star {
                item.summary.star = star.min(5);
            }

            if let Some(ref annotation) = req.annotation {
                item.summary.annotation = annotation.clone();
                item.annotation_lower = annotation.to_lowercase();
            }

            if let Some(ref website) = req.website {
                item.summary.url = website.clone();
                item.url_lower = website.to_lowercase();
            }

            updated.push(id.clone());
        }
        updated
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
        let ext_filters: Vec<String> = params
            .ext
            .as_deref()
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().trim_start_matches('.').to_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        let color_raw = params
            .color
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let target_color = match color_raw {
            Some(hex) => match parse_hex_color(hex) {
                Some(rgb) => Some(rgb),
                None => {
                    // Non-empty invalid color yields an empty page cleanly.
                    let page = params.page.max(1);
                    let limit = params.limit.clamp(1, 200);
                    return PagedItemsResponse {
                        total: 0,
                        page,
                        limit,
                        has_more: false,
                        items: Vec::new(),
                    };
                }
            },
            None => None,
        };
        let tolerance = params
            .tolerance
            .filter(|t| t.is_finite() && *t >= 0.0)
            .unwrap_or(DEFAULT_COLOR_TOLERANCE)
            .clamp(0.0, 765.0);

        let sort_mode = SortMode::parse(params.sort.as_deref(), target_color.is_some());
        let page = params.page.max(1);
        let limit = params.limit.clamp(1, 200);
        let offset = (page - 1) * limit;

        // Fast path: default mtime_desc without color scoring preserves pre-sorted order with zero sorting overhead.
        if sort_mode == SortMode::MtimeDesc && target_color.is_none() {
            let mut matched = Vec::new();
            let mut total = 0usize;
            for item in &self.items {
                if !matches_basic_filters(
                    item,
                    params,
                    q_lower.as_deref(),
                    folder_filter,
                    tag_filter,
                    &ext_filters,
                ) {
                    continue;
                }
                if total >= offset && matched.len() < limit {
                    matched.push(item.summary.clone());
                }
                total += 1;
            }
            let has_more = offset + matched.len() < total;
            return PagedItemsResponse {
                total,
                page,
                limit,
                has_more,
                items: matched,
            };
        }

        // General path: collect matching candidates (with optional color distance), sort, and paginate.
        let mut candidates: Vec<(usize, f64, u16)> = Vec::new();
        for (idx, item) in self.items.iter().enumerate() {
            if !matches_basic_filters(
                item,
                params,
                q_lower.as_deref(),
                folder_filter,
                tag_filter,
                &ext_filters,
            ) {
                continue;
            }

            if let Some(target) = target_color {
                let Some((dist, ratio_permille)) =
                    best_palette_match(&item.summary.palettes, target)
                else {
                    continue;
                };
                if dist > tolerance {
                    continue;
                }
                candidates.push((idx, dist, ratio_permille));
            } else {
                candidates.push((idx, 0.0, 0));
            }
        }

        match sort_mode {
            SortMode::MtimeDesc => {
                // `self.items` is already sorted by mtime desc, id asc.
            }
            SortMode::MtimeAsc => {
                candidates.sort_by(|&(ia, _, _), &(ib, _, _)| {
                    let a = &self.items[ia].summary;
                    let b = &self.items[ib].summary;
                    a.mtime.cmp(&b.mtime).then_with(|| a.id.cmp(&b.id))
                });
            }
            SortMode::SizeDesc => {
                candidates.sort_by(|&(ia, _, _), &(ib, _, _)| {
                    let a = &self.items[ia].summary;
                    let b = &self.items[ib].summary;
                    b.size
                        .cmp(&a.size)
                        .then_with(|| b.mtime.cmp(&a.mtime))
                        .then_with(|| a.id.cmp(&b.id))
                });
            }
            SortMode::StarDesc => {
                candidates.sort_by(|&(ia, _, _), &(ib, _, _)| {
                    let a = &self.items[ia].summary;
                    let b = &self.items[ib].summary;
                    b.star
                        .cmp(&a.star)
                        .then_with(|| b.mtime.cmp(&a.mtime))
                        .then_with(|| a.id.cmp(&b.id))
                });
            }
            SortMode::ColorAsc => {
                candidates.sort_by(|&(ia, da, ra), &(ib, db, rb)| {
                    let a = &self.items[ia].summary;
                    let b = &self.items[ib].summary;
                    da.total_cmp(&db)
                        .then_with(|| rb.cmp(&ra))
                        .then_with(|| b.mtime.cmp(&a.mtime))
                        .then_with(|| a.id.cmp(&b.id))
                });
            }
        }

        let total = candidates.len();
        let items: Vec<ItemSummary> = candidates
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|(idx, _, _)| self.items[idx].summary.clone())
            .collect();
        let has_more = offset + items.len() < total;

        PagedItemsResponse {
            total,
            page,
            limit,
            has_more,
            items,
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

fn matches_basic_filters(
    item: &IndexedItem,
    params: &ItemQuery,
    q_lower: Option<&str>,
    folder_filter: Option<&str>,
    tag_filter: Option<&str>,
    ext_filters: &[String],
) -> bool {
    if params.unfiled && !item.summary.folders.is_empty() {
        return false;
    }
    if let Some(star) = params.star {
        if item.summary.star != star {
            return false;
        }
    }
    if let Some(min_star) = params.min_star {
        if item.summary.star < min_star {
            return false;
        }
    }
    if !ext_filters.is_empty() && !ext_filters.iter().any(|e| *e == item.ext_lower) {
        return false;
    }
    if let Some(folder) = folder_filter {
        if !item.summary.folders.iter().any(|f| f == folder) {
            return false;
        }
    }
    if let Some(tag) = tag_filter {
        if !item
            .summary
            .tags
            .iter()
            .any(|t| t == tag || t.eq_ignore_ascii_case(tag))
        {
            return false;
        }
    }
    if let Some(q) = q_lower {
        let hit = item.name_lower.contains(q)
            || item.ext_lower.contains(q)
            || item.annotation_lower.contains(q)
            || item.url_lower.contains(q)
            || item.tags_lower.iter().any(|t| t.contains(q));
        if !hit {
            return false;
        }
    }
    true
}

pub fn parse_hex_color(input: &str) -> Option<[u8; 3]> {
    let hex = input.trim().trim_start_matches('#');
    if hex.len() == 6 && hex.is_ascii() {
        let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
        let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
        let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
        return Some([r, g, b]);
    }
    if hex.len() == 3 && hex.is_ascii() {
        let r = u8::from_str_radix(&hex[0..1], 16).ok()? * 17;
        let g = u8::from_str_radix(&hex[1..2], 16).ok()? * 17;
        let b = u8::from_str_radix(&hex[2..3], 16).ok()? * 17;
        return Some([r, g, b]);
    }
    None
}

/// Redmean perceptual RGB color distance in `[0.0, 765.0]`.
pub fn perceptual_color_distance(a: [u8; 3], b: [u8; 3]) -> f64 {
    let r_mean = (a[0] as f64 + b[0] as f64) * 0.5;
    let dr = a[0] as f64 - b[0] as f64;
    let dg = a[1] as f64 - b[1] as f64;
    let db = a[2] as f64 - b[2] as f64;
    let wr = 2.0 + r_mean / 256.0;
    let wg = 4.0;
    let wb = 2.0 + (255.0 - r_mean) / 256.0;
    (wr * dr * dr + wg * dg * dg + wb * db * db).sqrt()
}

fn best_palette_match(palettes: &[PaletteColor], target: [u8; 3]) -> Option<(f64, u16)> {
    let mut best: Option<(f64, u16)> = None;
    for p in palettes {
        let dist = perceptual_color_distance(target, p.color);
        match best {
            None => best = Some((dist, p.ratio_permille)),
            Some((best_dist, best_ratio)) => {
                if dist < best_dist || (dist == best_dist && p.ratio_permille > best_ratio) {
                    best = Some((dist, p.ratio_permille));
                }
            }
        }
    }
    best
}

fn convert_palettes(raw_palettes: Vec<RawPaletteJson>) -> Vec<PaletteColor> {
    let max_ratio = raw_palettes
        .iter()
        .filter_map(|p| p.ratio)
        .filter(|r| r.is_finite() && *r >= 0.0)
        .fold(0.0_f64, f64::max);

    raw_palettes
        .into_iter()
        .filter_map(|raw| {
            let color = raw.color?;
            let ratio_permille = if let Some(pm) = raw.ratio_permille {
                pm.min(1000)
            } else if let Some(r) = raw.ratio.filter(|v| v.is_finite() && *v >= 0.0) {
                let scaled = if max_ratio <= 1.0 {
                    r * 1000.0
                } else if max_ratio <= 100.0 {
                    r * 10.0
                } else {
                    r
                };
                scaled.round().clamp(0.0, 1000.0) as u16
            } else {
                0
            };
            Some(PaletteColor {
                color,
                ratio_permille,
            })
        })
        .collect()
}

fn clean_unique_strings(items: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        let owned = trimmed.to_string();
        if seen.insert(owned.clone()) {
            out.push(owned);
        }
    }
    out
}

fn derive_stem_lower(name: &str, ext_lower: &str) -> String {
    let lower = name.trim().to_lowercase();
    if !ext_lower.is_empty() {
        let suffix = format!(".{}", ext_lower);
        if lower.ends_with(&suffix) && lower.len() > suffix.len() {
            return lower[..lower.len() - suffix.len()].to_string();
        }
    }
    lower
}

fn split_filename_stem_ext(filename: &str) -> (String, String) {
    let trimmed = filename.trim();
    if trimmed.is_empty() {
        return (String::new(), String::new());
    }
    let path = Path::new(trimmed);
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.trim_start_matches('.').to_lowercase())
        .unwrap_or_default();
    let stem = if ext.is_empty() {
        trimmed.to_lowercase()
    } else {
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(trimmed)
            .to_lowercase()
    };
    (stem, ext)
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
    let url_lower = raw.url.to_lowercase();
    let tags_lower = raw.tags.iter().map(|t| t.to_lowercase()).collect();
    let palettes = convert_palettes(raw.palettes);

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
        annotation: raw.annotation,
        url: raw.url,
        palettes,
    };

    Some(IndexedItem {
        summary,
        annotation_lower,
        url_lower,
        name_lower,
        ext_lower,
        tags_lower,
        thumb_path,
        file_path,
        dhash: None,
        sha256: None,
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

    fn create_test_library() -> (PathBuf, LibraryIndex) {
        let tmp =
            std::env::temp_dir().join(format!("eaglesync-idx-test-{}", uuid::Uuid::new_v4()));
        let info1 = tmp.join("images").join("item1.info");
        let info2 = tmp.join("images").join("item2.info");
        let info3 = tmp.join("images").join("item3.info");
        let info4 = tmp.join("images").join("item4.info");
        fs::create_dir_all(&info1).unwrap();
        fs::create_dir_all(&info2).unwrap();
        fs::create_dir_all(&info3).unwrap();
        fs::create_dir_all(&info4).unwrap();

        fs::write(
            info1.join("metadata.json"),
            r#"{"id":"item1","name":"测试灵感","ext":"png","size":100,"width":10,"height":10,"star":5,"tags":["UI","中文标签"],"folders":["f-1"],"annotation":"设计参考","url":"https://example.com/1","palettes":[{"color":[240,40,40],"ratio":0.65},{"color":[20,20,20],"ratio":0.35}],"isDeleted":false,"mtime":2000}"#,
        )
        .unwrap();
        fs::write(info1.join("测试灵感_thumbnail.png"), b"PNG").unwrap();
        fs::write(info1.join("测试灵感.png"), b"PNGDATA").unwrap();

        fs::write(
            info2.join("metadata.json"),
            r#"{"id":"item2","name":"unfiled_shot","ext":"jpg","size":500,"width":20,"height":20,"star":0,"tags":[],"folders":[],"annotation":"","url":"","palettes":[{"color":[30,130,245],"ratio":48.27},{"color":[250,250,250],"ratio":51.73}],"isDeleted":false,"mtime":3000}"#,
        )
        .unwrap();
        fs::write(info2.join("unfiled_shot.jpg"), b"JPGDATA").unwrap();

        fs::write(
            info3.join("metadata.json"),
            r#"{"id":"item3","name":"deleted_item","ext":"png","isDeleted":true,"mtime":4000}"#,
        )
        .unwrap();

        fs::write(
            info4.join("metadata.json"),
            r#"{"id":"item4","name":"warm_poster","ext":"webp","size":250,"width":30,"height":40,"star":3,"tags":["Poster"],"folders":["f-2"],"annotation":"暖色调海报","url":"https://example.com/4","palettes":[{"color":[220,60,55],"ratio":80}],"isDeleted":false,"mtime":1000}"#,
        )
        .unwrap();
        fs::write(info4.join("warm_poster.webp"), b"WEBPDATA").unwrap();

        let idx = LibraryIndex::build_from_library(&tmp);
        (tmp, idx)
    }

    #[test]
    fn library_index_filters_deleted_and_queries() {
        let (tmp, idx) = create_test_library();
        assert_eq!(idx.len(), 3);

        let all = idx.query(&ItemQuery {
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(all.total, 3);
        assert_eq!(all.items[0].id, "item2");
        assert_eq!(all.items[1].id, "item1");
        assert_eq!(all.items[2].id, "item4");
        assert!(all.items[0].has_thumbnail);
        assert!(all.items[1].has_thumbnail);
        assert_eq!(all.items[1].url, "https://example.com/1");
        assert_eq!(all.items[1].annotation, "设计参考");
        assert_eq!(all.items[1].palettes[0].ratio_permille, 650);
        assert_eq!(all.items[0].palettes[0].ratio_permille, 483);
        assert_eq!(all.items[2].palettes[0].ratio_permille, 800);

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

    #[test]
    fn star_min_star_ext_sort_and_color_filters() {
        let (tmp, idx) = create_test_library();

        // Exact star=0
        let zero_star = idx.query(&ItemQuery {
            star: Some(0),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(zero_star.total, 1);
        assert_eq!(zero_star.items[0].id, "item2");

        // min_star=3
        let min_star = idx.query(&ItemQuery {
            min_star: Some(3),
            sort: Some("star_desc".to_string()),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(min_star.total, 2);
        assert_eq!(min_star.items[0].id, "item1");
        assert_eq!(min_star.items[1].id, "item4");

        // Comma-separated ext filter + size_desc sort
        let ext_res = idx.query(&ItemQuery {
            ext: Some("png, .webp".to_string()),
            sort: Some("size_desc".to_string()),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(ext_res.total, 2);
        assert_eq!(ext_res.items[0].id, "item4");
        assert_eq!(ext_res.items[1].id, "item1");

        // mtime_asc sort
        let asc_res = idx.query(&ItemQuery {
            sort: Some("mtime_asc".to_string()),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(
            asc_res.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
            vec!["item4", "item1", "item2"]
        );

        // Color filter: #EF2828 is closer to item1 [240,40,40] than item4 [220,60,55]
        let red_res = idx.query(&ItemQuery {
            color: Some("#EF2828".to_string()),
            tolerance: Some(120.0),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(red_res.total, 2);
        assert_eq!(red_res.items[0].id, "item1");
        assert_eq!(red_res.items[1].id, "item4");

        // Tight tolerance only hits item1
        let tight_red = idx.query(&ItemQuery {
            color: Some("F02828".to_string()),
            tolerance: Some(10.0),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(tight_red.total, 1);
        assert_eq!(tight_red.items[0].id, "item1");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn dedup_matching_and_apply_item_update() {
        let (tmp, mut idx) = create_test_library();

        let matches = idx.check_duplicates(&[
            DuplicateCandidate {
                client_id: "c1".to_string(),
                filename: "UNFILED_SHOT.JPG".to_string(),
                size: 500,
                ..Default::default()
            },
            DuplicateCandidate {
                client_id: "c2".to_string(),
                filename: "unfiled_shot.jpg".to_string(),
                size: 999,
                ..Default::default()
            },
            DuplicateCandidate {
                client_id: "c3".to_string(),
                filename: "测试灵感.png".to_string(),
                size: 100,
                ..Default::default()
            },
        ]);
        assert_eq!(matches.len(), 2);
        assert_eq!(matches[0].client_id, "c1");
        assert_eq!(matches[0].existing_item_id, "item2");
        assert_eq!(matches[0].match_kind, "filename_size");
        assert_eq!(matches[0].similarity, 100);
        assert_eq!(matches[1].client_id, "c3");
        assert_eq!(matches[1].existing_item_id, "item1");

        // Test SHA-256 match with different filename & perceptual dHash match with different size
        let fake_sha = "a".repeat(64);
        idx.set_item_sha256("item1", fake_sha.clone());
        idx.set_item_dhash("item2", 0x0123_4567_89ab_cdef);

        let advanced = idx.check_duplicates(&[
            DuplicateCandidate {
                client_id: "sha1".to_string(),
                filename: "totally_renamed.png".to_string(),
                size: 100,
                sha256: Some(fake_sha),
                dhash: None,
            },
            DuplicateCandidate {
                client_id: "vis_exact".to_string(),
                filename: "recompressed_photo.webp".to_string(),
                size: 321,
                sha256: None,
                dhash: Some("0123456789abcdef".to_string()),
            },
            DuplicateCandidate {
                client_id: "vis_sim".to_string(),
                filename: "resized_photo.jpg".to_string(),
                size: 222,
                sha256: None,
                // flip 2 bits -> distance 2 -> similarity (62*100)/64 = 96%
                dhash: Some(format!("{:016x}", 0x0123_4567_89ab_cdefu64 ^ 0b1010)),
            },
            DuplicateCandidate {
                client_id: "diff".to_string(),
                filename: "other.jpg".to_string(),
                size: 222,
                sha256: None,
                dhash: Some("fedcba9876543210".to_string()),
            },
        ]);
        assert_eq!(advanced.len(), 3);
        assert_eq!(advanced[0].client_id, "sha1");
        assert_eq!(advanced[0].match_kind, "exact_hash");
        assert_eq!(advanced[0].existing_item_id, "item1");
        assert_eq!(advanced[1].client_id, "vis_exact");
        assert_eq!(advanced[1].match_kind, "visual_exact");
        assert_eq!(advanced[1].similarity, 100);
        assert_eq!(advanced[2].client_id, "vis_sim");
        assert_eq!(advanced[2].match_kind, "visual_similar");
        assert_eq!(advanced[2].distance, Some(2));
        assert_eq!(advanced[2].similarity, 96);

        let updated = idx.apply_item_update(
            &["item2".to_string(), "missing".to_string()],
            &InternalUpdateItemRequest {
                folders: Some(vec!["f-1".to_string()]),
                tags_add: Some(vec!["Mobile".to_string(), "Synced".to_string()]),
                star: Some(4),
                annotation: Some("Updated note".to_string()),
                website: Some("https://eagle.cool/updated".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(updated, vec!["item2".to_string()]);

        let res = idx.query(&ItemQuery {
            q: Some("eagle.cool/updated".to_string()),
            star: Some(4),
            tag: Some("mobile".to_string()),
            folder: Some("f-1".to_string()),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(res.total, 1);
        assert_eq!(res.items[0].id, "item2");
        assert_eq!(res.items[0].annotation, "Updated note");
        assert_eq!(res.items[0].url, "https://eagle.cool/updated");
        assert_eq!(res.items[0].tags, vec!["Mobile", "Synced"]);

        // Now remove one tag
        idx.apply_item_update(
            &["item2".to_string()],
            &InternalUpdateItemRequest {
                tags_remove: Some(vec!["Mobile".to_string()]),
                ..Default::default()
            },
        );
        let after_remove = idx.query(&ItemQuery {
            star: Some(4),
            page: 1,
            limit: 10,
            ..Default::default()
        });
        assert_eq!(after_remove.items[0].tags, vec!["Synced"]);

        let _ = fs::remove_dir_all(&tmp);
    }
}
