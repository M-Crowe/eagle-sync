use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

const STORE_FILE_NAME: &str = "paired-devices.json";

/// Persisted metadata for a paired desktop Eagle Sync host.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PairedDevice {
    pub device_id: String,
    pub device_name: String,
    pub last_ip: String,
    pub port: u16,
    pub token: String,
    pub library_name: String,
    pub last_seen_ms: i64,
}

/// Thread-safe JSON store for paired devices located in `app_data_dir`.
pub struct PairedStore {
    file_path: PathBuf,
    devices: RwLock<Vec<PairedDevice>>,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl PairedStore {
    /// Load `paired-devices.json` from `app_data_dir`, creating the directory if missing.
    pub fn load(app_data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(app_data_dir)
            .map_err(|e| format!("failed to create app_data_dir {}: {}", app_data_dir.display(), e))?;
        let file_path = app_data_dir.join(STORE_FILE_NAME);
        let devices = if file_path.exists() {
            let raw = fs::read_to_string(&file_path)
                .map_err(|e| format!("failed to read {}: {}", file_path.display(), e))?;
            if raw.trim().is_empty() {
                Vec::new()
            } else {
                serde_json::from_str::<Vec<PairedDevice>>(&raw)
                    .map_err(|e| format!("invalid {}: {}", file_path.display(), e))?
            }
        } else {
            Vec::new()
        };

        Ok(Self {
            file_path,
            devices: RwLock::new(sort_devices(devices)),
        })
    }

    pub fn list(&self) -> Vec<PairedDevice> {
        self.devices
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub fn get(&self, device_id: &str) -> Option<PairedDevice> {
        self.devices
            .read()
            .ok()
            .and_then(|guard| guard.iter().find(|d| d.device_id == device_id).cloned())
    }

    pub fn upsert(&self, device: PairedDevice) -> Result<Vec<PairedDevice>, String> {
        let snapshot = {
            let mut guard = self
                .devices
                .write()
                .map_err(|_| "paired store lock poisoned".to_string())?;
            if let Some(existing) = guard.iter_mut().find(|d| d.device_id == device.device_id) {
                *existing = device;
            } else {
                guard.push(device);
            }
            *guard = sort_devices(std::mem::take(&mut *guard));
            guard.clone()
        };
        self.persist(&snapshot)?;
        Ok(snapshot)
    }

    /// Update network endpoint & library name when a paired device re-appears over mDNS or WS.
    /// Returns `Ok(Some(updated))` if the device exists in the store, or `Ok(None)` if unpaired.
    pub fn update_network_info(
        &self,
        device_id: &str,
        ip: &str,
        port: u16,
        library_name: Option<&str>,
    ) -> Result<Option<PairedDevice>, String> {
        let (updated, snapshot) = {
            let mut guard = self
                .devices
                .write()
                .map_err(|_| "paired store lock poisoned".to_string())?;
            let Some(existing) = guard.iter_mut().find(|d| d.device_id == device_id) else {
                return Ok(None);
            };
            existing.last_ip = ip.to_string();
            existing.port = port;
            if let Some(lib) = library_name {
                let trimmed = lib.trim();
                if !trimmed.is_empty() {
                    existing.library_name = trimmed.to_string();
                }
            }
            existing.last_seen_ms = now_ms();
            let updated = existing.clone();
            *guard = sort_devices(std::mem::take(&mut *guard));
            (updated, guard.clone())
        };
        self.persist(&snapshot)?;
        Ok(Some(updated))
    }

    pub fn remove(&self, device_id: &str) -> Result<Vec<PairedDevice>, String> {
        let snapshot = {
            let mut guard = self
                .devices
                .write()
                .map_err(|_| "paired store lock poisoned".to_string())?;
            guard.retain(|d| d.device_id != device_id);
            guard.clone()
        };
        self.persist(&snapshot)?;
        Ok(snapshot)
    }

    fn persist(&self, devices: &[PairedDevice]) -> Result<(), String> {
        let json = serde_json::to_string_pretty(devices)
            .map_err(|e| format!("failed to serialize paired devices: {}", e))?;
        let tmp_path = self.file_path.with_extension("json.tmp");
        fs::write(&tmp_path, json.as_bytes())
            .map_err(|e| format!("failed to write {}: {}", tmp_path.display(), e))?;
        if let Err(rename_err) = fs::rename(&tmp_path, &self.file_path) {
            // Fallback on platforms where rename over existing file fails.
            fs::write(&self.file_path, json.as_bytes()).map_err(|write_err| {
                let _ = fs::remove_file(&tmp_path);
                format!(
                    "failed to persist {} (rename: {}, write: {})",
                    self.file_path.display(),
                    rename_err,
                    write_err
                )
            })?;
            let _ = fs::remove_file(&tmp_path);
        }
        Ok(())
    }
}

fn sort_devices(mut devices: Vec<PairedDevice>) -> Vec<PairedDevice> {
    devices.sort_by(|a, b| b.last_seen_ms.cmp(&a.last_seen_ms));
    devices
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("eaglesync-store-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn store_roundtrip_upsert_update_remove() {
        let dir = temp_dir();
        let store = PairedStore::load(&dir).unwrap();
        assert!(store.list().is_empty());

        let dev1 = PairedDevice {
            device_id: "dev-1".to_string(),
            device_name: "Studio PC".to_string(),
            last_ip: "192.168.1.10".to_string(),
            port: 39100,
            token: "ABC123".to_string(),
            library_name: "设计库".to_string(),
            last_seen_ms: 1000,
        };
        store.upsert(dev1.clone()).unwrap();

        let reloaded = PairedStore::load(&dir).unwrap();
        assert_eq!(reloaded.list().len(), 1);
        assert_eq!(reloaded.get("dev-1").unwrap(), dev1);

        let updated = reloaded
            .update_network_info("dev-1", "192.168.1.42", 39101, Some("新图库"))
            .unwrap()
            .unwrap();
        assert_eq!(updated.last_ip, "192.168.1.42");
        assert_eq!(updated.port, 39101);
        assert_eq!(updated.library_name, "新图库");
        assert!(updated.last_seen_ms >= 1000);

        assert!(reloaded
            .update_network_info("unknown-id", "192.168.1.99", 39100, None)
            .unwrap()
            .is_none());

        let after_remove = reloaded.remove("dev-1").unwrap();
        assert!(after_remove.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
