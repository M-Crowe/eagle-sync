use crate::index::ItemQuery;
use crate::state::{AppState, ImportJob};
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use core_protocol::{
    DeviceInfo, LibraryMeta, UploadMeta, WsEvent, HEADER_AUTH_TOKEN, HEADER_BRIDGE_TOKEN,
    HEADER_UPLOAD_META, PROTOCOL_VERSION,
};
use futures_util::TryStreamExt;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio_util::io::{ReaderStream, StreamReader};
use tower_http::cors::CorsLayer;
use tower_http::services::ServeFile;
use uuid::Uuid;

pub fn build_router(state: Arc<AppState>) -> Router {
    let local_routes = Router::new()
        .route("/v2/local/status", get(local_status))
        .route("/v2/local/refresh-token", post(local_refresh_token))
        .route("/v2/local/refresh-library", post(local_refresh_library))
        .route("/v2/local/set-ip", post(local_set_ip))
        .layer(middleware::from_fn_with_state(
            Arc::clone(&state),
            require_bridge_auth,
        ));

    let client_routes = Router::new()
        .route("/v2/ping", get(v2_ping))
        .route("/v2/meta", get(v2_meta))
        .route(
            "/v2/stream",
            put(v2_stream).layer(DefaultBodyLimit::disable()),
        )
        .route("/v2/items", get(v2_items))
        .route("/v2/items/:id/thumb", get(v2_item_thumb))
        .route("/v2/items/:id/file", get(v2_item_file))
        .route("/v2/ws", get(v2_ws))
        .layer(middleware::from_fn_with_state(
            Arc::clone(&state),
            require_client_auth,
        ));

    Router::new()
        .route("/v2/discover", get(v2_discover))
        .merge(local_routes)
        .merge(client_routes)
        .layer(CorsLayer::permissive())
        .with_state(state)
}

async fn require_bridge_auth(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    request: Request,
    next: Next,
) -> Response {
    let candidate = headers
        .get(HEADER_BRIDGE_TOKEN)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !state.verify_bridge_token(candidate) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "Invalid or missing X-Bridge-Token" })),
        )
            .into_response();
    }
    next.run(request).await
}

async fn require_client_auth(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    request: Request,
    next: Next,
) -> Response {
    let header_token = headers
        .get(HEADER_AUTH_TOKEN)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let query_token = query
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("token"))
        .map(|(_, v)| v.trim())
        .filter(|s| !s.is_empty());

    let candidate = header_token.or(query_token).unwrap_or("");
    if !state.verify_auth_token(candidate).await {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "Unauthorized" })),
        )
            .into_response();
    }
    next.run(request).await
}

async fn v2_discover(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let device_id = state.device_id().await;
    let library_name = state.library_name.read().await.clone();
    Json(json!({
        "ok": true,
        "device_id": device_id,
        "device_name": state.device_name,
        "library_name": library_name,
        "port": state.port,
        "protocol_version": PROTOCOL_VERSION,
    }))
}

async fn local_status(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let device_id = state.device_id().await;
    let auth_token = state.auth_token().await;
    let library_name = state.library_name.read().await.clone();
    let indexed_items = state.index.read().await.len();
    let client_count = state.active_ws_clients();

    Json(json!({
        "ok": true,
        "port": state.port,
        "device_id": device_id,
        "auth_token": auth_token,
        "library_name": library_name,
        "client_count": client_count,
        "indexed_items": indexed_items,
    }))
}

