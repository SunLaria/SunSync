use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationRecord {
    pub id: String,
    pub title: String,
    pub topic: String,
    pub summary: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub message_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRecord {
    pub id: String,
    pub mime_type: String,
    /// Base64-encoded compressed WebP/JPEG payload (stored efficiently in attachments table).
    pub data_base64: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRecord {
    pub id: String,
    pub conversation_id: String,
    pub role: String, // "user" | "assistant" | "system"
    pub content: String,
    pub model_used: Option<String>,
    pub provider_used: Option<String>,
    pub attachments: Vec<AttachmentRecord>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionSessionRecord {
    pub id: String,
    pub device_label: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub last_seen_at: i64,
}

pub struct Database {
    conn: Mutex<Connection>,
    /// Where the rolling backup is written (`None` for in-memory test databases).
    backup_path: Option<PathBuf>,
}

const SETTINGS_KEY: &str = "app_settings_v1";

fn settings_completed(json: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(json)
        .ok()
        .and_then(|v| v.get("onboardingCompleted").and_then(|b| b.as_bool()))
        .unwrap_or(false)
}

/// Detects Portable Mode:
/// If `portable.flag` exists next to the executable OR `--portable` CLI argument was passed,
/// stores SQLite DB and config inside `<exe_dir>/data/`.
/// Otherwise uses standard `%APPDATA%/com.sunsync.ai`.
pub fn resolve_data_dir(default_app_data_dir: PathBuf) -> (PathBuf, bool) {
    let cli_portable = std::env::args().any(|a| a == "--portable");
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let flag_path = exe_dir.join("portable.flag");
            if cli_portable || flag_path.exists() {
                let portable_data = exe_dir.join("data");
                let _ = std::fs::create_dir_all(&portable_data);
                return (portable_data, true);
            }
        }
    }
    let _ = std::fs::create_dir_all(&default_app_data_dir);
    (default_app_data_dir, false)
}

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub conversations: u32,
    pub messages: u32,
    pub skipped_conversations: u32,
    pub invalid: u32,
}

impl Database {
    /// Seamlessly migrates a legacy `studylens.db` (plus WAL/SHM sidecars) to `sunsync.db`
    /// without losing a single conversation, attachment, or setting.
    fn migrate_legacy_db_if_needed(data_dir: &Path) {
        let target = data_dir.join(crate::constants::DB_FILENAME);
        let legacy = data_dir.join(crate::constants::LEGACY_DB_FILENAME);
        if target.exists() || !legacy.exists() {
            return;
        }
        // Flush any uncommitted WAL frames into the main DB file before renaming.
        if let Ok(conn) = Connection::open(&legacy) {
            let _ = conn.busy_timeout(std::time::Duration::from_secs(3));
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
        if std::fs::rename(&legacy, &target).is_ok() {
            for suffix in ["-wal", "-shm"] {
                let legacy_sidecar = data_dir.join(format!(
                    "{}{}",
                    crate::constants::LEGACY_DB_FILENAME,
                    suffix
                ));
                if legacy_sidecar.exists() {
                    let is_empty = std::fs::metadata(&legacy_sidecar)
                        .map(|m| m.len() == 0)
                        .unwrap_or(false);
                    if is_empty {
                        let _ = std::fs::remove_file(&legacy_sidecar);
                    } else {
                        let target_sidecar = data_dir.join(format!(
                            "{}{}",
                            crate::constants::DB_FILENAME,
                            suffix
                        ));
                        let _ = std::fs::rename(&legacy_sidecar, &target_sidecar);
                    }
                }
            }
        }
    }

    pub fn open(data_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(data_dir)
            .map_err(|e| format!("Failed to create data directory: {e}"))?;
        Self::migrate_legacy_db_if_needed(data_dir);
        let db_path = data_dir.join(crate::constants::DB_FILENAME);
        let backup_path = db_path.with_extension("db.bak");
        Self::recover_if_damaged(&db_path, &backup_path);
        let mut conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open SQLite database: {e}"))?;
        let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
        Self::initialize_connection(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            backup_path: Some(backup_path),
        })
    }

