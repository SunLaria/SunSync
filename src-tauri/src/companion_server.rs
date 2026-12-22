use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        ConnectInfo, DefaultBodyLimit, Path, Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD}, Engine as _};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast;
use tower_http::services::{ServeDir, ServeFile};

use crate::constants::{
    COMPANION_AI_MAX_REQ_PER_MIN, COMPANION_MAX_BODY_BYTES, COMPANION_MAX_WS_CLIENTS,
    COMPANION_NETWORK_POLL_SECS, COMPANION_PAIRING_TTL_SECS, COMPANION_PIN_MAX_FAILURES_PER_MIN,
    COMPANION_RATE_LIMIT_MAX_TRACKED_IPS, COMPANION_SESSION_TTL_SECS,
};
use crate::db::{CompanionSessionRecord, Database};
use crate::diagnostics;
use crate::state::{
    CompanionBroadcastEvent, CompanionRuntime, PendingPairingCode, SessionControlEvent,
};

#[derive(Clone)]
struct ServerState {
    db: Arc<Database>,
    runtime: Arc<CompanionRuntime>,
    app: AppHandle,
    shutdown_tx: broadcast::Sender<()>,
    pair_failures: Arc<Mutex<HashMap<IpAddr, (u32, Instant)>>>,
    ai_rate_limits: Arc<Mutex<HashMap<IpAddr, (u32, Instant)>>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionStatus {
    pub running: bool,
    pub port: u16,
    pub lan_ip: String,
    /// Base URL without credentials (safe to display / bookmark)
    pub url: String,
    /// Stable address by computer name (`http://<name>.local:<port>`): it does not change with the
    /// Wi-Fi network, so a phone that opens it keeps its saved pairing across networks
    pub local_url: Option<String>,
    /// Short-lived single-use QR pairing URL (`/?pair=<code>`) — expires in 5 min & burned on first scan
    pub pairing_url: String,
    /// Short-lived 6-digit single-use code for manual entry (e.g., iOS Home Screen PWA)
    pub pairing_code: Option<String>,
    pub pairing_expires_at: Option<i64>,
    pub connected_clients: usize,
    pub paired_devices_count: usize,
    pub pin_enabled: bool,
    pub pin: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WsQuery {
    session: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequestBody {
    pairing_code: Option<String>,
    pin: Option<String>,
    device_label: Option<String>,
    /// The phone's own random id (kept in its browser), so pairing again replaces its old entry
    device_id: Option<String>,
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PcDisplayBody {
    open_on_pc: bool,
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

pub fn hash_session_token(raw_token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw_token.as_bytes());
    URL_SAFE_NO_PAD.encode(hasher.finalize())
}

fn generate_crypto_token(byte_len: usize) -> String {
    let mut bytes = vec![0u8; byte_len];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Generates a fresh cryptographically random, short-lived, single-use pairing code
/// (both full-entropy QR token and a 6-digit human-typeable code for iOS Home Screen PWAs).
pub fn mint_pairing_code(runtime: &CompanionRuntime) -> PendingPairingCode {
    let code = generate_crypto_token(18);
    let mut num_bytes = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut num_bytes);
    let short_num = u32::from_le_bytes(num_bytes) % 1_000_000;
    let short_code = format!("{short_num:06}");
    let expires_at = Utc::now().timestamp_millis() + COMPANION_PAIRING_TTL_SECS * 1000;
    let pending = PendingPairingCode {
        code,
        short_code,
        expires_at,
    };
    *runtime
        .pairing_code
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(pending.clone());
    pending
}

/// Ensures there is a valid (non-expired) pairing code ready for QR rendering.
fn ensure_pairing_code(runtime: &CompanionRuntime) -> PendingPairingCode {
    let now = Utc::now().timestamp_millis();
    {
        let guard = runtime
            .pairing_code
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.as_ref() {
            if existing.expires_at > now + 15_000 {
                return existing.clone();
            }
        }
    }
    mint_pairing_code(runtime)
}

/// Consumes a single-use pairing code (either full QR token or 6-digit manual code) if valid and unexpired.
fn consume_pairing_code(runtime: &CompanionRuntime, candidate: &str) -> bool {
    let now = Utc::now().timestamp_millis();
    let trimmed = candidate.trim();
    let compact: String = trimmed
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    let mut guard = runtime
        .pairing_code
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(pending) = guard.as_ref() {
        let matches_qr = constant_time_eq(trimmed, &pending.code);
        let matches_short = !compact.is_empty() && constant_time_eq(&compact, &pending.short_code);
        if pending.expires_at > now && (matches_qr || matches_short) {
            *guard = None; // Single-use: burn immediately!
            return true;
        }
    }
    false
}

fn check_rate_limit(
    map_mutex: &Mutex<HashMap<IpAddr, (u32, Instant)>>,
    ip: IpAddr,
    max_per_min: u32,
    increment: bool,
) -> bool {
    let mut map = map_mutex.lock().unwrap_or_else(|e| e.into_inner());
    if map.len() > COMPANION_RATE_LIMIT_MAX_TRACKED_IPS {
        map.retain(|_, (_, start)| start.elapsed() < Duration::from_secs(60));
    }
    if let Some((count, start)) = map.get_mut(&ip) {
        if start.elapsed() >= Duration::from_secs(60) {
            *count = if increment { 1 } else { 0 };
            *start = Instant::now();
            return true;
        }
        if *count >= max_per_min {
            return false;
        }
        if increment {
            *count = count.saturating_add(1);
        }
        return true;
    }
    if increment {
        map.insert(ip, (1, Instant::now()));
    }
    true
}

fn extract_session_token(headers: &HeaderMap, ws_query_token: Option<&str>) -> Option<String> {
    if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if let Some(token) = auth.strip_prefix("Bearer ").map(str::trim) {
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
    }
    if let Some(h) = headers
        .get("x-companion-session")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
    {
        if !h.is_empty() {
            return Some(h.to_string());
        }
    }
    ws_query_token
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

async fn authenticate_session(
    state: &ServerState,
    headers: &HeaderMap,
    ws_query_token: Option<&str>,
) -> Option<String> {
    let raw = extract_session_token(headers, ws_query_token)?;
    let hash = hash_session_token(&raw);
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.validate_companion_session(&hash))
        .await
        .ok()
        .and_then(|r| r.ok())
        .flatten()
}

fn is_valid_host_and_origin(headers: &HeaderMap, expected_port: u16) -> bool {
    let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    // Guard against DNS rebinding: Host must be localhost, 127.0.0.1, ::1, or a private LAN IP literal on our port
    let host_no_port = if let Some(rest) = host.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host.split(':').next().unwrap_or("")
    };
    let host_ok = host_no_port.eq_ignore_ascii_case("localhost")
        || machine_local_name().is_some_and(|n| host_no_port.eq_ignore_ascii_case(&n))
        || host_no_port
            .parse::<IpAddr>()
            .map(|ip| match ip {
                IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
                IpAddr::V6(v6) => v6.is_loopback(),
            })
            .unwrap_or(false);
    if !host_ok {
        return false;
    }

    // If Origin header is present (browsers), require exact same authority as Host
    if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) {
        let Ok(parsed) = url::Url::parse(origin) else {
            return false;
        };
        let Some(origin_host) = parsed.host_str() else {
            return false;
        };
        let origin_port = parsed.port().unwrap_or(expected_port);
        let origin_authority = format!("{origin_host}:{origin_port}");
        if !origin_authority.eq_ignore_ascii_case(host) && !origin_host.eq_ignore_ascii_case(host) {
            return false;
        }
    }
    true
}

fn derive_device_label(headers: &HeaderMap, explicit: Option<&str>) -> String {
    if let Some(lbl) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return lbl.chars().take(48).collect();
    }
    let ua = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    if ua.contains("iPhone") {
        "iPhone Companion".to_string()
    } else if ua.contains("iPad") {
        "iPad Companion".to_string()
    } else if ua.contains("Android") {
        "Android Companion".to_string()
    } else if ua.contains("Windows") {
        "Windows Browser".to_string()
    } else if ua.contains("Macintosh") {
        "Mac Browser".to_string()
    } else {
        "Mobile Companion".to_string()
    }
}

/// `<computer name>.local`, the multicast-DNS name phones can resolve on any network.
fn machine_local_name() -> Option<String> {
    let raw = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()?;
    let name = raw.trim().trim_end_matches(".local").to_ascii_lowercase();
    let valid = !name.is_empty()
        && name.len() <= 63
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    valid.then(|| format!("{name}.local"))
}

pub fn detect_lan_ip() -> String {
    local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string())
}

