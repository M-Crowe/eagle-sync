use crate::store::{PairedDevice, PairedStore};
use core_protocol::{WsEvent, MDNS_SERVICE_TYPE};
use futures_util::{SinkExt, StreamExt};
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Runtime};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;

pub const EVENT_MDNS_DISCOVERED: &str = "mdns-discovered";
pub const EVENT_DEVICE_RECONNECTED: &str = "device-reconnected";
pub const EVENT_WS_EVENT: &str = "ws-event";

/// LAN Eagle Sync host discovered via mDNS.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredDevice {
    pub device_id: String,
    pub device_name: String,
    pub library_name: String,
    pub ip: String,
    pub port: u16,
    pub fullname: String,
    pub paired: bool,
}

/// Payload emitted on the `ws-event` Tauri event channel.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WsEventPayload {
    pub device_id: String,
    #[serde(flatten)]
    pub event: WsEvent,
}

struct WsSessionHandle {
    ip: String,
    port: u16,
    token: String,
    cancel_tx: watch::Sender<bool>,
}

/// Manages mDNS discovery, silent IP updates, and `/v2/ws` WebSocket listeners.
pub struct NetworkManager {
    store: Arc<PairedStore>,
    discovered: Arc<RwLock<HashMap<String, DiscoveredDevice>>>,
    daemon: Mutex<Option<ServiceDaemon>>,
    ws_sessions: tokio::sync::Mutex<HashMap<String, WsSessionHandle>>,
}

impl NetworkManager {
    pub fn new(store: Arc<PairedStore>) -> Arc<Self> {
        let daemon = match ServiceDaemon::new() {
            Ok(d) => Some(d),
            Err(err) => {
                eprintln!("[mobile-rust] mDNS ServiceDaemon::new failed: {}", err);
                None
            }
        };
        Arc::new(Self {
            store,
            discovered: Arc::new(RwLock::new(HashMap::new())),
            daemon: Mutex::new(daemon),
            ws_sessions: tokio::sync::Mutex::new(HashMap::new()),
        })
    }

