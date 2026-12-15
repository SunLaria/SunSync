use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        ConnectInfo, Path, Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast;
use tower_http::services::{ServeDir, ServeFile};

use crate::db::Database;
use crate::state::{CompanionBroadcastEvent, CompanionRuntime};

#[derive(Clone)]
struct ServerState {
    db: Arc<Database>,
    runtime: Arc<CompanionRuntime>,
    app: AppHandle,
    shutdown_tx: broadcast::Sender<()>,
    pin_failures: Arc<Mutex<HashMap<IpAddr, (u32, Instant)>>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionStatus {
    pub running: bool,
    pub port: u16,
    pub lan_ip: String,
    pub url: String,
    pub connected_clients: usize,
    pub pin_enabled: bool,
    pub pin: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AuthQuery {
    pin: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FollowUpBody {
    prompt: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegenerateBody {
    message_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionFollowUpEvent {
    pub conversation_id: String,
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionRegenerateEvent {
    pub conversation_id: String,
    pub message_id: String,
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

enum PinCheck {
    Allowed,
    Unauthorized,
    RateLimited,
}

fn check_pin(
    state: &ServerState,
    peer_ip: IpAddr,
    headers: &HeaderMap,
    query_pin: Option<&str>,
) -> PinCheck {
    let required = state
        .runtime
        .pin
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let Some(expected) = required.filter(|p| !p.trim().is_empty()) else {
        return PinCheck::Allowed;
    };

    // Per-IP rate limiting (max 10 failed attempts per 60s window)
    {
        let map = state.pin_failures.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((count, window_start)) = map.get(&peer_ip) {
            if window_start.elapsed() < Duration::from_secs(60) && *count >= 10 {
                return PinCheck::RateLimited;
            }
        }
    }

    let ok = query_pin.is_some_and(|q| constant_time_eq(q, &expected))
        || headers
            .get("x-companion-pin")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|h| constant_time_eq(h, &expected));

    if ok {
        let mut map = state.pin_failures.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&peer_ip);
        PinCheck::Allowed
    } else {
        let mut map = state.pin_failures.lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.entry(peer_ip).or_insert((0, Instant::now()));
        if entry.1.elapsed() >= Duration::from_secs(60) {
            *entry = (1, Instant::now());
        } else {
            entry.0 = entry.0.saturating_add(1);
        }
        PinCheck::Unauthorized
    }
}

fn is_same_origin_ws(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) else {
        // Non-browser / native clients may omit Origin
        return true;
    };
    let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let Ok(parsed) = url::Url::parse(origin) else {
        return false;
    };
    let Some(origin_host) = parsed.host_str() else {
        return false;
    };
    let origin_authority = match parsed.port() {
        Some(p) => format!("{origin_host}:{p}"),
        None => origin_host.to_string(),
    };
    origin_authority.eq_ignore_ascii_case(host)
}

pub fn detect_lan_ip() -> String {
    local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

pub fn get_status(runtime: &CompanionRuntime) -> CompanionStatus {
    let running = runtime.running.load(Ordering::SeqCst);
    let port = *runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    let pin = runtime
        .pin
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .filter(|p| !p.is_empty());
    let connected_clients = runtime.connected_clients.load(Ordering::SeqCst);
    let lan_ip = detect_lan_ip();
    let url = match &pin {
        Some(p) => {
            let mut u = url::Url::parse(&format!("http://{lan_ip}:{port}/"))
                .unwrap_or_else(|_| url::Url::parse("http://127.0.0.1/").unwrap());
            u.query_pairs_mut().append_pair("pin", p);
            u.to_string()
        }
        None => format!("http://{lan_ip}:{port}"),
    };
    CompanionStatus {
        running,
        port,
        lan_ip,
        url,
        connected_clients,
        pin_enabled: pin.is_some(),
        pin,
    }
}

async fn stop_server_locked(runtime: &CompanionRuntime, app: &AppHandle) {
    let tx = {
        let mut guard = runtime.shutdown_tx.lock().await;
        guard.take()
    };
    if let Some(tx) = tx {
        let _ = tx.send(());
    }
    let handle = {
        let mut guard = runtime.server_task.lock().await;
        guard.take()
    };
    if let Some(mut handle) = handle {
        if tokio::time::timeout(Duration::from_secs(2), &mut handle)
            .await
            .is_err()
        {
            handle.abort();
            let _ = handle.await;
        }
    }
    runtime.running.store(false, Ordering::SeqCst);
    let _ = app.emit("companion-status-changed", get_status(runtime));
}

pub async fn start_server(
    app: AppHandle,
    db: Arc<Database>,
    runtime: Arc<CompanionRuntime>,
    dist_dir: PathBuf,
    port: u16,
    pin: Option<String>,
) -> Result<CompanionStatus, String> {
    let _lifecycle = runtime.lifecycle_lock.lock().await;

    // Stop any existing server and wait for listener + WebSockets to close cleanly
    stop_server_locked(&runtime, &app).await;

    let clean_pin = pin
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty());

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind Companion server on port {port}: {e}"))?;

    // Only commit new port/PIN after TcpListener::bind succeeded
    {
        *runtime.port.lock().unwrap_or_else(|e| e.into_inner()) = port;
        *runtime.pin.lock().unwrap_or_else(|e| e.into_inner()) = clean_pin;
    }

    let (shutdown_tx, _) = broadcast::channel::<()>(4);
    let mut serve_shutdown_rx = shutdown_tx.subscribe();

    let server_state = ServerState {
        db,
        runtime: runtime.clone(),
        app: app.clone(),
        shutdown_tx: shutdown_tx.clone(),
        pin_failures: Arc::new(Mutex::new(HashMap::new())),
    };

    let index_file = dist_dir.join("index.html");
    let static_service = ServeDir::new(&dist_dir).not_found_service(ServeFile::new(index_file));

    // Same-origin serving (no wildcard CORS) prevents arbitrary web pages from reading chats or invoking AI
    let router = Router::new()
        .route("/api/health", get(api_health))
        .route("/api/conversations", get(api_list_conversations))
        .route("/api/conversations/{id}/messages", get(api_get_messages))
        .route("/api/conversations/{id}/followup", post(api_send_followup))
        .route("/api/conversations/{id}/regenerate", post(api_regenerate))
        .route("/api/attachments/{id}", get(api_get_attachment))
        .route("/ws", get(ws_handler))
        .fallback_service(static_service)
        .with_state(server_state);

    let generation = runtime.generation.fetch_add(1, Ordering::SeqCst) + 1;
    {
        let mut guard = runtime.shutdown_tx.lock().await;
        *guard = Some(shutdown_tx);
    }
    runtime.running.store(true, Ordering::SeqCst);

    let rt_clone = runtime.clone();
    let app_clone = app.clone();
    let task = tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = serve_shutdown_rx.recv().await;
        })
        .await;

        if rt_clone.generation.load(Ordering::SeqCst) == generation {
            rt_clone.running.store(false, Ordering::SeqCst);
            let _ = app_clone.emit("companion-status-changed", get_status(&rt_clone));
        }
    });

