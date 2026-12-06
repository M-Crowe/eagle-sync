use rand::Rng;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const TOKEN_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineConfig {
    pub device_id: String,
    pub auth_token: String,
}

/// Generate a 6-character alphanumeric pairing token.
pub fn generate_auth_token() -> String {
    let mut rng = rand::thread_rng();
    (0..6)
        .map(|_| {
            let idx = rng.gen_range(0..TOKEN_ALPHABET.len());
            TOKEN_ALPHABET[idx] as char
        })
        .collect()
}

/// Load `<config_dir>/engine-config.json` or initialize and persist a fresh config.
pub fn load_or_create_config(config_dir: &Path) -> std::io::Result<EngineConfig> {
    fs::create_dir_all(config_dir)?;
    let path = config_path(config_dir);

    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(mut parsed) = serde_json::from_str::<EngineConfig>(&raw) {
            let mut dirty = false;
            if parsed.device_id.trim().is_empty() {
                parsed.device_id = Uuid::new_v4().to_string();
                dirty = true;
            }
            if parsed.auth_token.trim().len() != 6 {
                parsed.auth_token = generate_auth_token();
                dirty = true;
            }
            if dirty {
                save_config(config_dir, &parsed)?;
            }
            return Ok(parsed);
        }
    }

    let fresh = EngineConfig {
        device_id: Uuid::new_v4().to_string(),
        auth_token: generate_auth_token(),
    };
    save_config(config_dir, &fresh)?;
    Ok(fresh)
}

/// Persist `<config_dir>/engine-config.json` atomically via temp file + rename fallback.
pub fn save_config(config_dir: &Path, config: &EngineConfig) -> std::io::Result<()> {
    fs::create_dir_all(config_dir)?;
    let path = config_path(config_dir);
    let tmp_path = config_dir.join("engine-config.json.tmp");
    let json = serde_json::to_string_pretty(config)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    fs::write(&tmp_path, json)?;
    if fs::rename(&tmp_path, &path).is_err() {
        fs::write(&path, serde_json::to_string_pretty(config).unwrap_or_default())?;
        let _ = fs::remove_file(&tmp_path);
    }
    Ok(())
}

fn config_path(config_dir: &Path) -> PathBuf {
    config_dir.join("engine-config.json")
}