    /// Start background mDNS browser + startup WebSocket reconnect for saved devices.
    pub fn start_background<R: Runtime>(self: &Arc<Self>, app: AppHandle<R>) {
        self.start_mdns_listener(app.clone());
        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            for device in mgr.store.list() {
                mgr.ensure_ws_connected(app.clone(), device).await;
            }
        });
    }

    fn start_mdns_listener<R: Runtime>(self: &Arc<Self>, app: AppHandle<R>) {
        let receiver = {
            let guard = self.daemon.lock().ok();
            guard
                .as_ref()
                .and_then(|g| g.as_ref())
                .and_then(|d| match d.browse(MDNS_SERVICE_TYPE) {
                    Ok(rx) => Some(rx),
                    Err(err) => {
                        eprintln!("[mobile-rust] mDNS browse failed: {}", err);
                        None
                    }
                })
        };

        let Some(rx) = receiver else {
            return;
        };

        let (tx, mut async_rx) = mpsc::unbounded_channel::<ServiceEvent>();
        std::thread::Builder::new()
            .name("eagle-mdns-rx".to_string())
            .spawn(move || {
                while let Ok(evt) = rx.recv() {
                    if tx.send(evt).is_err() {
                        break;
                    }
                }
            })
            .ok();

        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            while let Some(evt) = async_rx.recv().await {
                match evt {
                    ServiceEvent::ServiceResolved(info) => {
                        mgr.handle_resolved(&app, &info).await;
                    }
                    ServiceEvent::ServiceRemoved(_, fullname) => {
                        if let Ok(mut map) = mgr.discovered.write() {
                            map.retain(|_, v| v.fullname != fullname);
                        }
                    }
                    _ => {}
                }
            }
        });
    }

    async fn handle_resolved<R: Runtime>(&self, app: &AppHandle<R>, info: &ServiceInfo) {
        let Some(mut device) = parse_service_info(info) else {
            return;
        };

        let reconnected = if !device.device_id.is_empty() {
            match self.store.update_network_info(
                &device.device_id,
                &device.ip,
                device.port,
                Some(&device.library_name),
            ) {
                Ok(updated) => updated,
                Err(err) => {
                    eprintln!("[mobile-rust] failed updating paired device IP: {}", err);
                    None
                }
            }
        } else {
            None
        };

        device.paired = reconnected.is_some();

        let key = if device.device_id.is_empty() {
            device.fullname.clone()
        } else {
            device.device_id.clone()
        };
        if let Ok(mut map) = self.discovered.write() {
            map.insert(key, device.clone());
        }

        let _ = app.emit(EVENT_MDNS_DISCOVERED, &device);

        if let Some(updated_paired) = reconnected {
            let _ = app.emit(EVENT_DEVICE_RECONNECTED, &updated_paired);
            self.ensure_ws_connected(app.clone(), updated_paired).await;
        }
    }

    /// Trigger an on-demand mDNS browse pulse and return all discovered LAN hosts.
    pub async fn discover_devices<R: Runtime>(&self, app: &AppHandle<R>) -> Vec<DiscoveredDevice> {
        let extra_rx = {
            let guard = self.daemon.lock().ok();
            guard
                .as_ref()
                .and_then(|g| g.as_ref())
                .and_then(|d| d.browse(MDNS_SERVICE_TYPE).ok())
        };

        if let Some(rx) = extra_rx {
            let deadline = tokio::time::Instant::now() + Duration::from_millis(450);
            while tokio::time::Instant::now() < deadline {
                let mut handled_any = false;
                while let Ok(evt) = rx.try_recv() {
                    handled_any = true;
                    if let ServiceEvent::ServiceResolved(info) = evt {
                        self.handle_resolved(app, &info).await;
                    }
                }
                if !handled_any {
                    tokio::time::sleep(Duration::from_millis(75)).await;
                }
            }
        }

        self.list_discovered()
    }

    pub fn list_discovered(&self) -> Vec<DiscoveredDevice> {
        let mut items: Vec<DiscoveredDevice> = self
            .discovered
            .read()
            .map(|map| {
                map.values()
                    .cloned()
                    .map(|mut d| {
                        d.paired = !d.device_id.is_empty() && self.store.get(&d.device_id).is_some();
                        d
                    })
                    .collect()
            })
            .unwrap_or_default();
        items.sort_by(|a, b| a.device_name.cmp(&b.device_name));
        items
    }

    pub fn find_discovered(&self, device_id: &str) -> Option<DiscoveredDevice> {
        self.discovered
            .read()
            .ok()
            .and_then(|map| map.get(device_id).cloned())
    }

    /// Ensure an active `/v2/ws` background listener is running for `device`.
    pub async fn ensure_ws_connected<R: Runtime>(&self, app: AppHandle<R>, device: PairedDevice) {
        if device.device_id.is_empty() || device.last_ip.is_empty() || device.port == 0 {
            return;
        }

        let mut sessions = self.ws_sessions.lock().await;
        if let Some(existing) = sessions.get(&device.device_id) {
            if existing.ip == device.last_ip
                && existing.port == device.port
                && existing.token == device.token
                && !*existing.cancel_tx.borrow()
            {
                return;
            }
            let _ = existing.cancel_tx.send(true);
        }

        let (cancel_tx, cancel_rx) = watch::channel(false);
        sessions.insert(
            device.device_id.clone(),
            WsSessionHandle {
                ip: device.last_ip.clone(),
                port: device.port,
                token: device.token.clone(),
                cancel_tx,
            },
        );
        drop(sessions);

        let store = Arc::clone(&self.store);
        let device_id = device.device_id.clone();
        tauri::async_runtime::spawn(async move {
            run_ws_loop(app, store, device_id, cancel_rx).await;
        });
    }

    pub async fn disconnect_ws(&self, device_id: &str) {
        let mut sessions = self.ws_sessions.lock().await;
        if let Some(existing) = sessions.remove(device_id) {
            let _ = existing.cancel_tx.send(true);
        }
    }
}