pub fn get_status(runtime: &CompanionRuntime, db: Option<&Database>) -> CompanionStatus {
    let running = runtime.running.load(Ordering::SeqCst);
    let port = *runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    let pin = runtime
        .pin
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .filter(|p| !p.is_empty());
    let connected_clients = runtime.connected_clients.load(Ordering::SeqCst);
    let paired_devices_count = db
        .and_then(|d| d.list_companion_sessions().ok())
        .map(|v| v.len())
        .unwrap_or(0);

    let lan_ip = detect_lan_ip();
    let base_url = format!("http://{lan_ip}:{port}");
    let (pairing_url, pairing_code, pairing_expires_at) = if running {
        let pending = ensure_pairing_code(runtime);
        // The QR points at the fixed name when there is one, so the phone keeps its saved pairing on any network
        let pair_base = machine_local_name()
            .map(|n| format!("http://{n}:{port}"))
            .unwrap_or_else(|| base_url.clone());
        let mut u = url::Url::parse(&format!("{pair_base}/"))
            .unwrap_or_else(|_| url::Url::parse("http://127.0.0.1/").unwrap());
        u.query_pairs_mut().append_pair("pair", &pending.code);
        (
            u.to_string(),
            Some(pending.short_code),
            Some(pending.expires_at),
        )
    } else {
        (base_url.clone(), None, None)
    };

    CompanionStatus {
        running,
        port,
        lan_ip,
        url: base_url,
        local_url: machine_local_name().map(|n| format!("http://{n}:{port}")),
        pairing_url,
        pairing_code,
        pairing_expires_at,
        connected_clients,
        paired_devices_count,
        pin_enabled: pin.is_some(),
        pin,
    }
}