async fn local_refresh_token(State(state): State<Arc<AppState>>) -> Response {
    match state.rotate_auth_token().await {
        Ok(auth_token) => Json(json!({
            "ok": true,
            "auth_token": auth_token,
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": format!("failed to persist token: {}", err) })),
        )
            .into_response(),
    }
}

async fn local_refresh_library(State(state): State<Arc<AppState>>) -> Response {
    match state.sync_library(true).await {
        Ok((meta, indexed_items)) => Json(json!({
            "ok": true,
            "library_name": meta.library_name,
            "indexed_items": indexed_items,
        }))
        .into_response(),
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct SetIpBody {
    ip: Option<String>,
}

async fn local_set_ip(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SetIpBody>,
) -> impl IntoResponse {
    let library_name = state.library_name.read().await.clone();
    let ip_val = body.ip.clone().unwrap_or_default();
    let mut mdns = state.mdns.lock().await;
    mdns.set_preferred_ip(body.ip, &library_name);
    Json(json!({
        "ok": true,
        "ip": ip_val,
    }))
}

async fn v2_ping(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let device_id = state.device_id().await;
    let library_name = state.library_name.read().await.clone();
    Json(DeviceInfo {
        device_id,
        device_name: state.device_name.clone(),
        library_name,
        library_path: None,
        port: state.port,
        protocol_version: PROTOCOL_VERSION,
    })
}

async fn v2_meta(State(state): State<Arc<AppState>>) -> Response {
    match state.sync_library(false).await {
        Ok((meta, _)) => Json(LibraryMeta {
            library_name: meta.library_name,
            folders: meta.folders,
            tags: meta.tags,
        })
        .into_response(),
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

fn decode_upload_meta(headers: &HeaderMap) -> Result<UploadMeta, String> {
    let raw_header = headers
        .get(HEADER_UPLOAD_META)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing X-Upload-Meta header".to_string())?;

    let decoded_bytes = STANDARD
        .decode(raw_header)
        .or_else(|_| STANDARD_NO_PAD.decode(raw_header))
        .or_else(|_| URL_SAFE.decode(raw_header))
        .or_else(|_| URL_SAFE_NO_PAD.decode(raw_header))
        .map_err(|e| format!("Invalid Base64 in X-Upload-Meta: {}", e))?;

    let meta: UploadMeta = serde_json::from_slice(&decoded_bytes)
        .map_err(|e| format!("Invalid JSON in X-Upload-Meta: {}", e))?;

    if meta.filename.trim().is_empty() {
        return Err("UploadMeta.filename cannot be empty".to_string());
    }
    Ok(meta)
}

fn safe_extension_from_filename(filename: &str) -> String {
    let Some(ext) = std::path::Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
    else {
        return String::new();
    };
    let clean: String = ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(16)
        .collect();
    if clean.is_empty() {
        String::new()
    } else {
        format!(".{}", clean)
    }
}

async fn v2_stream(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let meta = match decode_upload_meta(&headers) {
        Ok(m) => m,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": err })),
            )
                .into_response();
        }
    };

    let task_id = Uuid::new_v4().to_string();
    let ext = safe_extension_from_filename(&meta.filename);
    let temp_path: PathBuf =
        std::env::temp_dir().join(format!("eaglesync-{}{}", Uuid::new_v4(), ext));

    let mut file = match tokio::fs::File::create(&temp_path).await {
        Ok(f) => f,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": format!("Failed to create temp file: {}", err) })),
            )
                .into_response();
        }
    };

    let stream = body
        .into_data_stream()
        .map_err(std::io::Error::other);
    let mut reader = StreamReader::new(stream);

    if let Err(err) = tokio::io::copy(&mut reader, &mut file).await {
        drop(file);
        let _ = tokio::fs::remove_file(&temp_path).await;
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": format!("Stream read error: {}", err) })),
        )
            .into_response();
    }

    if let Err(err) = file.flush().await {
        drop(file);
        let _ = tokio::fs::remove_file(&temp_path).await;
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": format!("Temp file flush error: {}", err) })),
        )
            .into_response();
    }
    drop(file);

    let job = ImportJob {
        task_id: task_id.clone(),
        temp_path: temp_path.clone(),
        meta,
    };

    if let Err(err) = state.import_tx.send(job).await {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "ok": false, "error": format!("Import worker unavailable: {}", err) })),
        )
            .into_response();
    }

    (
        StatusCode::ACCEPTED,
        Json(json!({
            "ok": true,
            "task_id": task_id,
            "status": "queued",
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
struct ItemsQueryParams {
    q: Option<String>,
    folder: Option<String>,
    tag: Option<String>,
    unfiled: Option<String>,
    page: Option<usize>,
    limit: Option<usize>,
}

async fn v2_items(
    State(state): State<Arc<AppState>>,
    Query(params): Query<ItemsQueryParams>,
) -> impl IntoResponse {
    let unfiled = matches!(
        params.unfiled.as_deref().map(str::trim),
        Some("true") | Some("1") | Some("TRUE")
    );
    let query = ItemQuery {
        q: params.q,
        folder: params.folder,
        tag: params.tag,
        unfiled,
        page: params.page.unwrap_or(1),
        limit: params.limit.unwrap_or(50),
    };

    let idx = state.index.read().await;
    let res = idx.query(&query);
    Json(res)
}

fn is_valid_item_id(id: &str) -> bool {
    !id.is_empty() && !id.contains('/') && !id.contains('\\') && !id.contains("..")
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

async fn v2_item_thumb(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Response {
    if !is_valid_item_id(&id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Invalid item id" })),
        )
            .into_response();
    }

    let resolved = {
        let idx = state.index.read().await;
        idx.resolve_thumb_path(&id)
    };

    let Some((path, ext)) = resolved else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "error": "Thumbnail not found" })),
        )
            .into_response();
    };

    let file = match tokio::fs::File::open(&path).await {
        Ok(f) => f,
        Err(_) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "ok": false, "error": "Thumbnail file unreadable" })),
            )
                .into_response();
        }
    };

    let stream = ReaderStream::new(file);
    let body = Body::from_stream(stream);
    let mut resp = Response::new(body);
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static(mime_for_ext(&ext)));
    resp.headers_mut().insert(
        CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    resp
}

