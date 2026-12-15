# SunSync — Production Readiness Audit & Baseline

- **Date:** 2026-12-15
- **Repository:** `https://github.com/SunLaria/SunSync`
- **Branch / Baseline Commit:** `main` @ `8b43791`
- **Application Version:** `1.0.0` (`com.sunsync.ai`)
- **Platform Target:** Windows 10/11 x64 (Portable ZIP, NSIS `.exe`, WiX `.msi`)

---

## 1. Current Architecture & Trust Boundaries

SunSync is a local-first Windows desktop AI Study Assistant built on **Tauri v2 (Rust)** + **React 18 / TypeScript / Tailwind CSS** + **bundled SQLite (`rusqlite`)**, with an embedded **Axum HTTP/WebSocket LAN Companion Server** serving a mobile PWA.

```
[Windows Desktop / Zoom / YouTube / Pen]
        │  Global Hotkey / SunSyncCapture.exe / xcap
        ▼
[Tauri Main WebView ("main")] ──IPC──▶ [Rust Backend (src-tauri/src)]
[Tauri Overlay WebView ("overlay")]       ├─ secrets.rs (Windows Credential Manager)
                                          ├─ ai_proxy.rs (reqwest HTTPS streaming)
                                          ├─ oauth.rs (loopback PKCE servers)
                                          ├─ db.rs (SQLite WAL local DB)
                                          ├─ window_utils.rs / pen_utils.rs (Win32)
                                          └─ companion_server.rs (Axum :17842)
                                                  ▲
                                                  │ LAN HTTP / WebSocket
                                           [Mobile Companion PWA]
```

### Trust Boundaries
1. **Desktop WebView ↔ Rust IPC:** Privileged Tauri commands (`save_secret`, `ai_proxy_stream`, `companion_start`, `db_*`, `setup_windows_pen_capture`).
2. **Rust AI Proxy ↔ External / Local AI Endpoints:** Secret injection (`{{SECRET:*}}`, `{{GOOGLE_OAUTH_TOKEN}}`) and HTTP streaming.
3. **LAN Network ↔ Companion Server (`0.0.0.0:<port>`):** Exposes conversation history, screenshot attachments, live streaming, and AI follow-up/regenerate triggers.
4. **System Browser ↔ Ephemeral OAuth Loopback Server (`127.0.0.1:0`):** Handles PKCE callbacks for Google Cloud OAuth and OpenRouter.
5. **Local Filesystem / Portable Directory:** SQLite database (`studylens.db` in `./data/` or `%APPDATA%`) and Windows Credential Manager (`SunSync.Credentials`).

---

## 2. Verified Baseline Metrics

| Metric | Baseline Value (`8b43791`) |
|---|---|
| `src/components/SettingsModal.tsx` | 1,879 lines |
| `src/store/useAppStore.ts` | 1,033 lines |
| `src/components/ChatView.tsx` | 910 lines |
| `src/components/OnboardingWizard.tsx` | 769 lines |
| `companion/src/CompanionApp.tsx` | 904 lines |
| Frontend automated tests | 0 (no Vitest/test runner installed) |
| Rust automated tests | 0 unit/integration tests |
| CI/CD workflows (`.github/workflows/`) | None |
| Security policy & threat docs | None |
| TypeScript (`npx tsc --noEmit`) | Passing (0 errors) |
| Release build (`scripts/package-release.ps1`) | Passing (MSI 6.17 MiB, NSIS 4.93 MiB, Portable ZIP 6.13 MB) |

---

## 3. Verified Findings & Prioritized Remediation

### P0 — Critical Security & Core UX Findings