async fn stop_server_locked(runtime: &CompanionRuntime, app: &AppHandle, db: Option<&Database>) {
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
    *runtime
        .pairing_code
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    let _ = app.emit("companion-status-changed", get_status(runtime, db));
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

    let clean_pin = pin.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    let pin_changed = {
        let prev_pin = runtime.pin.lock().unwrap_or_else(|e| e.into_inner()).clone();
        prev_pin != clean_pin
    };

    // Stop any existing server and wait for listener + WebSockets to close cleanly
    stop_server_locked(&runtime, &app, Some(&db)).await;

    // When authentication PIN changes, invalidate old sessions so stale devices must re-pair
    if pin_changed && clean_pin.is_some() {
        let _ = db.revoke_all_companion_sessions();
        let _ = runtime.session_ctrl_tx.send(SessionControlEvent::RevokeAll);
    }

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind Companion server on port {port}: {e}"))?;

    let lan_ip = detect_lan_ip();
    {
        *runtime.port.lock().unwrap_or_else(|e| e.into_inner()) = port;
        *runtime.pin.lock().unwrap_or_else(|e| e.into_inner()) = clean_pin;
        *runtime
            .last_lan_ip
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = lan_ip.clone();
    }
    mint_pairing_code(&runtime);

    let (shutdown_tx, _) = broadcast::channel::<()>(4);
    let mut serve_shutdown_rx = shutdown_tx.subscribe();

    let server_state = ServerState {
        db: db.clone(),
        runtime: runtime.clone(),
        app: app.clone(),
        shutdown_tx: shutdown_tx.clone(),
        pair_failures: Arc::new(Mutex::new(HashMap::new())),
        ai_rate_limits: Arc::new(Mutex::new(HashMap::new())),
    };

    let index_file = dist_dir.join("index.html");
    let static_service = ServeDir::new(&dist_dir).not_found_service(ServeFile::new(index_file));

    // Same-origin serving (no wildcard CORS) + 64KB body limit + mandatory session auth
    let router = Router::new()
        .route("/api/health", get(api_health))
        .route("/api/pair", post(api_pair))
        .route("/api/conversations", get(api_list_conversations))
        .route("/api/conversations/{id}/messages", get(api_get_messages))
        .route("/api/conversations/{id}/followup", post(api_send_followup))
        .route("/api/conversations/{id}/regenerate", post(api_regenerate))
        .route("/api/stop", post(api_stop_stream))
        .route(
            "/api/pc-display",
            get(api_get_pc_display).post(api_set_pc_display),
        )
        .route("/api/attachments/{id}", get(api_get_attachment))
        .route("/ws", get(ws_handler))
        .fallback_service(static_service)
        .layer(DefaultBodyLimit::max(COMPANION_MAX_BODY_BYTES))
        .with_state(server_state);

    let generation = runtime.generation.fetch_add(1, Ordering::SeqCst) + 1;
    {
        let mut guard = runtime.shutdown_tx.lock().await;
        *guard = Some(shutdown_tx);
    }
    runtime.running.store(true, Ordering::SeqCst);
    diagnostics::record(
        "info",
        "companion",
        format!("Companion server started on port {port} (LAN IP: {lan_ip})"),
    );

    let rt_clone = runtime.clone();
    let app_clone = app.clone();
    let db_clone = db.clone();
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
            let _ = app_clone.emit("companion-status-changed", get_status(&rt_clone, Some(&db_clone)));
        }
    });

    {
        let mut guard = runtime.server_task.lock().await;
        *guard = Some(task);
    }

    let status = get_status(&runtime, Some(&db));
    let _ = app.emit("companion-status-changed", &status);
    Ok(status)
}

