use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

use crate::db::Database;
use crate::state::CompanionRuntime;

#[derive(Clone)]
struct ServerState {
    db: Arc<Database>,
    runtime: Arc<CompanionRuntime>,
    app: AppHandle,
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

fn check_pin(runtime: &CompanionRuntime, headers: &HeaderMap, query_pin: Option<&str>) -> bool {
    let required = runtime.pin.lock().ok().and_then(|g| g.clone());
    match required {
        None => true,
        Some(expected) if expected.trim().is_empty() => true,
        Some(expected) => {
            if let Some(q) = query_pin {
                if q == expected {
                    return true;
                }
            }
            if let Some(h) = headers.get("x-companion-pin").and_then(|v| v.to_str().ok()) {
                if h == expected {
                    return true;
                }
            }
            false
        }
    }
}

pub fn detect_lan_ip() -> String {
    local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

pub fn get_status(runtime: &CompanionRuntime) -> CompanionStatus {
    let running = runtime.running.load(Ordering::SeqCst);
    let port = *runtime.port.lock().unwrap();
    let pin = runtime.pin.lock().unwrap().clone().filter(|p| !p.is_empty());
    let connected_clients = runtime.connected_clients.load(Ordering::SeqCst);
    let lan_ip = detect_lan_ip();
    let url = match &pin {
        Some(p) => format!("http://{lan_ip}:{port}/?pin={p}"),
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

pub async fn start_server(
    app: AppHandle,
    db: Arc<Database>,
    runtime: Arc<CompanionRuntime>,
    dist_dir: PathBuf,
    port: u16,
    pin: Option<String>,
) -> Result<CompanionStatus, String> {
    // Stop existing server if already running
    stop_server(&runtime, &app).await;

    {
        *runtime.port.lock().unwrap() = port;
        *runtime.pin.lock().unwrap() = pin.filter(|p| !p.trim().is_empty());
    }

    let server_state = ServerState {
        db,
        runtime: runtime.clone(),
        app: app.clone(),
    };

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let index_file = dist_dir.join("index.html");
    let static_service = ServeDir::new(&dist_dir).not_found_service(ServeFile::new(index_file));

    let router = Router::new()
        .route("/api/health", get(api_health))
        .route("/api/conversations", get(api_list_conversations))
        .route("/api/conversations/{id}/messages", get(api_get_messages))
        .route("/api/conversations/{id}/followup", post(api_send_followup))
        .route("/api/conversations/{id}/regenerate", post(api_regenerate))
        .route("/api/attachments/{id}", get(api_get_attachment))
        .route("/ws", get(ws_handler))
        .fallback_service(static_service)
        .layer(cors)
        .with_state(server_state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind Companion server on port {port}: {e}"))?;

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    {
        let mut guard = runtime.shutdown_tx.lock().await;
        *guard = Some(shutdown_tx);
    }
    runtime.running.store(true, Ordering::SeqCst);

    let rt_clone = runtime.clone();
    let app_clone = app.clone();
    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await;
        rt_clone.running.store(false, Ordering::SeqCst);
        rt_clone.connected_clients.store(0, Ordering::SeqCst);
        let _ = app_clone.emit("companion-status-changed", get_status(&rt_clone));
    });

    let status = get_status(&runtime);
    let _ = app.emit("companion-status-changed", &status);
    Ok(status)
}

pub async fn stop_server(runtime: &CompanionRuntime, app: &AppHandle) {
    let tx = {
        let mut guard = runtime.shutdown_tx.lock().await;
        guard.take()
    };
    if let Some(tx) = tx {
        let _ = tx.send(());
    }
    runtime.running.store(false, Ordering::SeqCst);
    runtime.connected_clients.store(0, Ordering::SeqCst);
    let _ = app.emit("companion-status-changed", get_status(runtime));
}

async fn api_health(State(state): State<ServerState>) -> impl IntoResponse {
    let requires_pin = state
        .runtime
        .pin
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .map(|p| !p.is_empty())
        .unwrap_or(false);
    Json(serde_json::json!({
        "ok": true,
        "app": "SunSync",
        "requiresPin": requires_pin
    }))
}

async fn api_list_conversations(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> impl IntoResponse {
    if !check_pin(&state.runtime, &headers, q.pin.as_deref()) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "Invalid PIN"})))
            .into_response();
    }
    match state.db.list_conversations(100) {
        Ok(list) => (StatusCode::OK, Json(list)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e})),
        )
            .into_response(),
    }
}

async fn api_get_messages(
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> impl IntoResponse {
    if !check_pin(&state.runtime, &headers, q.pin.as_deref()) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "Invalid PIN"})))
            .into_response();
    }
    match state.db.get_messages(&id) {
        Ok(msgs) => (StatusCode::OK, Json(msgs)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e})),
        )
            .into_response(),
    }
}

async fn api_send_followup(
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<FollowUpBody>,
) -> impl IntoResponse {
    if !check_pin(&state.runtime, &headers, q.pin.as_deref()) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "Invalid PIN"})))
            .into_response();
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
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<RegenerateBody>,
) -> impl IntoResponse {
    if !check_pin(&state.runtime, &headers, q.pin.as_deref()) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({"error": "Invalid PIN"})))
            .into_response();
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
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> impl IntoResponse {
    if !check_pin(&state.runtime, &headers, q.pin.as_deref()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match state.db.get_attachment(&id) {
        Ok(Some(att)) => match BASE64.decode(&att.data_base64) {
            Ok(bytes) => (
                StatusCode::OK,
                [("content-type", att.mime_type.as_str())],
                bytes,
            )
                .into_response(),
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        },
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> impl IntoResponse {
    if !check_pin(&state.runtime, &headers, q.pin.as_deref()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ws.on_upgrade(move |socket| handle_ws(socket, state))
}

struct ClientGuard {
    runtime: Arc<CompanionRuntime>,
    app: AppHandle,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.runtime.connected_clients.fetch_sub(1, Ordering::SeqCst);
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

    // Send initial hello payload
    let _ = sender
        .send(Message::Text(
            serde_json::json!({ "type": "connected" }).to_string().into(),
        ))
        .await;

    let send_task = tokio::spawn(async move {
        while let Ok(evt) = rx.recv().await {
            if let Ok(json) = serde_json::to_string(&evt) {
                if sender.send(Message::Text(json.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        if matches!(msg, Message::Close(_)) {
            break;
        }
    }

    send_task.abort();
}
