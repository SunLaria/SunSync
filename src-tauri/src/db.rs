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

pub struct Database {
    conn: Mutex<Connection>,
}

/// Detects Portable Mode:
/// If `portable.flag` exists next to the executable OR `--portable` CLI argument was passed,
/// stores SQLite DB and config inside `<exe_dir>/data/`.
/// Otherwise uses standard `%APPDATA%/StudyLensAI`.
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

impl Database {
    pub fn open(data_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(data_dir)
            .map_err(|e| format!("Failed to create data directory: {e}"))?;
        let db_path = data_dir.join("studylens.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open SQLite database: {e}"))?;
        let _ = conn.busy_timeout(std::time::Duration::from_secs(5));

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = NORMAL;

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
        .map_err(|e| format!("Failed to run DB migrations: {e}"))?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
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
}
