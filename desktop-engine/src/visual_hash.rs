use core_protocol::compute_dhash_from_luma_9x8;
use image::imageops::FilterType;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

const HASH_CACHE_FILE: &str = "visual-hash-cache.json";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CachedVisualHash {
    pub size: u64,
    pub mtime: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dhash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct HashCacheFile {
    libraries: HashMap<String, HashMap<String, CachedVisualHash>>,
}

fn cache_path(config_dir: &Path) -> PathBuf {
    config_dir.join(HASH_CACHE_FILE)
}

pub fn load_hash_cache(config_dir: &Path, library_key: &str) -> HashMap<String, CachedVisualHash> {
    let path = cache_path(config_dir);
    let Ok(bytes) = fs::read(&path) else {
        return HashMap::new();
    };
    let Ok(mut parsed) = serde_json::from_slice::<HashCacheFile>(&bytes) else {
        return HashMap::new();
    };
    parsed.libraries.remove(library_key).unwrap_or_default()
}

pub fn save_hash_cache(
    config_dir: &Path,
    library_key: &str,
    entries: &HashMap<String, CachedVisualHash>,
) {
    let path = cache_path(config_dir);
    let mut parsed = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<HashCacheFile>(&bytes).ok())
        .unwrap_or_default();

    parsed
        .libraries
        .insert(library_key.to_string(), entries.clone());

    let Ok(json) = serde_json::to_vec(&parsed) else {
        return;
    };

    let tmp_path = config_dir.join(format!("{}.tmp", HASH_CACHE_FILE));
    if fs::write(&tmp_path, json).is_ok() {
        let _ = fs::rename(&tmp_path, &path);
    }
}

/// Compute a 64-bit perceptual difference hash (dHash) from an image file path.
pub fn compute_dhash_from_path(path: &Path) -> Option<u64> {
    let img = image::open(path).ok()?;
    let gray = img.resize_exact(9, 8, FilterType::Triangle).into_luma8();
    compute_dhash_from_luma_9x8(gray.as_raw())
}

/// Stream a file through SHA-256 and return a lowercase hexadecimal digest.
pub fn compute_sha256_file(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{:02x}", byte);
    }
    Some(out)
}