    {
        let mut guard = runtime.server_task.lock().await;
        *guard = Some(task);
    }

    let status = get_status(&runtime);
    let _ = app.emit("companion-status-changed", &status);
    Ok(status)
}

pub async fn stop_server(runtime: &CompanionRuntime, app: &AppHandle) {
    let _lifecycle = runtime.lifecycle_lock.lock().await;
    stop_server_locked(runtime, app).await;
}

async fn api_health(State(state): State<ServerState>) -> impl IntoResponse {
    let requires_pin = state
        .runtime
        .pin
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .is_some_and(|p| !p.is_empty());
    Json(serde_json::json!({
        "ok": true,
        "app": "SunSync",
        "requiresPin": requires_pin
    }))
}

fn pin_error_response(check: PinCheck) -> Option<axum::response::Response> {
    match check {
        PinCheck::Allowed => None,
        PinCheck::Unauthorized => Some(
            (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({"error": "Invalid PIN"})),
            )
                .into_response(),
        ),
        PinCheck::RateLimited => Some(
            (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({"error": "Too many failed PIN attempts. Try again in 1 minute."})),
            )
                .into_response(),
        ),
    }
}

async fn api_list_conversations(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> impl IntoResponse {
    if let Some(resp) = pin_error_response(check_pin(&state, addr.ip(), &headers, q.pin.as_deref())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.list_conversations(100)).await {
        Ok(Ok(list)) => (StatusCode::OK, Json(list)).into_response(),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e})),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e.to_string()})),
        )
            .into_response(),
    }
}

async fn api_get_messages(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> impl IntoResponse {
    if let Some(resp) = pin_error_response(check_pin(&state, addr.ip(), &headers, q.pin.as_deref())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.get_messages(&id)).await {
        Ok(Ok(msgs)) => (StatusCode::OK, Json(msgs)).into_response(),
        Ok(Err(e)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e})),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e.to_string()})),
        )
            .into_response(),
    }
}