pub async fn stop_server(runtime: &CompanionRuntime, app: &AppHandle, db: Option<&Database>) {
    let _lifecycle = runtime.lifecycle_lock.lock().await;
    stop_server_locked(runtime, app, db).await;
    diagnostics::record("info", "companion", "Companion server stopped");
}

/// Re-detects the LAN IP (the server keeps running: it listens on every interface) and mints a fresh QR pairing code.
pub async fn refresh_network_and_qr(
    app: AppHandle,
    db: Arc<Database>,
    runtime: Arc<CompanionRuntime>,
    _dist_dir: PathBuf,
) -> Result<CompanionStatus, String> {
    if !runtime.running.load(Ordering::SeqCst) {
        return Ok(get_status(&runtime, Some(&db)));
    }
    let current_ip = detect_lan_ip();
    let prev_ip = runtime
        .last_lan_ip
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if current_ip != prev_ip && current_ip != "127.0.0.1" {
        *runtime
            .last_lan_ip
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = current_ip;
    }

    mint_pairing_code(&runtime);
    let status = get_status(&runtime, Some(&db));
    let _ = app.emit("companion-status-changed", &status);
    Ok(status)
}

/// Lightweight background task that monitors Wi-Fi / LAN IP changes every few seconds while Companion
/// is running and pushes the new address + a fresh QR code on a network switch (without restarting).
pub fn spawn_network_watcher(
    app: AppHandle,
    db: Arc<Database>,
    runtime: Arc<CompanionRuntime>,
    _dist_dir: PathBuf,
) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(COMPANION_NETWORK_POLL_SECS));
        interval.tick().await;
        loop {
            interval.tick().await;
            if !runtime.running.load(Ordering::SeqCst) {
                continue;
            }
            let current_ip = detect_lan_ip();
            let prev_ip = runtime
                .last_lan_ip
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            // The server listens on every interface, so a network switch needs no restart (a restart
            // would drop every connected phone). Just refresh the address and the QR code.
            // A momentary loopback reading means the adapter is mid-switch: wait for the real address.
            if !prev_ip.is_empty() && current_ip != prev_ip && current_ip != "127.0.0.1" {
                diagnostics::record(
                    "info",
                    "companion.network",
                    format!("Network switch ({prev_ip} -> {current_ip}); address and QR refreshed, server kept running"),
                );
                *runtime
                    .last_lan_ip
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = current_ip;
                mint_pairing_code(&runtime);
                let _ = app.emit("companion-status-changed", get_status(&runtime, Some(&db)));
            }
        }
    });
}

