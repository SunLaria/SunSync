# SunSync Architecture

## High-Level Overview

SunSync is a local-first Windows desktop AI Study Assistant built on **Tauri v2 (Rust backend)**, **React 18 + TypeScript + Tailwind CSS (WebView2 frontend)**, **bundled SQLite (`rusqlite`)**, and an **embedded LAN Companion PWA** served by Axum.

```mermaid
flowchart LR
    subgraph WindowsDesktop["Windows Desktop Host (SunSync.exe)"]
        UI["Main Overlay WebView (React 18 + Zustand)"]
        OV["Capture Overlay WebView (Region Picker)"]
        PEN["SunSyncCapture.exe (Windows Pen Helper)"]
        subgraph RustCore["Rust Tauri v2 Backend"]
            CMD["IPC Commands (commands.rs)"]
            WIN["Win32 Window / Pen / Fullscreen Utils"]
            CAP["Multi-Monitor DPI Capture (xcap + image)"]
            PROXY["Authorized AI Proxy (ai_proxy.rs)"]
            OAUTH["Google OAuth 2.0 PKCE (oauth.rs)"]
            SEC["Credential Manager (secrets.rs)"]
            DB["SQLite WAL + Migrations (db.rs)"]
            DIAG["Redacted Diagnostics (diagnostics.rs)"]
            COMP["Companion Axum Server + Wi-Fi Watcher (companion_server.rs)"]
        end
    end

    PHONE["Mobile / Tablet Browser (Companion PWA)"]
    AI["External or Local AI Providers (Gemini / OpenAI / Anthropic / OpenRouter / DeepSeek / Ollama / LM Studio)"]

    PEN -->|"CLI / Single-Instance IPC"| CMD
    UI -->|"Tauri IPC (main.json capability)"| CMD
    OV -->|"Tauri IPC (overlay.json capability)"| CMD
    VIEW["Pinned Image Window"] -->|"Tauri IPC (viewer.json capability)"| CMD
    PRINT["Hidden PDF Render Window"] -->|"Tauri IPC (print.json capability)"| CMD
    CMD --> WIN
    CMD --> CAP
    CMD --> PROXY
    CMD --> OAUTH
    CMD --> DB
    CMD --> DIAG
    CMD --> COMP
    PROXY -->|"Reads after host allowlist check"| SEC
    PROXY -->|"HTTPS / Local HTTP (no redirects)"| AI
    PHONE <-->|"Authenticated REST + WS (Bearer Session)"| COMP
```

## Module Map

### Rust Backend (`src-tauri/src/`)
| Module | Responsibility |
| :--- | :--- |
| `lib.rs` | App initialization, single-instance handoff, Tray menu (`Reset Window Position`, `Capture`, `Toggle`), shared `reqwest::Client` (`Policy::none()`), background Wi-Fi/Companion watcher. |
| `constants.rs` | Centralized timeouts, payload limits, rate limits, Companion session TTLs, and `approved_hosts_for_secret()` provider allowlists. |
| `commands.rs` | Tauri IPC command boundary with argument validation for DB, secrets, capture, AI proxy, OAuth, Companion management, diagnostics, and Win32 window/pen actions. |
| `ai_proxy.rs` | Provider-aware request authorization (`authorize_proxy_request`), IP/metadata SSRF guards, secret placeholder resolution, simple & SSE streaming HTTP transport. |
| `companion_server.rs` | Opt-in Axum HTTP/WebSocket server, single-use pairing code minting/consumption, SHA-256 session validation, live WS revocation broadcast, per-IP rate limiting, strict Host/Origin checks, automatic Wi-Fi IP watcher. |
| `db.rs` | Bundled SQLite with WAL mode, `PRAGMA foreign_keys = ON`, transactional versioned `schema_migrations`, conversation/message/attachment/session CRUD, integrity check, and JSON export. |
| `secrets.rs` | Windows Credential Manager (`keyring`) storage with allowlisted secret identifier validation and placeholder substitution. |
| `oauth.rs` | Google OAuth 2.0 PKCE flow with single-flight loopback callback server (`127.0.0.1`), CSRF state verification, and token refresh. |
| `capture.rs` | DPI-aware multi-monitor capture via `xcap`, normalized coordinate cropping, JPEG compression, and temporary memory release. |
| `window_utils.rs` | Native Win32 overlay helpers: `WDA_EXCLUDEFROMCAPTURE`, `is_other_app_fullscreen()` detection, non-activating `HWND_TOPMOST` presentation over fullscreen video, pen digitizer detection, and Start Menu `SunSyncCapture.exe` registration. |
| `diagnostics.rs` | Local-first rotating ring buffer (250 entries) with UTF-8-safe truncation and regex/pattern redaction of credentials and base64 blobs. |
| `state.rs` | Shared thread-safe `AppState` holding DB handle, HTTP client, active stream cancellation map, OAuth listener registry, diagnostics buffer, and Companion runtime handle. |

### Frontend (`src/`) & Companion (`companion/`)
| Area | Key Files | Responsibility |
| :--- | :--- | :--- |
| **State & IPC** | `src/store/useAppStore.ts`, `src/lib/tauri.ts`, `src/shared/types.ts`, `src/shared/constants.ts` | Application store, Tauri command wrappers, centralized constants, safe external URL validator, and client secret redactor. |
| **AI Orchestration** | `src/services/ai/registry.ts`, `src/services/ai/transport.ts`, `src/services/ai/orchestrator.ts`, `src/services/ai/topicRouter.ts`, `src/services/ai/usageTracker.ts` | Multi-provider adapters, streaming SSE parser, deterministic fallback & error classification, post-completion topic classification, and local usage/cost tracking. |
| **Settings Feature Modules** | `src/components/SettingsModal.tsx`, `src/features/settings/CompanionSecurityCard.tsx`, `src/features/settings/DiagnosticsAndUsageCard.tsx` | Unified AI provider setup (verify-before-save), Appearance/Themes, Hotkeys & Pen settings, Companion QR/Wi-Fi refresh & paired device revocation, and local Usage/DB/Diagnostics controls. |
| **Chat & Capture UI** | `src/components/ChatView.tsx`, `src/components/CaptureOverlay.tsx`, `src/components/HistorySidebar.tsx`, `src/hooks/usePenScroll.ts` | KaTeX + Markdown + RTL chat, non-jumping streaming scroll, Stylus drag-scroll, universal Drag & Drop, frozen/live screen capture overlay. |
| **Companion PWA** | `companion/src/CompanionApp.tsx` | Mobile-optimized PWA built into `companion-dist/` and embedded in the app, supporting single-use QR pairing (`POST /api/pair`), session bearer auth, live WS sync, iOS/Android clipboard, and offline state handling. |

## Trust Boundaries

1. **WebView2 Frontend <-> Rust Backend (Tauri IPC):** Separated into `main.json` and `overlay.json` capabilities. Raw API keys and OAuth tokens never cross into JavaScript.
2. **Rust Backend <-> External / Local AI Endpoints:** Enforced by `ai_proxy.rs` host-to-secret allowlists, `Policy::none()` redirect blocking, and `IpAddr` validation.
3. **LAN Mobile Browser <-> Companion Axum Server:** Untrusted LAN traffic gated by strict `Host`/`Origin` validation, rate limiting, single-use pairing exchange, and revocable SQLite-backed bearer sessions.
4. **Windows Host <-> Local SQLite & Credential Manager:** Conversations/settings live in local SQLite (`%APPDATA%\com.sunsync.ai` or `./data/` in portable mode); secrets live exclusively in Windows Credential Manager.