async fn api_send_followup(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<FollowUpBody>,
) -> impl IntoResponse {
    if let Some(resp) = pin_error_response(check_pin(&state, addr.ip(), &headers, q.pin.as_deref())) {
        return resp;
    }
    if body.prompt.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "Prompt cannot be empty"})),
        )
            .into_response();
    }
    let _ = state.app.emit(
        "companion-followup-request",
        CompanionFollowUpEvent {
            conversation_id: id,
            prompt: body.prompt,
        },
    );
    (StatusCode::ACCEPTED, Json(serde_json::json!({"queued": true}))).into_response()
}

async fn api_regenerate(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<RegenerateBody>,
) -> impl IntoResponse {
    if let Some(resp) = pin_error_response(check_pin(&state, addr.ip(), &headers, q.pin.as_deref())) {
        return resp;
    }
    if body.message_id.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "messageId is required"})),
        )
            .into_response();
    }
    let _ = state.app.emit(
        "companion-regenerate-request",
        CompanionRegenerateEvent {
            conversation_id: id,
            message_id: body.message_id,
        },
    );
    (StatusCode::ACCEPTED, Json(serde_json::json!({"queued": true}))).into_response()
}

async fn api_get_attachment(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> impl IntoResponse {
    if let Some(resp) = pin_error_response(check_pin(&state, addr.ip(), &headers, q.pin.as_deref())) {
        return resp;
    }
    let db = state.db.clone();
    let decoded = tokio::task::spawn_blocking(move || match db.get_attachment(&id) {
        Ok(Some(att)) => match BASE64.decode(&att.data_base64) {
            Ok(bytes) => Ok(Some((att.mime_type, bytes))),
            Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
        },
        Ok(None) => Ok(None),
        Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
    })
    .await;

    match decoded {
        Ok(Ok(Some((mime, bytes)))) => {
            (StatusCode::OK, [("content-type", mime)], bytes).into_response()
        }
        Ok(Ok(None)) => StatusCode::NOT_FOUND.into_response(),
        Ok(Err(code)) => code.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn ws_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    ws: WebSocketUpgrade,
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> impl IntoResponse {
    if !is_same_origin_ws(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(resp) = pin_error_response(check_pin(&state, addr.ip(), &headers, q.pin.as_deref())) {
        return resp;
    }
    ws.on_upgrade(move |socket| handle_ws(socket, state))
}

struct ClientGuard {
    runtime: Arc<CompanionRuntime>,
    app: AppHandle,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        let _ = self.runtime.connected_clients.try_update(
            Ordering::SeqCst,
            Ordering::SeqCst,
            |v| Some(v.saturating_sub(1)),
        );
        let _ = self
            .app
            .emit("companion-status-changed", get_status(&self.runtime));
    }
}

async fn handle_ws(socket: WebSocket, state: ServerState) {
    state
        .runtime
        .connected_clients
        .fetch_add(1, Ordering::SeqCst);
    let _ = state
        .app
        .emit("companion-status-changed", get_status(&state.runtime));

    let _guard = ClientGuard {
        runtime: state.runtime.clone(),
        app: state.app.clone(),
    };

    let (mut sender, mut receiver) = socket.split();
    let mut rx = state.runtime.broadcast_tx.subscribe();
    let mut shutdown_rx = state.shutdown_tx.subscribe();

    // Send initial hello payload
    if sender
        .send(Message::Text(
            serde_json::json!({ "type": "connected" }).to_string().into(),
        ))
        .await
        .is_err()
    {
        return;
    }

    let mut ping_interval = tokio::time::interval(Duration::from_secs(20));
    ping_interval.tick().await; // consume immediate first tick

    loop {
        tokio::select! {
            _ = shutdown_rx.recv() => {
                let _ = sender.send(Message::Close(None)).await;
                break;
            }
            _ = ping_interval.tick() => {
                if sender.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
            recv_evt = rx.recv() => {
                match recv_evt {
                    Ok(evt) => {
                        if let Ok(json) = serde_json::to_string(&evt) {
                            if sender.send(Message::Text(json.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        // Recover gracefully instead of silently killing live sync!
                        if let Ok(json) = serde_json::to_string(&CompanionBroadcastEvent::ConversationsUpdated) {
                            if sender.send(Message::Text(json.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(Message::Ping(payload))) => {
                        if sender.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(_)) => {}
                }
            }
        }
    }
}
