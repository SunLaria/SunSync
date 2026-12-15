//! Local-first structured diagnostics with automatic secret/PII redaction.
//! Never stores API keys, OAuth tokens, pairing codes, screenshots, or chat content.

use chrono::Utc;
use serde::Serialize;
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::constants::{APP_NAME, DIAGNOSTICS_MAX_ENTRIES};

const MAX_LOG_FILE_BYTES: u64 = 256 * 1024; // 256 KiB rotating local log

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticEntry {
    pub timestamp: String,
    pub level: String,
    pub category: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticExport {
    pub app: String,
    pub version: String,
    pub os: String,
    pub arch: String,
    pub is_portable: bool,
    pub exported_at: String,
    pub db_integrity_ok: bool,
    pub entries: Vec<DiagnosticEntry>,
}

static LOG_BUFFER: OnceLock<Mutex<VecDeque<DiagnosticEntry>>> = OnceLock::new();
static LOG_FILE_PATH: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn buffer() -> &'static Mutex<VecDeque<DiagnosticEntry>> {
    LOG_BUFFER.get_or_init(|| Mutex::new(VecDeque::with_capacity(DIAGNOSTICS_MAX_ENTRIES)))
}

fn log_file_slot() -> &'static Mutex<Option<PathBuf>> {
    LOG_FILE_PATH.get_or_init(|| Mutex::new(None))
}

/// Configures the persistent rotating redacted log file at `<data_dir>/sunsync.log`.
pub fn init_log_file(data_dir: &Path) {
    let path = data_dir.join("sunsync.log");
    let mut slot = log_file_slot().lock().unwrap_or_else(|e| e.into_inner());
    *slot = Some(path);
}

fn append_to_disk(entry: &DiagnosticEntry) {
    let path_opt = log_file_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let Some(path) = path_opt else {
        return;
    };
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > MAX_LOG_FILE_BYTES {
            let backup = path.with_extension("log.old");
            let _ = fs::remove_file(&backup);
            let _ = fs::rename(&path, &backup);
        }
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(
            f,
            "[{}] [{}] [{}] {}",
            entry.timestamp, entry.level, entry.category, entry.message
        );
    }
}

/// Redacts common credential patterns (API keys, Bearer tokens, query keys, pairing codes, base64 blobs).
pub fn redact_sensitive(input: &str) -> String {
    let mut out = String::with_capacity(input.len().min(512));
    let truncated = if input.len() > 600 {
        // Safe char-boundary truncation for Hebrew/UTF-8 text
        let end = input
            .char_indices()
            .take_while(|(i, _)| *i < 600)
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        &input[..end]
    } else {
        input
    };

    for word in truncated.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        let lower = word.to_ascii_lowercase();
        if word.starts_with("AIza")
            || word.starts_with("sk-")
            || word.starts_with("GOCSPX-")
            || word.starts_with("ya29.")
            || lower.contains("key=")
            || lower.contains("token=")
            || lower.contains("pair=")
            || lower.contains("pin=")
            || lower.contains("session=")
            || lower.contains("authorization:")
            || lower.contains("data:image/")
            || (word.len() > 48 && word.chars().all(|c| c.is_ascii_alphanumeric() || "+/_-=".contains(c)))
        {
            out.push_str("[REDACTED]");
        } else {
            out.push_str(word);
        }
    }
    out
}

pub fn record(level: &str, category: &str, message: impl AsRef<str>) {
    let entry = DiagnosticEntry {
        timestamp: Utc::now().to_rfc3339(),
        level: level.to_string(),
        category: category.to_string(),
        message: redact_sensitive(message.as_ref()),
    };
    let mut guard = buffer().lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= DIAGNOSTICS_MAX_ENTRIES {
        guard.pop_front();
    }
    guard.push_back(entry.clone());
    drop(guard);
    append_to_disk(&entry);
}

pub fn build_export(is_portable: bool, db_integrity_ok: bool) -> DiagnosticExport {
    let entries = buffer()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .cloned()
        .collect();
    DiagnosticExport {
        app: APP_NAME.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        is_portable,
        exported_at: Utc::now().to_rfc3339(),
        db_integrity_ok,
        entries,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_api_keys_and_query_secrets() {
        let raw = "Failed calling https://api.example.com?key=AIzaSy123456789012345678901234567890 with sk-proj-abc1234567890 and pair=secretcode";
        let clean = redact_sensitive(raw);
        assert!(!clean.contains("AIzaSy"));
        assert!(!clean.contains("sk-proj-"));
        assert!(!clean.contains("secretcode"));
        assert!(clean.contains("[REDACTED]"));
    }

    #[test]
    fn handles_hebrew_utf8_truncation_safely() {
        let hebrew = "שלום ".repeat(200);
        let clean = redact_sensitive(&hebrew);
        assert!(!clean.is_empty());
    }
}