pub fn revoke_session(
    db: &Database,
    runtime: &CompanionRuntime,
    app: &AppHandle,
    session_id: &str,
) -> Result<bool, String> {
    let ok = db.revoke_companion_session(session_id)?;
    if ok {
        let _ = runtime
            .session_ctrl_tx
            .send(SessionControlEvent::RevokeSessionId(session_id.to_string()));
        let _ = app.emit("companion-status-changed", get_status(runtime, Some(db)));
    }
    Ok(ok)
}

pub fn revoke_all_sessions(
    db: &Database,
    runtime: &CompanionRuntime,
    app: &AppHandle,
) -> Result<usize, String> {
    let count = db.revoke_all_companion_sessions()?;
    let _ = runtime.session_ctrl_tx.send(SessionControlEvent::RevokeAll);
    let _ = app.emit("companion-status-changed", get_status(runtime, Some(db)));
    Ok(count)
}

pub fn list_sessions(db: &Database) -> Result<Vec<CompanionSessionRecord>, String> {
    db.list_companion_sessions()
}

// ============================================================================
// HTTP & WebSocket Handlers
// ============================================================================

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
        "requiresPairing": true,
        "requiresPin": requires_pin
    }))
}

async fn api_pair(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<PairRequestBody>,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error": "Invalid Host or Origin"})),
        )
            .into_response();
    }

    if !check_rate_limit(
        &state.pair_failures,
        addr.ip(),
        COMPANION_PIN_MAX_FAILURES_PER_MIN,
        false,
    ) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(serde_json::json!({"error": "Too many failed pairing attempts. Wait 1 minute."})),
        )
            .into_response();
    }

    let paired_by_code = body
        .pairing_code
        .as_deref()
        .is_some_and(|c| consume_pairing_code(&state.runtime, c));

    let paired_by_pin = if paired_by_code {
        false
    } else {
        let configured_pin = state
            .runtime
            .pin
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .filter(|p| !p.trim().is_empty());
        match (configured_pin, body.pin.as_deref()) {
            (Some(expected), Some(candidate)) => constant_time_eq(candidate.trim(), &expected),
            _ => false,
        }
    };

    if !paired_by_code && !paired_by_pin {
        check_rate_limit(
            &state.pair_failures,
            addr.ip(),
            COMPANION_PIN_MAX_FAILURES_PER_MIN,
            true,
        );
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Invalid or expired pairing code / PIN"})),
        )
            .into_response();
    }

    // Mint a new high-entropy revocable session token (stored as SHA-256 hash in SQLite)
    let raw_token = generate_crypto_token(32);
    let token_hash = hash_session_token(&raw_token);
    let label = derive_device_label(&headers, body.device_label.as_deref());
    let device_id = body
        .device_id
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty() && d.len() <= 64 && d.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .map(str::to_string);
    let db = state.db.clone();
    let created = tokio::task::spawn_blocking(move || {
        db.create_companion_session(&token_hash, &label, device_id.as_deref(), COMPANION_SESSION_TTL_SECS)
    })
    .await;

    match created {
        Ok(Ok((sess, replaced))) => {
            for old in replaced {
                let _ = state.runtime.session_ctrl_tx.send(SessionControlEvent::RevokeSessionId(old));
            }
            // Immediately rotate a fresh single-use pairing code for any next device
            mint_pairing_code(&state.runtime);
            let _ = state
                .app
                .emit("companion-status-changed", get_status(&state.runtime, Some(&state.db)));
            (
                StatusCode::OK,
                Json(serde_json::json!({
                    "sessionToken": raw_token,
                    "sessionId": sess.id,
                    "deviceLabel": sess.device_label,
                    "expiresAt": sess.expires_at,
                })),
            )
                .into_response()
        }
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": "Failed creating paired session"})),
        )
            .into_response(),
    }
}

