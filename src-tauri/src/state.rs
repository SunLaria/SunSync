use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize};
use std::sync::{Arc, Mutex};
use tokio::sync::{broadcast, Mutex as AsyncMutex, oneshot};
use tokio::task::JoinHandle;

use crate::capture::CapturedVirtualScreen;
use crate::db::Database;
use std::sync::Arc as StdArc;
use tiny_http::Server as TinyHttpServer;

/// Live events pushed over WebSocket to all connected Companion clients.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CompanionBroadcastEvent {
    ConversationsUpdated,
    ConversationChanged {
        conversation_id: String,
    },
    MessageAdded {
        conversation_id: String,
        message: crate::db::MessageRecord,
    },
    StreamStart {
        conversation_id: String,
        message_id: String,
    },
    StreamDelta {
        conversation_id: String,
        message_id: String,
        delta: String,
    },
    StreamEnd {
        conversation_id: String,
        message_id: String,
        content: String,
        error: Option<String>,
    },
    SettingsSync {
        open_pc_when_companion_active: String,
    },
}

/// Short-lived, single-use pairing code exchanged via `POST /api/pair` for a revocable session token.
#[derive(Debug, Clone)]
pub struct PendingPairingCode {
    pub code: String,
    /// Human-typeable 6-digit single-use code (ideal for iOS Home Screen PWAs that can't scan QR directly).
    pub short_code: String,
    pub expires_at: i64,
}

/// Control notifications sent to active WebSocket sessions (e.g., revoke a specific device or all devices).
#[derive(Debug, Clone)]
pub enum SessionControlEvent {
    RevokeSessionId(String),
    RevokeAll,
}

pub struct CompanionRuntime {
    pub running: AtomicBool,
    pub generation: AtomicU64,
    pub port: Mutex<u16>,
    pub pin: Mutex<Option<String>>,
    pub last_lan_ip: Mutex<String>,
    pub pairing_code: Mutex<Option<PendingPairingCode>>,
    pub connected_clients: Arc<AtomicUsize>,
    pub lifecycle_lock: AsyncMutex<()>,
    pub shutdown_tx: AsyncMutex<Option<broadcast::Sender<()>>>,
    pub server_task: AsyncMutex<Option<JoinHandle<()>>>,
    pub broadcast_tx: broadcast::Sender<CompanionBroadcastEvent>,
    pub session_ctrl_tx: broadcast::Sender<SessionControlEvent>,
}

impl CompanionRuntime {
    pub fn new() -> Self {
        let (broadcast_tx, _) = broadcast::channel(1024);
        let (session_ctrl_tx, _) = broadcast::channel(32);
        Self {
            running: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            port: Mutex::new(crate::constants::COMPANION_DEFAULT_PORT),
            pin: Mutex::new(None),
            last_lan_ip: Mutex::new(String::new()),
            pairing_code: Mutex::new(None),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            lifecycle_lock: AsyncMutex::new(()),
            shutdown_tx: AsyncMutex::new(None),
            server_task: AsyncMutex::new(None),
            broadcast_tx,
            session_ctrl_tx,
        }
    }
}

pub struct AppState {
    pub db: Arc<Database>,
    pub data_dir: PathBuf,
    pub is_portable: bool,
    pub companion_dist_dir: PathBuf,
    pub http_client: reqwest::Client,
    /// Holds the most recent frozen virtual-screen capture while the Region Select overlay is active.
    pub pending_capture: Mutex<Option<CapturedVirtualScreen>>,
    /// Guards against overlapping region/full screen capture invocations.
    pub capture_in_progress: AtomicBool,
    /// Serializes concurrent Google OAuth token refreshes.
    pub oauth_refresh_lock: AsyncMutex<()>,
    /// Tracks active OAuth loopback HTTP servers by provider name so retries cancel prior listeners immediately.
    pub active_oauth_servers: Mutex<HashMap<String, StdArc<TinyHttpServer>>>,
    /// Active AI HTTP stream cancellation handles keyed by request_id.
    pub stream_cancels: Mutex<HashMap<String, oneshot::Sender<()>>>,
    /// Companion LAN server runtime & WebSocket broadcaster.
    pub companion: Arc<CompanionRuntime>,
}