    /// Restores the last good backup if the database is missing or unreadable.
    /// The damaged file is kept aside (never deleted).
    fn recover_if_damaged(db_path: &Path, backup_path: &Path) {
        if !backup_path.exists() {
            return;
        }
        if db_path.exists() {
            let healthy = match Connection::open(db_path) {
                Ok(conn) => {
                    let _ = conn.busy_timeout(std::time::Duration::from_secs(3));
                    match conn.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0)) {
                        Ok(result) => result == "ok",
                        // A locked database is busy, not damaged
                        Err(rusqlite::Error::SqliteFailure(err, _)) => {
                            !matches!(
                                err.code,
                                rusqlite::ErrorCode::DatabaseCorrupt
                                    | rusqlite::ErrorCode::NotADatabase
                            )
                        }
                        Err(_) => true,
                    }
                }
                Err(_) => true,
            };
            if healthy {
                return;
            }
            let stamp = Utc::now().format("%Y%m%d-%H%M%S");
            let aside = db_path.with_extension(format!("db.corrupt-{stamp}"));
            if std::fs::rename(db_path, aside).is_err() {
                return;
            }
        }
        for suffix in ["-wal", "-shm"] {
            let mut sidecar = db_path.as_os_str().to_owned();
            sidecar.push(suffix);
            let _ = std::fs::remove_file(PathBuf::from(sidecar));
        }
        if std::fs::copy(backup_path, db_path).is_ok() {
            crate::diagnostics::record("warn", "database", "restored database from backup");
        }
    }

    /// Writes a consistent snapshot next to the database, replacing the previous one atomically.
    pub fn backup(&self) -> Result<(), String> {
        let Some(target) = &self.backup_path else {
            return Ok(());
        };
        let tmp = target.with_extension("bak.tmp");
        let _ = std::fs::remove_file(&tmp);
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute("VACUUM INTO ?1", params![tmp.to_string_lossy()])
                .map_err(|e| format!("Database backup failed: {e}"))?;
        }
        std::fs::rename(&tmp, target).map_err(|e| format!("Database backup failed: {e}"))
    }

    pub fn checkpoint(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }

    /// True when `value` would replace fully configured settings with first-run defaults —
    /// only possible if the UI failed to load them, so the write must be refused.
    pub fn would_reset_completed_settings(&self, key: &str, value: &str) -> bool {
        key == SETTINGS_KEY
            && !settings_completed(value)
            && matches!(self.get_setting(key), Ok(Some(old)) if settings_completed(&old))
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let mut conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        Self::initialize_connection(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            backup_path: None,
        })
    }

    fn initialize_connection(conn: &mut Connection) -> Result<(), String> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = FULL;

            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at INTEGER NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Failed to configure SQLite pragmas: {e}"))?;

        let current_version: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        if current_version < 1 {
            let tx = conn
                .transaction()
                .map_err(|e| format!("Failed starting migration v1: {e}"))?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    topic TEXT NOT NULL DEFAULT 'כללי',
                    summary TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    model_used TEXT,
                    provider_used TEXT,
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS attachments (
                    id TEXT PRIMARY KEY,
                    message_id TEXT NOT NULL,
                    mime_type TEXT NOT NULL,
                    data_base64 TEXT NOT NULL,
                    width INTEGER NOT NULL DEFAULT 0,
                    height INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
                CREATE INDEX IF NOT EXISTS idx_attachments_msg ON attachments(message_id);
                CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at DESC);
                ",
            )
            .map_err(|e| format!("Migration v1 failed: {e}"))?;
            tx.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (1, ?1)",
                params![Utc::now().timestamp_millis()],
            )
            .map_err(|e| format!("Recording migration v1 failed: {e}"))?;
            tx.commit()
                .map_err(|e| format!("Commit migration v1 failed: {e}"))?;
        }

        if current_version < 2 {
            let tx = conn
                .transaction()
                .map_err(|e| format!("Failed starting migration v2: {e}"))?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS companion_sessions (
                    id TEXT PRIMARY KEY,
                    token_hash TEXT NOT NULL UNIQUE,
                    device_label TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL,
                    last_seen_at INTEGER NOT NULL,
                    revoked INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_companion_sessions_hash ON companion_sessions(token_hash);
                ",
            )
            .map_err(|e| format!("Migration v2 failed: {e}"))?;
            tx.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, ?1)",
                params![Utc::now().timestamp_millis()],
            )
            .map_err(|e| format!("Recording migration v2 failed: {e}"))?;
            tx.commit()
                .map_err(|e| format!("Commit migration v2 failed: {e}"))?;
        }

        if current_version < 3 {
            let tx = conn
                .transaction()
                .map_err(|e| format!("Failed starting migration v3: {e}"))?;
            // A phone's own id, so pairing the same phone again replaces its entry instead of adding one
            tx.execute_batch("ALTER TABLE companion_sessions ADD COLUMN device_id TEXT;")
                .map_err(|e| format!("Migration v3 failed: {e}"))?;
            tx.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (3, ?1)",
                params![Utc::now().timestamp_millis()],
            )
            .map_err(|e| format!("Recording migration v3 failed: {e}"))?;
            tx.commit()
                .map_err(|e| format!("Commit migration v3 failed: {e}"))?;
        }

        Ok(())
    }

    pub fn schema_version(&self) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    }

    pub fn check_integrity(&self) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let status: String = conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(status.eq_ignore_ascii_case("ok"))
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("Failed to read setting '{key}': {e}"))
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| format!("Failed to save setting '{key}': {e}"))?;
        Ok(())
    }

    pub fn list_conversations(&self, limit: usize) -> Result<Vec<ConversationRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.title, c.topic, c.summary, c.created_at, c.updated_at,
                        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) as msg_count
                 FROM conversations c
                 ORDER BY c.updated_at DESC
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![limit as i64], |row| {
                Ok(ConversationRecord {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    topic: row.get(2)?,
                    summary: row.get(3)?,
                    created_at: row.get(4)?,
                    updated_at: row.get(5)?,
                    message_count: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn create_conversation(
        &self,
        title: &str,
        topic: &str,
        summary: &str,
    ) -> Result<ConversationRecord, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        let id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO conversations (id, title, topic, summary, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, title, topic, summary, now, now],
        )
        .map_err(|e| e.to_string())?;

        Ok(ConversationRecord {
            id,
            title: title.to_string(),
            topic: topic.to_string(),
            summary: summary.to_string(),
            created_at: now,
            updated_at: now,
            message_count: 0,
        })
    }

    pub fn update_conversation(
        &self,
        id: &str,
        title: Option<&str>,
        topic: Option<&str>,
        summary: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        if let Some(t) = title {
            conn.execute(
                "UPDATE conversations SET title = ?1, updated_at = ?2 WHERE id = ?3",
                params![t, now, id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(tp) = topic {
            conn.execute(
                "UPDATE conversations SET topic = ?1, updated_at = ?2 WHERE id = ?3",
                params![tp, now, id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(s) = summary {
            conn.execute(
                "UPDATE conversations SET summary = ?1, updated_at = ?2 WHERE id = ?3",
                params![s, now, id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn delete_conversation(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM conversations WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn add_message(
        &self,
        conversation_id: &str,
        role: &str,
        content: &str,
        model_used: Option<&str>,
        provider_used: Option<&str>,
        attachments: &[AttachmentRecord],
    ) -> Result<MessageRecord, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        let msg_id = Uuid::new_v4().to_string();

        tx.execute(
            "INSERT INTO messages (id, conversation_id, role, content, model_used, provider_used, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![msg_id, conversation_id, role, content, model_used, provider_used, now],
        )
        .map_err(|e| e.to_string())?;

        let mut saved_attachments = Vec::with_capacity(attachments.len());
        for att in attachments {
            let att_id = if att.id.is_empty() {
                Uuid::new_v4().to_string()
            } else {
                att.id.clone()
            };
            tx.execute(
                "INSERT INTO attachments (id, message_id, mime_type, data_base64, width, height)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![att_id, msg_id, att.mime_type, att.data_base64, att.width, att.height],
            )
            .map_err(|e| e.to_string())?;
            saved_attachments.push(AttachmentRecord {
                id: att_id,
                mime_type: att.mime_type.clone(),
                data_base64: att.data_base64.clone(),
                width: att.width,
                height: att.height,
            });
        }

        tx.execute(
            "UPDATE conversations SET updated_at = ?1 WHERE id = ?2",
            params![now, conversation_id],
        )
        .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;

        Ok(MessageRecord {
            id: msg_id,
            conversation_id: conversation_id.to_string(),
            role: role.to_string(),
            content: content.to_string(),
            model_used: model_used.map(|s| s.to_string()),
            provider_used: provider_used.map(|s| s.to_string()),
            attachments: saved_attachments,
            created_at: now,
        })
    }

    pub fn update_message_content(&self, message_id: &str, content: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE messages SET content = ?1 WHERE id = ?2",
            params![content, message_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_messages(&self, conversation_id: &str) -> Result<Vec<MessageRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, conversation_id, role, content, model_used, provider_used, created_at
                 FROM messages
                 WHERE conversation_id = ?1
                 ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;

        let raw_msgs: Vec<MessageRecord> = stmt
            .query_map(params![conversation_id], |row| {
                Ok(MessageRecord {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    role: row.get(2)?,
                    content: row.get(3)?,
                    model_used: row.get(4)?,
                    provider_used: row.get(5)?,
                    attachments: Vec::new(),
                    created_at: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut att_stmt = conn
            .prepare(
                "SELECT id, mime_type, data_base64, width, height
                 FROM attachments
                 WHERE message_id = ?1",
            )
            .map_err(|e| e.to_string())?;

        let mut result = Vec::with_capacity(raw_msgs.len());
        for mut msg in raw_msgs {
            let atts: Vec<AttachmentRecord> = att_stmt
                .query_map(params![&msg.id], |row| {
                    Ok(AttachmentRecord {
                        id: row.get(0)?,
                        mime_type: row.get(1)?,
                        data_base64: row.get(2)?,
                        width: row.get(3)?,
                        height: row.get(4)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            msg.attachments = atts;
            result.push(msg);
        }

        Ok(result)
    }

    pub fn move_messages_to_new_conversation(
        &self,
        message_ids: &[String],
        new_title: &str,
        new_topic: &str,
    ) -> Result<ConversationRecord, String> {
        if message_ids.is_empty() {
            return Err("No message IDs provided to move".to_string());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        let new_id = Uuid::new_v4().to_string();

        tx.execute(
            "INSERT INTO conversations (id, title, topic, summary, created_at, updated_at)
             VALUES (?1, ?2, ?3, '', ?4, ?5)",
            params![new_id, new_title, new_topic, now, now],
        )
        .map_err(|e| e.to_string())?;

        let mut moved_count: usize = 0;
        for mid in message_ids {
            let changed = tx
                .execute(
                    "UPDATE messages SET conversation_id = ?1 WHERE id = ?2",
                    params![new_id, mid],
                )
                .map_err(|e| e.to_string())?;
            moved_count += changed;
        }

        if moved_count == 0 {
            return Err("None of the specified messages were found".to_string());
        }

        tx.commit().map_err(|e| e.to_string())?;

        Ok(ConversationRecord {
            id: new_id,
            title: new_title.to_string(),
            topic: new_topic.to_string(),
            summary: String::new(),
            created_at: now,
            updated_at: now,
            message_count: moved_count as i64,
        })
    }

    pub fn get_attachment(&self, attachment_id: &str) -> Result<Option<AttachmentRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, mime_type, data_base64, width, height FROM attachments WHERE id = ?1",
            params![attachment_id],
            |row| {
                Ok(AttachmentRecord {
                    id: row.get(0)?,
                    mime_type: row.get(1)?,
                    data_base64: row.get(2)?,
                    width: row.get(3)?,
                    height: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    // ========================================================================
    // Companion Paired Device Sessions (Revocable SHA-256 Token Store)
    // ========================================================================

    pub fn create_companion_session(
        &self,
        token_hash: &str,
        device_label: &str,
        device_id: Option<&str>,
        ttl_secs: i64,
    ) -> Result<(CompanionSessionRecord, Vec<String>), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        let expires_at = now + ttl_secs.max(60) * 1000;
        let id = Uuid::new_v4().to_string();
        let clean_label: String = device_label.trim().chars().take(64).collect();
        let label = if clean_label.is_empty() {
            "Paired Device".to_string()
        } else {
            clean_label
        };

        // The same phone pairing again replaces its earlier entry
        let mut replaced: Vec<String> = Vec::new();
        if let Some(dev) = device_id {
            let mut stmt = conn
                .prepare("SELECT id FROM companion_sessions WHERE device_id = ?1 AND revoked = 0")
                .map_err(|e| e.to_string())?;
            replaced = stmt
                .query_map(params![dev], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            conn.execute(
                "UPDATE companion_sessions SET revoked = 1 WHERE device_id = ?1 AND revoked = 0",
                params![dev],
            )
            .map_err(|e| e.to_string())?;
        }

        conn.execute(
            "INSERT INTO companion_sessions (id, token_hash, device_label, created_at, expires_at, last_seen_at, revoked, device_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
            params![id, token_hash, label, now, expires_at, now, device_id],
        )
        .map_err(|e| e.to_string())?;

        Ok((
            CompanionSessionRecord {
                id,
                device_label: label,
                created_at: now,
                expires_at,
                last_seen_at: now,
            },
            replaced,
        ))
    }

    /// Validates a hashed session token, updating `last_seen_at` and returning the session ID if valid.
    pub fn validate_companion_session(&self, token_hash: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        let row: Option<(String, i64, i64)> = conn
            .query_row(
                "SELECT id, expires_at, revoked FROM companion_sessions WHERE token_hash = ?1",
                params![token_hash],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        match row {
            Some((id, expires_at, revoked)) if revoked == 0 && expires_at > now => {
                let _ = conn.execute(
                    "UPDATE companion_sessions SET last_seen_at = ?1 WHERE id = ?2",
                    params![now, id],
                );
                Ok(Some(id))
            }
            _ => Ok(None),
        }
    }

    pub fn list_companion_sessions(&self) -> Result<Vec<CompanionSessionRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        let mut stmt = conn
            .prepare(
                "SELECT id, device_label, created_at, expires_at, last_seen_at
                 FROM companion_sessions
                 WHERE revoked = 0 AND expires_at > ?1
                 ORDER BY last_seen_at DESC
                 LIMIT 50",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![now], |r| {
                Ok(CompanionSessionRecord {
                    id: r.get(0)?,
                    device_label: r.get(1)?,
                    created_at: r.get(2)?,
                    expires_at: r.get(3)?,
                    last_seen_at: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn revoke_companion_session(&self, session_id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let updated = conn
            .execute(
                "UPDATE companion_sessions SET revoked = 1 WHERE id = ?1",
                params![session_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(updated > 0)
    }

    pub fn revoke_all_companion_sessions(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE companion_sessions SET revoked = 1 WHERE revoked = 0", [])
            .map_err(|e| e.to_string())
    }

    /// Exports all user-owned conversations and text messages (omitting huge base64 blobs) as JSON.
    pub fn export_conversations_json(&self) -> Result<String, String> {
        let convs = self.list_conversations(500)?;
        let mut exported = Vec::with_capacity(convs.len());
        for c in convs {
            let msgs = self.get_messages(&c.id)?;
            let slim_msgs: Vec<serde_json::Value> = msgs
                .into_iter()
                .map(|m| {
                    serde_json::json!({
                        "id": m.id,
                        "role": m.role,
                        "content": m.content,
                        "modelUsed": m.model_used,
                        "providerUsed": m.provider_used,
                        "attachmentCount": m.attachments.len(),
                        "createdAt": m.created_at,
                    })
                })
                .collect();
            exported.push(serde_json::json!({
                "id": c.id,
                "title": c.title,
                "topic": c.topic,
                "summary": c.summary,
                "createdAt": c.created_at,
                "updatedAt": c.updated_at,
                "messages": slim_msgs,
            }));
        }
        serde_json::to_string_pretty(&serde_json::json!({
            "app": crate::constants::APP_NAME,
            "exportedAt": Utc::now().to_rfc3339(),
            "conversations": exported,
        }))
        .map_err(|e| e.to_string())
    }

    /// Imports conversations from a JSON file produced by `export_conversations_json`.
    /// Purely additive: a conversation whose id already exists is skipped (so importing the same
    /// file twice never duplicates anything) and nothing existing is changed or deleted.
    pub fn import_conversations_json(&self, json: &str) -> Result<ImportSummary, String> {
        let root: serde_json::Value =
            serde_json::from_str(json).map_err(|_| "The file is not a valid SunSync chat export.".to_string())?;
        let convs = root
            .get("conversations")
            .and_then(|c| c.as_array())
            .ok_or_else(|| "The file is not a valid SunSync chat export.".to_string())?;

        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut summary = ImportSummary::default();
        let now = Utc::now().timestamp_millis();

        for c in convs {
            let Some(id) = c.get("id").and_then(|v| v.as_str()).filter(|v| !v.is_empty() && v.len() <= 100) else {
                summary.invalid += 1;
                continue;
            };
            let exists: bool = tx
                .query_row("SELECT 1 FROM conversations WHERE id = ?1", params![id], |_| Ok(true))
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or(false);
            if exists {
                summary.skipped_conversations += 1;
                continue;
            }
            let title = c.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            let title = if title.is_empty() { "Imported chat" } else { title };
            let topic = c.get("topic").and_then(|v| v.as_str()).filter(|t| !t.is_empty()).unwrap_or("כללי");
            let summary_text = c.get("summary").and_then(|v| v.as_str()).unwrap_or("");
            let created = c.get("createdAt").and_then(|v| v.as_i64()).unwrap_or(now);
            let updated = c.get("updatedAt").and_then(|v| v.as_i64()).unwrap_or(created);
            tx.execute(
                "INSERT INTO conversations (id, title, topic, summary, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![id, title, topic, summary_text, created, updated],
            )
            .map_err(|e| e.to_string())?;
            summary.conversations += 1;

            for m in c.get("messages").and_then(|v| v.as_array()).into_iter().flatten() {
                let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("");
                if !matches!(role, "user" | "assistant" | "system") {
                    continue;
                }
                let content = m.get("content").and_then(|v| v.as_str()).unwrap_or("");
                let mid = m
                    .get("id")
                    .and_then(|v| v.as_str())
                    .filter(|v| !v.is_empty() && v.len() <= 100)
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
                let created_at = m.get("createdAt").and_then(|v| v.as_i64()).unwrap_or(created);
                let inserted = tx
                    .execute(
                        "INSERT OR IGNORE INTO messages (id, conversation_id, role, content, model_used, provider_used, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            mid,
                            id,
                            role,
                            content,
                            m.get("modelUsed").and_then(|v| v.as_str()),
                            m.get("providerUsed").and_then(|v| v.as_str()),
                            created_at
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                summary.messages += inserted as u32;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(summary)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_is_additive_and_idempotent() {
        let mk = || {
            let mut conn = Connection::open_in_memory().unwrap();
            Database::initialize_connection(&mut conn).unwrap();
            Database { conn: Mutex::new(conn), backup_path: None }
        };
        let source = mk();
        {
            let conn = source.conn.lock().unwrap();
            conn.execute("INSERT INTO conversations VALUES ('c1','Calc','Math','',100,200)", []).unwrap();
            conn.execute("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m1','c1','user','hi',100)", []).unwrap();
            conn.execute("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES ('m2','c1','assistant','hello',101)", []).unwrap();
        }
        let json = source.export_conversations_json().unwrap();

        let target = mk();
        {
            let conn = target.conn.lock().unwrap();
            conn.execute("INSERT INTO conversations VALUES ('mine','My chat','General','',1,1)", []).unwrap();
        }
        let first = target.import_conversations_json(&json).unwrap();
        assert_eq!((first.conversations, first.messages, first.skipped_conversations), (1, 2, 0));
        let again = target.import_conversations_json(&json).unwrap();
        assert_eq!((again.conversations, again.messages, again.skipped_conversations), (0, 0, 1));

        let convs = target.list_conversations(10).unwrap();
        assert_eq!(convs.len(), 2, "existing chat must be untouched and import must not duplicate");
        assert!(target.import_conversations_json("not json").is_err());
        assert!(target.import_conversations_json("{\"x\":1}").is_err());
    }

    #[test]
    fn migrates_legacy_unversioned_db_cleanly() {
        let mut conn = Connection::open_in_memory().unwrap();
        // Simulate a legacy v0 SunSync database created before schema_migrations existed
        conn.execute_batch(
            "
            CREATE TABLE conversations (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                topic TEXT NOT NULL DEFAULT 'כללי',
                summary TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            INSERT INTO conversations VALUES ('c1', 'אינפי 2', 'מתמטיקה', '', 100, 100);
            ",
        )
        .unwrap();

        Database::initialize_connection(&mut conn).unwrap();
        let db = Database {
            conn: Mutex::new(conn),
            backup_path: None,
        };
        assert_eq!(db.schema_version().unwrap(), crate::constants::DB_SCHEMA_VERSION);
        assert!(db.check_integrity().unwrap());
        let convs = db.list_conversations(10).unwrap();
        assert_eq!(convs.len(), 1);
        assert_eq!(convs[0].title, "אינפי 2");
    }

    #[test]
    fn companion_session_lifecycle_and_revocation() {
        let db = Database::open_in_memory().unwrap();
        let (sess, _) = db
            .create_companion_session("hash_abc", "iPhone Safari", None, 3600)
            .unwrap();
        assert_eq!(
            db.validate_companion_session("hash_abc").unwrap().as_deref(),
            Some(sess.id.as_str())
        );
        assert_eq!(db.list_companion_sessions().unwrap().len(), 1);

        assert!(db.revoke_companion_session(&sess.id).unwrap());
        assert!(db.validate_companion_session("hash_abc").unwrap().is_none());
        assert_eq!(db.list_companion_sessions().unwrap().len(), 0);
    }

    #[test]
    fn pairing_the_same_phone_again_replaces_its_entry() {
        let db = Database::open_in_memory().unwrap();
        let (first, none) = db
            .create_companion_session("h1", "iPhone Companion", Some("phone-a"), 3600)
            .unwrap();
        assert!(none.is_empty());
        db.create_companion_session("h_other", "iPhone Companion", Some("phone-b"), 3600)
            .unwrap();
        let (second, replaced) = db
            .create_companion_session("h2", "iPhone Companion", Some("phone-a"), 3600)
            .unwrap();
        assert_eq!(replaced, vec![first.id.clone()]);
        assert!(db.validate_companion_session("h1").unwrap().is_none());
        assert_eq!(db.validate_companion_session("h2").unwrap().as_deref(), Some(second.id.as_str()));
        // the other phone and a pairing without an id are untouched
        assert!(db.validate_companion_session("h_other").unwrap().is_some());
        db.create_companion_session("h3", "iPhone Companion", None, 3600).unwrap();
        db.create_companion_session("h4", "iPhone Companion", None, 3600).unwrap();
        assert_eq!(db.list_companion_sessions().unwrap().len(), 4);
    }

    #[test]
    fn move_messages_rejects_empty_and_updates_count() {
        let db = Database::open_in_memory().unwrap();
        assert!(db
            .move_messages_to_new_conversation(&[], "Empty", "General")
            .is_err());

        let c1 = db.create_conversation("Old", "Physics", "").unwrap();
        let m1 = db
            .add_message(&c1.id, "user", "Hello", None, None, &[])
            .unwrap();
        let c2 = db
            .move_messages_to_new_conversation(std::slice::from_ref(&m1.id), "New", "Math")
            .unwrap();
        assert_eq!(c2.message_count, 1);
        assert_eq!(db.get_messages(&c2.id).unwrap().len(), 1);
    }

    #[test]
    fn fresh_open_creates_sunsync_db_only() {
        let tmp = std::env::temp_dir().join(format!("sunsync_test_fresh_{}", Uuid::new_v4()));
        let db = Database::open(&tmp).unwrap();
        assert!(tmp.join("sunsync.db").exists());
        assert!(!tmp.join("studylens.db").exists());
        drop(db);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn migrates_legacy_studylens_db_filename_with_wal() {
        let tmp = std::env::temp_dir().join(format!("sunsync_test_legacy_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let legacy_path = tmp.join("studylens.db");
        {
            let mut conn = Connection::open(&legacy_path).unwrap();
            Database::initialize_connection(&mut conn).unwrap();
            let legacy_db = Database {
                conn: Mutex::new(conn),
                backup_path: None,
            };
            let conv = legacy_db
                .create_conversation("Legacy Chat", "Math", "")
                .unwrap();
            legacy_db
                .add_message(&conv.id, "user", "Saved before rename", None, None, &[])
                .unwrap();
        }
        assert!(legacy_path.exists());

        let migrated = Database::open(&tmp).unwrap();
        assert!(tmp.join("sunsync.db").exists());
        assert!(!legacy_path.exists());
        let convs = migrated.list_conversations(10).unwrap();
        assert_eq!(convs.len(), 1);
        assert_eq!(convs[0].title, "Legacy Chat");
        assert_eq!(migrated.get_messages(&convs[0].id).unwrap().len(), 1);
        drop(migrated);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn refuses_to_reset_completed_settings() {
        let db = Database::open_in_memory().unwrap();
        let done = r#"{"onboardingCompleted":true}"#;
        let fresh = r#"{"onboardingCompleted":false}"#;
        assert!(!db.would_reset_completed_settings(SETTINGS_KEY, fresh));
        db.set_setting(SETTINGS_KEY, done).unwrap();
        assert!(db.would_reset_completed_settings(SETTINGS_KEY, fresh));
        assert!(!db.would_reset_completed_settings(SETTINGS_KEY, done));
    }

    #[test]
    fn restores_a_damaged_database_from_backup() {
        let dir = std::env::temp_dir().join(format!("sunsync-test-{}", Uuid::new_v4()));
        {
            let db = Database::open(&dir).unwrap();
            db.set_setting("probe", "kept").unwrap();
            db.backup().unwrap();
            db.checkpoint();
        }
        std::fs::write(dir.join(crate::constants::DB_FILENAME), vec![0x42u8; 8192]).unwrap();
        let db = Database::open(&dir).unwrap();
        assert_eq!(db.get_setting("probe").unwrap().as_deref(), Some("kept"));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

}
