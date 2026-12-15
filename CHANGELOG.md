# Changelog

All notable changes to **SunSync** are documented in this file.

## [Unreleased] — Production Readiness, Security & Reliability Hardening

### Security (P0)
- **Companion LAN Server Hardening (`src-tauri/src/companion_server.rs`, `companion/src/CompanionApp.tsx`):**
  - Disabled LAN Companion by default for new installations (`companionEnabled = false`; explicit opt-in required). Existing installations preserve their prior setting safely.
  - Replaced unauthenticated/optional-PIN mode with mandatory session authentication on all sensitive REST endpoints and WebSocket connections.
  - Added cryptographic single-use 5-minute pairing codes exchanged via `POST /api/pair` for revocable, SHA-256-hashed session tokens stored in SQLite (`companion_sessions`).
  - Added Paired Devices management UI in Settings with per-device revocation and "Revoke All" that immediately closes active WebSockets.
  - Added per-IP rate limiting (`/api/pair`: 8/min, AI endpoints: 12/min), bounded IP tracking, 64 KiB JSON body limit, max 16 concurrent WebSocket clients, and strict `Host`/`Origin` DNS-rebinding & CSRF validation.
  - Stripped `?pair=` query parameters from mobile browser history via `window.history.replaceState` and removed query-string credential attachment fallback.
- **Content Security Policy (`src-tauri/tauri.conf.json`):** Enabled restrictive functional CSP (`default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'`).
- **Least-Privilege Tauri Capabilities (`src-tauri/capabilities/`):** Replaced broad `default.json` with separate `main.json` and `overlay.json` capability definitions.
- **AI Proxy Hardening (`src-tauri/src/ai_proxy.rs`, `src-tauri/src/constants.rs`, `src-tauri/src/lib.rs`):**
  - Enforced provider-to-host allowlist authorization before secret resolution to prevent cross-provider or arbitrary-host credential forwarding.
  - Disabled HTTP redirects (`reqwest::redirect::Policy::none()`) on the proxy client.
  - Replaced prefix checks with parsed `std::net::IpAddr` validation blocking cloud metadata (`169.254.169.254`) and spoofed private hostnames (`192.168.evil.com`).
  - Enforced `GET`/`POST`-only HTTP method allowlist and 10 MiB non-streaming response cap.
- **OAuth Hardening (`src-tauri/src/oauth.rs`):** Added single-flight loopback callback server tracking to cleanly supersede stale OAuth listeners.

### Windows & Companion UX Improvements
- **Fullscreen Video Overlay Fix (`src-tauri/src/window_utils.rs`, `src-tauri/src/commands.rs`):** Added `is_other_app_fullscreen()` detection so showing SunSync over fullscreen YouTube/Zoom after screenshot capture uses `SW_SHOWNOACTIVATE` + `HWND_TOPMOST | SWP_NOACTIVATE`, keeping the Windows Taskbar hidden until the user interacts with the overlay.
- **Companion Auto Wi-Fi Sync & QR Refresh (`src-tauri/src/companion_server.rs`, `src/features/settings/CompanionSecurityCard.tsx`):** Added a background LAN IP watcher (4s interval) that automatically restarts the Companion server and rotates the pairing QR when Wi-Fi networks change, plus a manual **"רענן QR ורשת"** button in Settings.

### Architecture, Database & Observability
- **Modular Settings Extraction:** Extracted `CompanionSecurityCard.tsx` and `DiagnosticsAndUsageCard.tsx` under `src/features/settings/` and centralized constants in `src-tauri/src/constants.rs` and `src/shared/constants.ts`.
- **SQLite Versioned Migrations (`src-tauri/src/db.rs`):** Added transactional `schema_migrations` (`v1` baseline -> `v2` `companion_sessions`), `PRAGMA integrity_check` (`db_check_integrity`), and full JSON conversation export (`db_export_conversations`).
- **Local AI Usage & Cost Tracker (`src/services/ai/usageTracker.ts`):** Added local-first daily/monthly request & estimated cost summary with zero external telemetry. Fixed model pricing regex so `gemini-*` models are not misclassified as `mini`.
- **Redacted Diagnostics (`src-tauri/src/diagnostics.rs`):** Added UTF-8-safe rotating ring buffer (250 entries) with automatic secret redaction and one-click export in Settings.

### Testing, CI/CD & Packaging
- Added **13 Rust unit/security tests** (`cargo test --lib`) and **15 Vitest frontend tests** (`npm test`).
- Added GitHub Actions CI workflow (`.github/workflows/ci.yml`) covering TypeScript, Vitest, Companion & Desktop production builds, Rust formatting, Clippy, Rust tests, and Windows Tauri build verification.
- Hardened `scripts/package-release.ps1` with `try/finally` portable data backup restoration, `checksums.sha256`, and `release-manifest.json`.
- Added comprehensive engineering & security documentation suite (`SECURITY.md`, `CONTRIBUTING.md`, `docs/*`).

## [1.0.0] — Initial Public Release
- Initial SunSync desktop overlay for Windows (Tauri v2 + React 18 + TypeScript + SQLite).
- Multi-provider AI support (Google Gemini API Key & OAuth 2.0 PKCE, OpenAI, Anthropic, OpenRouter, DeepSeek, Ollama, LM Studio) with smart model fallback and KaTeX math rendering.
- Region screenshot capture (frozen & live modes), Windows Pen integration (`SunSyncCapture.exe`), Modern Frosted Glass & Classic themes, and LAN Mobile Companion PWA.
