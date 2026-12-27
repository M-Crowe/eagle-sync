mod config;
mod index;
mod mdns;
mod routes;
mod state;
mod visual_hash;

use crate::config::load_or_create_config;
use crate::routes::build_router;
use crate::state::{run_import_worker, AppState};
use clap::Parser;
use serde_json::json;
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch};

#[derive(Debug, Parser)]
#[command(name = "desktop-engine", about = "Eagle Sync v2 local engine")]
struct Args {
    #[arg(long)]
    bridge_port: u16,

    #[arg(long)]
    bridge_token: String,

    #[arg(long)]
    config_dir: PathBuf,

    #[arg(long, default_value_t = 3456)]
    port: u16,
}

async fn bind_with_fallback(requested_port: u16) -> std::io::Result<(TcpListener, u16)> {
    if requested_port == 0 {
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0);
        let listener = TcpListener::bind(addr).await?;
        let bound_port = listener.local_addr()?.port();
        return Ok((listener, bound_port));
    }

    let mut last_err = None;
    for offset in 0..=100u16 {
        let Some(candidate) = requested_port.checked_add(offset) else {
            break;
        };
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), candidate);
        match TcpListener::bind(addr).await {
            Ok(listener) => return Ok((listener, candidate)),
            Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
                last_err = Some(err);
                continue;
            }
            Err(err) => return Err(err),
        }
    }

    Err(last_err.unwrap_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::AddrInUse,
            format!("no free port in range {}..={}", requested_port, requested_port.saturating_add(100)),
        )
    }))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = Args::parse();

    let engine_config = load_or_create_config(&args.config_dir)?;
    let device_name = hostname::get()
        .ok()
        .and_then(|s| s.into_string().ok())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Eagle Desktop".to_string());

    let (listener, bound_port) = bind_with_fallback(args.port).await?;
    let (import_tx, import_rx) = mpsc::channel(128);
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    let state = AppState::new(
        args.config_dir,
        engine_config.clone(),
        device_name,
        bound_port,
        args.bridge_port,
        args.bridge_token,
        import_tx,
        shutdown_tx.clone(),
    );

    // Spawn background import worker.
    tokio::spawn(run_import_worker(Arc::clone(&state), import_rx));

    // Try initial library sync before advertising ready (non-fatal if bridge not yet responding).
    if let Err(err) = state.sync_library(false).await {
        eprintln!("[desktop-engine] initial bridge sync skipped: {}", err);
        let lib_name = state.library_name.read().await.clone();
        state.mdns.lock().await.register(&lib_name);
    } else {
        let lib_name = state.library_name.read().await.clone();
        state.mdns.lock().await.register(&lib_name);
    }

    // Spawn anti-zombie stdin EOF + Ctrl+C monitor.
    let shutdown_tx_signal = shutdown_tx.clone();
    tokio::spawn(async move {
        let mut stdin = tokio::io::stdin();
        let mut buf = [0u8; 256];
        let stdin_eof = async {
            loop {
                match stdin.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => continue,
                }
            }
        };

        tokio::select! {
            _ = stdin_eof => {
                eprintln!("[desktop-engine] stdin EOF received, shutting down");
            }
            _ = tokio::signal::ctrl_c() => {
                eprintln!("[desktop-engine] Ctrl+C received, shutting down");
            }
        }
        let _ = shutdown_tx_signal.send(true);
    });

    // Emit single JSON ready line on stdout for parent plugin.
    let ready_line = json!({
        "event": "ready",
        "port": bound_port,
        "device_id": engine_config.device_id,
        "auth_token": engine_config.auth_token,
    });
    println!("{}", ready_line);
    let _ = std::io::stdout().flush();

    let app = build_router(Arc::clone(&state));
    let shutdown_future = async move {
        while !*shutdown_rx.borrow() {
            if shutdown_rx.changed().await.is_err() {
                break;
            }
        }
    };

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_future)
        .await?;

    // Unregister mDNS cleanly before exiting.
    state.mdns.lock().await.shutdown();
    Ok(())
}