async fn run_ws_loop<R: Runtime>(
    app: AppHandle<R>,
    store: Arc<PairedStore>,
    device_id: String,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let mut backoff_secs = 2u64;

    loop {
        if *cancel_rx.borrow() {
            break;
        }

        let Some(device) = store.get(&device_id) else {
            break;
        };

        let host = if device.last_ip.contains(':') {
            format!("[{}]", device.last_ip)
        } else {
            device.last_ip.clone()
        };
        let url = format!(
            "ws://{}:{}/v2/ws?token={}",
            host,
            device.port,
            urlencoding::encode(&device.token)
        );

        let connect_res = tokio::select! {
            res = tokio_tungstenite::connect_async(&url) => Some(res),
            _ = cancel_rx.changed() => None,
        };

        let Some(Ok((ws_stream, _))) = connect_res else {
            if *cancel_rx.borrow() {
                break;
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                _ = cancel_rx.changed() => break,
            }
            backoff_secs = (backoff_secs * 2).min(15);
            continue;
        };

        backoff_secs = 2;
        let (mut write, mut read) = ws_stream.split();
        let mut ping_interval = tokio::time::interval(Duration::from_secs(25));
        ping_interval.tick().await;

        loop {
            tokio::select! {
                _ = cancel_rx.changed() => {
                    let _ = write.close().await;
                    return;
                }
                _ = ping_interval.tick() => {
                    if let Ok(ping_json) = serde_json::to_string(&WsEvent::Ping) {
                        if write.send(Message::Text(ping_json.into())).await.is_err() {
                            break;
                        }
                    }
                }
                msg = read.next() => {
                    match msg {
                        Some(Ok(Message::Text(txt))) => {
                            if let Ok(event) = serde_json::from_str::<WsEvent>(&txt) {
                                if let WsEvent::LibrarySwitched { ref library_name, .. } = event {
                                    let _ = store.update_network_info(
                                        &device_id,
                                        &device.last_ip,
                                        device.port,
                                        Some(library_name),
                                    );
                                }
                                if !matches!(event, WsEvent::Ping | WsEvent::Pong) {
                                    let payload = WsEventPayload {
                                        device_id: device_id.clone(),
                                        event,
                                    };
                                    let _ = app.emit(EVENT_WS_EVENT, &payload);
                                }
                            }
                        }
                        Some(Ok(Message::Ping(data))) => {
                            if write.send(Message::Pong(data)).await.is_err() {
                                break;
                            }
                        }
                        Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                        _ => {}
                    }
                }
            }
        }

        if *cancel_rx.borrow() {
            break;
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
            _ = cancel_rx.changed() => break,
        }
        backoff_secs = (backoff_secs * 2).min(15);
    }
}

pub fn parse_service_info(info: &ServiceInfo) -> Option<DiscoveredDevice> {
    let ip = pick_best_ipv4(info)?;
    let port = info.get_port();
    if port == 0 {
        return None;
    }

    let device_id = get_txt(info, &["deviceId", "device_id"]).unwrap_or_default();
    let device_name = get_txt(info, &["deviceName", "device_name"])
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            info.get_hostname()
                .trim_end_matches(".local.")
                .trim_end_matches('.')
                .to_string()
        });
    let library_name = get_txt(info, &["libraryName", "library_name"])
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Eagle Library".to_string());

    Some(DiscoveredDevice {
        device_id,
        device_name,
        library_name,
        ip: ip.to_string(),
        port,
        fullname: info.get_fullname().to_string(),
        paired: false,
    })
}

fn get_txt(info: &ServiceInfo, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(val) = info.get_property_val_str(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn pick_best_ipv4(info: &ServiceInfo) -> Option<Ipv4Addr> {
    let addrs = info.get_addresses_v4();
    let mut best: Option<Ipv4Addr> = None;
    for &&addr in &addrs {
        if !addr.is_loopback() && !addr.is_link_local() && !addr.is_unspecified() {
            return Some(addr);
        }
        if !addr.is_loopback() && best.is_none() {
            best = Some(addr);
        }
    }
    best.or_else(|| addrs.into_iter().next().copied())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mdns_service_info_txt_and_ipv4() {
        let props = [
            ("deviceId", "desktop-abc"),
            ("deviceName", "Workstation"),
            ("libraryName", "灵感库"),
        ];
        let info = ServiceInfo::new(
            MDNS_SERVICE_TYPE,
            "EagleSync-desktop",
            "workstation.local.",
            "192.168.50.12",
            39100,
            &props[..],
        )
        .unwrap();

        let parsed = parse_service_info(&info).unwrap();
        assert_eq!(parsed.device_id, "desktop-abc");
        assert_eq!(parsed.device_name, "Workstation");
        assert_eq!(parsed.library_name, "灵感库");
        assert_eq!(parsed.ip, "192.168.50.12");
        assert_eq!(parsed.port, 39100);
    }

    #[test]
    fn ws_event_payload_flattens_core_protocol_event() {
        let payload = WsEventPayload {
            device_id: "dev-1".to_string(),
            event: WsEvent::ImportSuccess {
                task_id: "t-1".to_string(),
                item_id: "i-1".to_string(),
                filename: "test.png".to_string(),
            },
        };
        let v = serde_json::to_value(&payload).unwrap();
        assert_eq!(v["device_id"], "dev-1");
        assert_eq!(v["type"], "import_success");
        assert_eq!(v["data"]["task_id"], "t-1");
        assert_eq!(v["data"]["item_id"], "i-1");
    }
}
