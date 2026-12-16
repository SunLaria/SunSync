# Database Schema & Migrations — SunSync

SunSync uses bundled SQLite (`rusqlite` 0.32 with `bundled` feature) so zero external SQLite DLLs are required for either Installed or Portable Windows distributions.

## 1. Database Location

- **Portable Edition:** `<SunSync.exe directory>\data\sunsync.db` (auto-detected when a `data/` directory or `portable.flag` exists next to `SunSync.exe`).
- **Installed Edition:** `%APPDATA%\com.sunsync.ai\sunsync.db`.
- **Legacy Filename Migration:** If an older `studylens.db` exists without `sunsync.db`, SunSync automatically flushes its WAL (`PRAGMA wal_checkpoint(TRUNCATE)`) and renames it to `sunsync.db` on startup with zero data loss.

## 2. Runtime SQLite Pragmas

Configured on every connection in `src-tauri/src/db.rs`:
- `PRAGMA journal_mode = WAL;` — safe concurrent reads/writes between Desktop UI and Companion Axum server.
- `PRAGMA foreign_keys = ON;` — strict referential integrity (`ON DELETE CASCADE` on `messages` and `attachments`).
- `PRAGMA busy_timeout = 5000;` — resilient handling of brief lock contention.

## 3. Versioned Schema Migrations (`schema_migrations`)

All schema changes are executed inside explicit SQLite transactions (`BEGIN` / `COMMIT`) tracked in the `schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at INTEGER)` table:

| Version | Migration Name | Description | Backward Compatibility |
| :--- | :--- | :--- | :--- |
| **v1** | `baseline_schema` | Ensures `conversations`, `messages`, `attachments`, and `settings` tables plus query indexes (`idx_messages_conv`, `idx_attachments_msg`, `idx_conversations_updated`) exist using `CREATE TABLE IF NOT EXISTS`. | Safe on both fresh databases and legacy unversioned v1.0.0 databases (preserves all existing rows). |
| **v2** | `companion_sessions` | Adds `companion_sessions` table (storing `id`, `token_hash` SHA-256, `device_label`, `created_at`, `expires_at`, `last_used_at`, `revoked_at`) and `idx_companion_sessions_hash` index for secure Companion pairing and instant revocation. | Strictly additive; zero modification or deletion of existing tables or user data. |

## 4. Attachment Storage Trade-Off Decision

**Decision: Keep image/file attachments inside SQLite (`attachments` table) for v1.x.**

Rationale:
- **Atomic consistency & cascade deletion:** Deleting a conversation atomically removes every associated attachment via `ON DELETE CASCADE` with zero orphaned files on disk.
- **Portable backup & migration simplicity:** A single `sunsync.db` file contains 100% of user history, settings, and attachments—making portable backups, `package-release.ps1` `data/` preservation, and PC-to-PC transfers reliable and atomic.
- **Measured size characteristics:** Captured lecture regions are JPEG-compressed (`capture.rs`) and typically 40–180 KB each; SQLite handles thousands of blobs of this size well within WAL mode without noticeable query degradation.
- **Future threshold:** If future versions introduce large multi-page PDF archives or video clips (>500 MB typical DB size), an incremental migration to content-addressed managed files under `./data/blobs/` can be introduced in a future `v3` migration.

## 5. Integrity Verification, Backup & Export

- **Integrity Check:** `db_check_integrity` executes `PRAGMA integrity_check` and is exposed directly in **Settings -> Usage & Diagnostics**.
- **Conversation Export:** `db_export_conversations` exports all conversations and messages (excluding raw credentials) to a user-owned JSON file via **Settings -> Usage & Diagnostics**.
- **Manual Backup / Restore:** Close SunSync completely (exit from System Tray), copy `sunsync.db` (and any `-wal`/`-shm` files if present) to a safe location. To restore, replace `sunsync.db` while SunSync is closed and relaunch.
- **Automated Migration Verification:** Covered by `db::tests::migrates_legacy_unversioned_db_cleanly`, `db::tests::fresh_open_creates_sunsync_db_only`, `db::tests::migrates_legacy_studylens_db_filename_with_wal`, `db::tests::move_messages_rejects_empty_and_updates_count`, and `db::tests::companion_session_lifecycle_and_revocation` in `src-tauri/src/db.rs`.