async fn api_list_conversations(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if authenticate_session(&state, &headers, None).await.is_none() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Device pairing required"})),
        )
            .into_response();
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
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if authenticate_session(&state, &headers, None).await.is_none() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Device pairing required"})),
        )
            .into_response();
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
    Json(body): Json<FollowUpBody>,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if authenticate_session(&state, &headers, None).await.is_none() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Device pairing required"})),
        )
            .into_response();
    }
    if !check_rate_limit(
        &state.ai_rate_limits,
        addr.ip(),
        COMPANION_AI_MAX_REQ_PER_MIN,
        true,
    ) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(serde_json::json!({"error": "Rate limit exceeded for AI follow-up requests"})),
        )
            .into_response();
    }
    if body.prompt.trim().is_empty() || body.prompt.len() > 16_000 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "Prompt must be between 1 and 16000 bytes"})),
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
    Json(body): Json<RegenerateBody>,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if authenticate_session(&state, &headers, None).await.is_none() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Device pairing required"})),
        )
            .into_response();
    }
    if !check_rate_limit(
        &state.ai_rate_limits,
        addr.ip(),
        COMPANION_AI_MAX_REQ_PER_MIN,
        true,
    ) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(serde_json::json!({"error": "Rate limit exceeded for regeneration requests"})),
        )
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

async fn api_stop_stream(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if authenticate_session(&state, &headers, None).await.is_none() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Device pairing required"})),
        )
            .into_response();
    }
    let _ = state.app.emit("companion-stop-request", ());
    (StatusCode::ACCEPTED, Json(serde_json::json!({"stopped": true}))).into_response()
}

/// Whether answers also open the chat on the PC while a phone is connected.
async fn api_get_pc_display(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if authenticate_session(&state, &headers, None).await.is_none() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Device pairing required"})),
        )
            .into_response();
    }
    let db = state.db.clone();
    let behavior = tokio::task::spawn_blocking(move || db.get_setting("companion_pc_behavior"))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();
    let open_on_pc = behavior.as_deref() != Some("companion_only");
    (
        StatusCode::OK,
        Json(serde_json::json!({"openOnPc": open_on_pc})),
    )
        .into_response()
}

/// The PC app owns its settings: it saves the choice and broadcasts it back to every phone.
async fn api_set_pc_display(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<PcDisplayBody>,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if authenticate_session(&state, &headers, None).await.is_none() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Device pairing required"})),
        )
            .into_response();
    }
    let _ = state
        .app
        .emit("companion-pc-display-request", body.open_on_pc);
    (
        StatusCode::ACCEPTED,
        Json(serde_json::json!({"openOnPc": body.open_on_pc})),
    )
        .into_response()
}

