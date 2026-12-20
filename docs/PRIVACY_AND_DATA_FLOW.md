# Privacy & Data Flow — SunSync

SunSync is designed as a **local-first** desktop application with **zero mandatory cloud infrastructure, zero third-party analytics, and zero background telemetry**.

## 1. What Stays Strictly Local on Your PC

| Data Category | Storage Location | Leaves Your PC? |
| :--- | :--- | :--- |
| **API Keys & Google OAuth Tokens** | Windows Credential Manager (`keyring` / `windows-native`) | Sent **only** directly to the specific AI provider's official API endpoint via Rust `ai_proxy.rs`. Never stored in SQLite, logs, or portable `./data/`. |
| **Conversation History & Metadata** | Local SQLite (`%APPDATA%\com.sunsync.ai\sunsync.db` or `./data/sunsync.db` in portable mode) | Local only (optionally synced over your private LAN if you explicitly enable and pair Companion). |
| **App Settings & Local Usage Stats** | Local SQLite (`settings` table) | Local only. |
| **Paired Companion Sessions** | Local SQLite (`companion_sessions` table — SHA-256 token hashes only) | Local only. |
| **Diagnostic Ring Buffer** | In-memory Rust ring buffer (250 redacted entries max) | Exported only when the user explicitly clicks **Export Diagnostics** in Settings. |

## 2. Screenshot Lifecycle & Privacy Guarantees

1. **User-Triggered Only:** SunSync never captures the screen in the background. Capture starts only when the user presses the global shortcut (<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>&#96;</kbd>), clicks the Capture button, or invokes `SunSyncCapture.exe` via Windows Pen.
2. **Immediate Crop & Release:** In Freeze mode, a temporary in-memory monitor snapshot is held only while the region-selection overlay is open. As soon as the user selects a region (or cancels via `Esc`), only the user-selected cropped JPEG is retained and the full-screen buffer is discarded.
3. **Explicit Transmission:** The cropped image is sent **only** to the user-selected AI provider (or local Ollama/LM Studio server for 100% offline privacy) when the user triggers an action or sends a chat message.
4. **Screen-Share Exclusion:** When "Exclude from Screen Share" is enabled, SunSync applies Win32 `SetWindowDisplayAffinity(..., WDA_EXCLUDEFROMCAPTURE)` so the overlay does not appear in Zoom/Teams screen shares.
5. **User-Controlled Deletion & Export:**
   - Users can delete individual conversations (which cascades and deletes associated messages and image attachments via SQLite `ON DELETE CASCADE`).
   - Users can export all conversations as JSON from **Settings -> Usage & Diagnostics**.

## 3. External Data Flows

- **Cloud AI Providers (Opt-In per Provider):** When using Gemini, OpenAI, Anthropic, OpenRouter, or DeepSeek, your prompt and user-selected screenshot/file attachment are transmitted directly over HTTPS (TLS via `rustls`) from your machine to that provider's API. Subject to the chosen provider's privacy policy.
- **Local AI Providers (Ollama / LM Studio):** 100% offline — prompts and screenshots never leave your machine or local network.
- **LAN Companion (Opt-In):** Disabled by default on new installs. When explicitly enabled and paired with a mobile device, conversation text, screenshots, and follow-up prompts travel directly between your PC and paired phone over your local Wi-Fi network (no cloud relay server).

## 4. Redacted Diagnostic Export

The diagnostic export produced by `diagnostics_export` intentionally **excludes**:
- API keys, OAuth access/refresh tokens, and client secrets
- Companion pairing codes and session tokens
- Screenshots and attachment blobs
- Conversation titles, messages, and prompts
- Unnecessary personally identifiable information

## Local Backup

A snapshot of the database (`sunsync.db.bak`, same folder) is refreshed shortly after startup, every 30 minutes and on quit. It restores a missing or damaged `sunsync.db`. Deleted conversations leave it at the next refresh. To erase everything, delete both files.

## Update check

On start-up (at most once every 6 hours, switchable in Settings -> General) SunSync performs one HTTPS GET for
`https://github.com/SunLaria/SunSync/releases/latest/download/latest.json`. No identifiers, usage data, chats or
settings are sent; GitHub sees the request like any other download. Updates are only installed after the user
confirms, and every package is verified against the public key built into the app before it is used.
