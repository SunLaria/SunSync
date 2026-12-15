use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize};
use std::sync::{Arc, Mutex};
use tokio::sync::{broadcast, Mutex as AsyncMutex, oneshot};
use tokio::task::JoinHandle;

use crate::capture::CapturedVirtualScreen;
use crate::db::Database;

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

pub struct CompanionRuntime {
    pub running: AtomicBool,
    pub generation: AtomicU64,
    pub port: Mutex<u16>,
    pub pin: Mutex<Option<String>>,
    pub connected_clients: Arc<AtomicUsize>,
    pub lifecycle_lock: AsyncMutex<()>,
    pub shutdown_tx: AsyncMutex<Option<broadcast::Sender<()>>>,
    pub server_task: AsyncMutex<Option<JoinHandle<()>>>,
    pub broadcast_tx: broadcast::Sender<CompanionBroadcastEvent>,
}

impl CompanionRuntime {
    pub fn new() -> Self {
        let (broadcast_tx, _) = broadcast::channel(1024);
        Self {
            running: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            port: Mutex::new(17842),
            pin: Mutex::new(None),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            lifecycle_lock: AsyncMutex::new(()),
            shutdown_tx: AsyncMutex::new(None),
            server_task: AsyncMutex::new(None),
            broadcast_tx,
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
    /// Active AI HTTP stream cancellation handles keyed by request_id.
    pub stream_cancels: Mutex<HashMap<String, oneshot::Sender<()>>>,
    /// Companion LAN server runtime & WebSocket broadcaster.
    pub companion: Arc<CompanionRuntime>,
}