async fn api_get_attachment(
    State(state): State<ServerState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if authenticate_session(&state, &headers, None).await.is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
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
    ws: WebSocketUpgrade,
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(q): Query<WsQuery>,
) -> impl IntoResponse {
    let port = *state.runtime.port.lock().unwrap_or_else(|e| e.into_inner());
    if !is_valid_host_and_origin(&headers, port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(session_id) = authenticate_session(&state, &headers, q.session.as_deref()).await
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if state.runtime.connected_clients.load(Ordering::SeqCst) >= COMPANION_MAX_WS_CLIENTS {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    ws.on_upgrade(move |socket| handle_ws(socket, state, session_id))
}

struct ClientGuard {
    runtime: Arc<CompanionRuntime>,
    db: Arc<Database>,
    app: AppHandle,
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        let _ = self.runtime.connected_clients.try_update(
            Ordering::SeqCst,
            Ordering::SeqCst,
            |v| Some(v.saturating_sub(1)),
        );
        let _ = self.app.emit(
            "companion-status-changed",
            get_status(&self.runtime, Some(&self.db)),
        );
    }
}

async fn handle_ws(socket: WebSocket, state: ServerState, session_id: String) {
    state
        .runtime
        .connected_clients
        .fetch_add(1, Ordering::SeqCst);
    let _ = state.app.emit(
        "companion-status-changed",
        get_status(&state.runtime, Some(&state.db)),
    );

    let _guard = ClientGuard {
        runtime: state.runtime.clone(),
        db: state.db.clone(),
        app: state.app.clone(),
    };

    let (mut sender, mut receiver) = socket.split();
    let mut rx = state.runtime.broadcast_tx.subscribe();
    let mut shutdown_rx = state.shutdown_tx.subscribe();
    let mut ctrl_rx = state.runtime.session_ctrl_tx.subscribe();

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
    ping_interval.tick().await;

    loop {
        tokio::select! {
            _ = shutdown_rx.recv() => {
                let _ = sender.send(Message::Close(None)).await;
                break;
            }
            ctrl = ctrl_rx.recv() => {
                match ctrl {
                    Ok(SessionControlEvent::RevokeAll) => {
                        let _ = sender.send(Message::Close(None)).await;
                        break;
                    }
                    Ok(SessionControlEvent::RevokeSessionId(revoked_id)) if revoked_id == session_id => {
                        let _ = sender.send(Message::Close(None)).await;
                        break;
                    }
                    _ => {}
                }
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use std::net::Ipv4Addr;

    #[test]
    fn pairing_code_is_single_use_and_high_entropy() {
        let rt = CompanionRuntime::new();
        let pending = mint_pairing_code(&rt);
        assert!(pending.code.len() >= 20);
        assert_eq!(pending.short_code.len(), 6);
        assert!(pending.short_code.chars().all(|c| c.is_ascii_digit()));
        // First consumption via QR code succeeds
        assert!(consume_pairing_code(&rt, &pending.code));
        // Second consumption MUST fail (single-use)
        assert!(!consume_pairing_code(&rt, &pending.code));
        assert!(!consume_pairing_code(&rt, &pending.short_code));

        // Fresh mint: consumption via formatted 6-digit manual code ("123 456") succeeds once
        let pending2 = mint_pairing_code(&rt);
        let spaced = format!("{} {}", &pending2.short_code[..3], &pending2.short_code[3..]);
        assert!(consume_pairing_code(&rt, &spaced));
        assert!(!consume_pairing_code(&rt, &pending2.short_code));
    }

    #[test]
    fn rate_limiter_blocks_after_threshold() {
        let map = Mutex::new(HashMap::new());
        let ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50));
        for _ in 0..5 {
            assert!(check_rate_limit(&map, ip, 5, true));
        }
        assert!(!check_rate_limit(&map, ip, 5, true));
    }

    #[test]
    fn host_and_origin_validation_blocks_dns_rebinding_and_cross_origin() {
        let mut ok_headers = HeaderMap::new();
        ok_headers.insert("host", HeaderValue::from_static("192.168.1.10:17842"));
        ok_headers.insert("origin", HeaderValue::from_static("http://192.168.1.10:17842"));
        assert!(is_valid_host_and_origin(&ok_headers, 17842));

        // Cross-origin evil website
        let mut xss_headers = HeaderMap::new();
        xss_headers.insert("host", HeaderValue::from_static("127.0.0.1:17842"));
        xss_headers.insert("origin", HeaderValue::from_static("https://evil.example.com"));
        assert!(!is_valid_host_and_origin(&xss_headers, 17842));

        // DNS rebinding via arbitrary domain
        let mut rebind_headers = HeaderMap::new();
        rebind_headers.insert("host", HeaderValue::from_static("attacker.com:17842"));
        assert!(!is_valid_host_and_origin(&rebind_headers, 17842));
    }
}
