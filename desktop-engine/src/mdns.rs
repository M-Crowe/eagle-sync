use core_protocol::MDNS_SERVICE_TYPE;
use mdns_sd::{ServiceDaemon, ServiceInfo};
use std::time::Duration;

pub struct MdnsAdvertiser {
    daemon: Option<ServiceDaemon>,
    current_fullname: Option<String>,
    device_id: String,
    device_name: String,
    port: u16,
    preferred_ip: Option<String>,
}

impl MdnsAdvertiser {
    pub fn new(device_id: String, device_name: String, port: u16) -> Self {
        let daemon = match ServiceDaemon::new() {
            Ok(d) => Some(d),
            Err(err) => {
                eprintln!("[desktop-engine] mDNS ServiceDaemon::new failed: {}", err);
                None
            }
        };
        Self {
            daemon,
            current_fullname: None,
            device_id,
            device_name,
            port,
            preferred_ip: None,
        }
    }

    pub fn set_preferred_ip(&mut self, ip: Option<String>, library_name: &str) {
        self.preferred_ip = ip
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s.parse::<std::net::IpAddr>().is_ok());
        self.register(library_name);
    }

    pub fn register(&mut self, library_name: &str) {
        let Some(ref daemon) = self.daemon else {
            return;
        };

        if let Some(prev) = self.current_fullname.take() {
            if let Ok(rx) = daemon.unregister(&prev) {
                let _ = rx.recv_timeout(Duration::from_millis(150));
            }
        }

        let short_id: String = self
            .device_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(8)
            .collect();
        let instance_name = if short_id.is_empty() {
            "EagleSync".to_string()
        } else {
            format!("EagleSync-{}", short_id)
        };

        let host_label = sanitize_host_label(&self.device_name, &short_id);
        let host_name = format!("{}.local.", host_label);

        let properties = [
            ("deviceId", self.device_id.as_str()),
            ("deviceName", self.device_name.as_str()),
            ("libraryName", library_name),
        ];

        let ip_str = self.preferred_ip.as_deref().unwrap_or("");
        let info_res = ServiceInfo::new(
            MDNS_SERVICE_TYPE,
            &instance_name,
            &host_name,
            ip_str,
            self.port,
            &properties[..],
        );

        match info_res {
            Ok(mut info) => {
                if self.preferred_ip.is_none() {
                    info = info.enable_addr_auto();
                }
                let fullname = info.get_fullname().to_string();
                if let Err(err) = daemon.register(info) {
                    eprintln!("[desktop-engine] mDNS register failed: {}", err);
                } else {
                    self.current_fullname = Some(fullname);
                }
            }
            Err(err) => {
                eprintln!("[desktop-engine] mDNS ServiceInfo error: {}", err);
            }
        }
    }

    pub fn shutdown(&mut self) {
        let Some(daemon) = self.daemon.take() else {
            return;
        };
        if let Some(fullname) = self.current_fullname.take() {
            if let Ok(rx) = daemon.unregister(&fullname) {
                let _ = rx.recv_timeout(Duration::from_millis(200));
            }
        }
        if let Ok(rx) = daemon.shutdown() {
            let _ = rx.recv_timeout(Duration::from_millis(200));
        }
    }
}

impl Drop for MdnsAdvertiser {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn sanitize_host_label(device_name: &str, fallback: &str) -> String {
    let cleaned: String = device_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        if fallback.is_empty() {
            "eaglesync".to_string()
        } else {
            format!("eaglesync-{}", fallback)
        }
    } else {
        trimmed.chars().take(48).collect()
    }
}