| ID | Severity | Finding (Verified Against `8b43791`) | Affected Files | Remediation |
|---|---|---|---|---|
| **SEC-01** | **Critical** | Companion server auto-starts on `0.0.0.0:17842` by default (`companion_enabled` defaults to `true`) with **unauthenticated access when PIN is empty**, and encodes the raw PIN in QR URLs (`/?pin=...`). No short-lived pairing flow or revocable per-device sessions exist. | `src-tauri/src/companion_server.rs`, `src-tauri/src/lib.rs`, `src/shared/types.ts`, `companion/src/CompanionApp.tsx` | Default Companion LAN exposure to **opt-in (`false`)** for new installs; mandate authentication (cryptographic single-use 5-minute pairing codes exchanged via `POST /api/pair` for revocable session tokens stored in SQLite `companion_sessions`, stripping `?pair=` from browser history immediately); add device list + per-device & revoke-all controls; enforce request body limits, concurrent WS limits, and AI endpoint rate limits. |
| **SEC-02** | **Critical** | `"csp": null` disables Content Security Policy in the desktop WebView. Combined with Markdown/HTML rendering, any XSS could abuse IPC. | `src-tauri/tauri.conf.json` | Enforce a strict functional CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`). |
| **SEC-03** | **High** | Single shared `capabilities/default.json` grants both `main` and `overlay` windows full permissions (`autostart`, `global-shortcut`, `opener`). | `src-tauri/capabilities/default.json` | Split into least-privilege `capabilities/main.json` and `capabilities/overlay.json` (overlay gets only show/hide/focus/event permissions). Validate external URLs (`https://` only) before opening. |
| **SEC-04** | **Critical** | `ai_proxy.rs` allows any allowlisted `{{SECRET:*}}` to be sent to **any** `https://` host, follows HTTP redirects by default (potentially leaking `Authorization` headers), and uses naive string prefix matching (`192.168.`, `172.`) for private HTTP hosts (spoofable via `192.168.evil.com`). | `src-tauri/src/ai_proxy.rs`, `src-tauri/src/secrets.rs` | Enforce strict **provider-to-host authorization** (each secret key may ONLY be sent to its exact approved HTTPS API host), disable redirects (`redirect::Policy::none()`), parse true `IpAddr` literals blocking cloud metadata (`169.254.169.254`, link-local, non-RFC1918), restrict methods to `GET`/`POST`, and enforce response size caps. |
| **SEC-05** | **Medium** | OAuth callback servers lack single-flight cancellation; repeated sign-in clicks can leave orphaned loopback servers bound for up to 180s. | `src-tauri/src/oauth.rs`, `src-tauri/src/state.rs` | Track active OAuth loopback server handles in `AppState` and immediately unblock/cancel any prior listener on new sign-in or cancel. |
| **UX-01** | **High** | Floating `SunSync` over fullscreen YouTube/Zoom calls `SetForegroundWindow` + `SW_SHOW`, causing Windows Shell to pop the Taskbar over fullscreen video. | `src-tauri/src/window_utils.rs`, `src-tauri/src/commands.rs` | Detect if the current foreground window is fullscreen (`GetWindowRect == monitor rect`); when auto-opening after capture (non-custom mode), show with `SW_SHOWNOACTIVATE` + `HWND_TOPMOST | SWP_NOACTIVATE` without stealing foreground focus so the Taskbar stays hidden. |
| **UX-02** | **High** | Switching Wi-Fi networks leaves the Companion server bound on stale network state and the QR code outdated until manual server restart. | `src-tauri/src/companion_server.rs`, `src-tauri/src/commands.rs`, `src-tauri/src/lib.rs`, `src/features/settings/CompanionTab.tsx` | Add a background LAN IP watcher that auto-restarts Companion & emits fresh status/QR on Wi-Fi change, plus a 1-click **Refresh QR & Network** button in Settings. |

### P1 — Architecture, Data Integrity, Reliability, Testing & CI/CD

| ID | Priority | Finding | Remediation |
|---|---|---|---|
| **ARCH-01** | P1 | `SettingsModal.tsx` is a 1,879-line monolith mixing 5 unrelated domains. | Decompose cleanly into `src/features/settings/{ProvidersTab,CompanionTab,CaptureTab,PenTab,GeneralTab}.tsx` + slim `SettingsModal.tsx` shell; centralize constants in `src/shared/constants.ts` and `src-tauri/src/constants.rs`. |
| **AI-01** | P1 | No local usage/cost visibility or structured failure analytics. | Add local-first `src/services/ai/usageTracker.ts` (persisted in SQLite) tracking provider, model, request count, latency, measured vs estimated tokens, failure category, and configurable daily budget warning. |
| **DB-01** | P1 | `db.rs` runs unversioned `CREATE TABLE IF NOT EXISTS` statements with no migration version table, no integrity check command, and no backup/export utility. | Add transactional `schema_migrations` (v1 baseline → v2 `companion_sessions` table), `PRAGMA integrity_check`, manual backup/export, and migration unit tests from legacy schemas. |
| **TEST-01** | P1 | Zero automated tests (frontend or Rust) and no CI pipeline. | Add Vitest frontend test suite, comprehensive Rust `cargo test` security/DB/capture/pairing test suite, and `.github/workflows/ci.yml` validating PRs + Windows builds. |
| **REL-01** | P1 | `package-release.ps1` lacks `try/finally` backup restoration on failure, SHA-256 checksums, and release manifest generation. | Harden `scripts/package-release.ps1` with atomic `try/finally` portable data protection, `checksums.sha256`, and `release-manifest.json`. |

### P2 — Diagnostics, Performance & Governance
- Add local-first redacted diagnostics ring buffer (`src-tauri/src/diagnostics.rs`) with 1-click redacted diagnostic export in Settings → General.
- Add full documentation suite (`SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `docs/*`) and license recommendation (without applying a license unilaterally).

---

## 4. Compatibility Risks & Mitigations
- **Existing SQLite databases (`studylens.db`):** Preserved in-place; migrations are strictly additive (`v1` marks existing schema, `v2` adds `companion_sessions` table without modifying existing tables).
- **Existing credentials (`SunSync.Credentials` / legacy `StudyLensAI.Credentials`):** Preserved untouched.
- **Existing Companion users:** Users with existing `companion_enabled = "true"` keep their server enabled, while new installs default to opt-in (`false`). Companion PWA supports seamless 1-tap QR pairing (`POST /api/pair` → session token) and clean migration from legacy PIN setups.