async fn v2_item_file(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if !is_valid_item_id(&id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Invalid item id" })),
        )
            .into_response();
    }

    let resolved = {
        let idx = state.index.read().await;
        idx.resolve_file_path(&id)
    };

    let Some(path) = resolved else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "error": "Item file not found" })),
        )
            .into_response();
    };

    match ServeFile::new(path).try_call(request).await {
        Ok(res) => res.into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": format!("ServeFile error: {}", err) })),
        )
            .into_response(),
    }
}

async fn v2_ws(ws: WebSocketUpgrade, State(state): State<Arc<AppState>>) -> Response {
    ws.on_upgrade(move |socket| handle_ws_connection(socket, state))
}

struct WsClientGuard {
    state: Arc<AppState>,
}

impl WsClientGuard {
    fn new(state: Arc<AppState>) -> Self {
        state.client_count.fetch_add(1, Ordering::Relaxed);
        Self { state }
    }
}

impl Drop for WsClientGuard {
    fn drop(&mut self) {
        self.state.client_count.fetch_sub(1, Ordering::Relaxed);
    }
}

async fn handle_ws_connection(mut socket: WebSocket, state: Arc<AppState>) {
    let _guard = WsClientGuard::new(Arc::clone(&state));
    let mut rx = state.ws_tx.subscribe();
    let mut token_gen_rx = state.token_gen_tx.subscribe();
    let mut shutdown_rx = state.shutdown_tx.subscribe();

    let device_id = state.device_id().await;
    let library_name = state.library_name.read().await.clone();
    let connected = WsEvent::Connected {
        device_id,
        library_name,
    };
    if let Ok(json) = serde_json::to_string(&connected) {
        if socket.send(Message::Text(json)).await.is_err() {
            return;
        }
    }

    loop {
        tokio::select! {
            evt = rx.recv() => {
                match evt {
                    Ok(event) => {
                        if let Ok(json) = serde_json::to_string(&event) {
                            if socket.send(Message::Text(json)).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        if let Ok(WsEvent::Ping) = serde_json::from_str::<WsEvent>(&txt) {
                            if let Ok(pong) = serde_json::to_string(&WsEvent::Pong) {
                                if socket.send(Message::Text(pong)).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if socket.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
            changed = token_gen_rx.changed() => {
                if changed.is_ok() {
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
            }
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
            }
        }
    }
}
