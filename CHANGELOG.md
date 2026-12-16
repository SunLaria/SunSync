# Changelog

All notable changes to **SunSync** are documented in this file.

## [1.0.0] — Initial Public Release

### Core Desktop & Floating HUD Experience
- **Ultra-Lightweight Windows Floating HUD (Tauri v2 + React 18 + TypeScript + SQLite):** Permanent non-activating floating HUD (`WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST`) that floats cleanly above fullscreen YouTube & Zoom without popping up the Windows Taskbar and without stealing focus from or dismissing underlying windows/popups when hidden.
- **DPI-Aware Multi-Monitor Capture & Quick Actions:** Global capture shortcut (<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>&#96;</kbd>), global open/toggle chat shortcut (<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd>), Frozen & Live Screen modes, crisp lossless fast-PNG region captures, instant **Copy Image** (lossless clipboard `CF_DIB`) and **Save Image** (PNG/JPG) actions directly in the cursor-anchored menu, customizable default post-selection action, and external-file drag & drop.
- **Native Windows Pen & Stylus Support:** Automatic pen detection, bundled **`SunSyncCapture.exe`** and **`SunSyncOpen.exe`** Windows Pen helpers, forgiving stylus tap handling on Quick Actions, and natural Stylus Scroll + Long-Press Text Select in chat.
- **Chat UX & Productivity:** Native Windows Voice Typing (`Win + H`), live OS keyboard language indicator & silent layout switcher (`עב` / `EN`), **Continue (`המשך`)** and compact **Retry (`חוזר`)** actions, inline **Cancel Thinking (`✕`)** button (Desktop + Companion), gentle first-token scroll nudge, post-completion Smart Topic Routing, configurable Quick Follow-Up Suggestions toggle, and Modern Frosted Glass & Classic themes (Dark & Light, Hebrew RTL & English LTR, KaTeX LaTeX).

### Multi-Provider AI & Reliability
- **Unified Multi-Provider AI:** Google Gemini (Native Desktop OAuth 2.0 PKCE + API Key with raised `8192` output token cap), OpenAI, Anthropic Claude, OpenRouter, DeepSeek, and 100% offline **Ollama / LM Studio**.
- **Deterministic Fallback & Auto Stall Recovery:** Automatic mid-stream stall detection (16s Rust idle timeout + 20s client watchdog) with clean 1-time same-model retry before deterministic priority fallback, verify-before-save credentials, startup model discovery, and local-first usage/cost tracking.

### Security, Privacy & Database Integrity
- **Secure-by-Default Mobile Companion (`● LIVE`):** Opt-in built-in LAN server (`companionEnabled = false` on fresh installs) with mandatory session authentication, single-use 5-minute cryptographic QR + 6-digit pairing code (`POST /api/pair`) for iOS/Android Home Screen PWAs, revocable SHA-256 SQLite sessions (`companion_sessions`), per-IP rate limiting, 64 KiB body cap, max 16 WebSocket clients, strict `Host`/`Origin` DNS-rebinding & CSRF validation, automatic Wi-Fi network change sync, and remote Stop/Continue/Retry support.
- **Tauri & Proxy Hardening:** Restrictive Content Security Policy, split least-privilege window capabilities (`main.json` & `overlay.json`), provider-to-host proxy allowlists with redirects disabled (`Policy::none()`), parsed `IpAddr` metadata blocking, Windows Credential Manager storage, and single-flight OAuth loopback listener.
- **Persistence & Diagnostics:** Transactional versioned SQLite migrations (`schema_migrations` v1 -> v2), `PRAGMA integrity_check`, full JSON conversation export, and rotating redacted local diagnostics (`sunsync.log`).

### Testing, CI/CD & Packaging
- **29 Automated Tests:** 14 Rust unit/security tests (`cargo test --lib`) + 15 Vitest frontend tests (`npm test`).
- **CI/CD & Reproducible Releases:** GitHub Actions CI workflow (`.github/workflows/ci.yml`), hardened `scripts/package-release.ps1` producing `SunSync-Portable.zip`, `SunSync-Setup.exe`, `SunSync.msi`, `checksums.sha256`, and `release-manifest.json`.
