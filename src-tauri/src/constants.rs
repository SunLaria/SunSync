//! Centralized backend configuration constants, limits, and security policies.

pub const APP_NAME: &str = "SunSync";
pub const DB_FILENAME: &str = "sunsync.db";
pub const LEGACY_DB_FILENAME: &str = "studylens.db";
pub const DB_SCHEMA_VERSION: i64 = 2;
pub const DB_BACKUP_INTERVAL_SECS: u64 = 30 * 60;

/// Network & AI proxy limits
pub const HTTP_CONNECT_TIMEOUT_SECS: u64 = 6;
pub const HTTP_POOL_IDLE_TIMEOUT_SECS: u64 = 60;
pub const PROXY_DEFAULT_SIMPLE_TIMEOUT_MS: u64 = 15_000;
pub const PROXY_DEFAULT_STREAM_TTFB_MS: u64 = 60_000;
pub const PROXY_STREAM_IDLE_TIMEOUT_SECS: u64 = 16;
pub const PROXY_MAX_SIMPLE_RESPONSE_BYTES: usize = 10 * 1024 * 1024; // 10 MiB

/// Companion LAN server security & lifecycle limits
pub const COMPANION_DEFAULT_PORT: u16 = 17842;
pub const COMPANION_PAIRING_TTL_SECS: i64 = 300; // 5 minutes
pub const COMPANION_SESSION_TTL_SECS: i64 = 30 * 24 * 60 * 60; // 30 days
pub const COMPANION_MAX_BODY_BYTES: usize = 64 * 1024; // 64 KiB
pub const COMPANION_MAX_WS_CLIENTS: usize = 16;
pub const COMPANION_PIN_MAX_FAILURES_PER_MIN: u32 = 8;
pub const COMPANION_AI_MAX_REQ_PER_MIN: u32 = 12;
pub const COMPANION_RATE_LIMIT_MAX_TRACKED_IPS: usize = 256;
pub const COMPANION_NETWORK_POLL_SECS: u64 = 4;

/// OAuth limits
pub const OAUTH_CALLBACK_TIMEOUT_SECS: u64 = 180;
pub const OAUTH_HTTP_TIMEOUT_SECS: u64 = 15;

/// Diagnostics ring buffer capacity
pub const DIAGNOSTICS_MAX_ENTRIES: usize = 250;

/// Strict provider-to-host allowlist for `{{SECRET:<key>}}` substitution in `ai_proxy.rs`.
/// Credentials may ONLY be sent over HTTPS to their exact approved provider host.
pub fn approved_hosts_for_secret(secret_key: &str) -> Option<&'static [&'static str]> {
    match secret_key {
        "gemini_api_key" => Some(&["generativelanguage.googleapis.com"]),
        "openai_api_key" => Some(&["api.openai.com"]),
        "anthropic_api_key" => Some(&["api.anthropic.com"]),
        "openrouter_api_key" => Some(&["openrouter.ai"]),
        "deepseek_api_key" => Some(&["api.deepseek.com"]),
        _ => None,
    }
}

pub const GOOGLE_OAUTH_APPROVED_HOSTS: &[&str] = &["generativelanguage.googleapis.com"];
