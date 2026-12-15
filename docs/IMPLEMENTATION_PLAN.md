# SunSync — Production Readiness Implementation Plan

Baseline: `main` @ `8b43791`

## Phase 0 — Baseline Audit
- [x] Inspect repo structure, git state, dependencies, capabilities, and build scripts
- [x] Record baseline file sizes, test state, and verified findings in `docs/PRODUCTION_READINESS_AUDIT.md`

## Phase 1 — P0 Security & Core Windows/Network Fixes
- [x] **UX-01:** Prevent Windows Taskbar pop-up over fullscreen YouTube/Zoom (`SW_SHOWNOACTIVATE` + fullscreen foreground detection in `window_utils.rs`)
- [x] **UX-02:** Background Wi-Fi/LAN IP change monitor + automatic Companion restart + manual QR/Network Refresh button
- [x] **SEC-01:** Companion security hardening:
  - [x] Secure-by-default opt-in (`companionEnabled: false` for new installs)
  - [x] Cryptographic short-lived single-use pairing codes (`POST /api/pair`) + immediate URL `?pair=` stripping
  - [x] Scoped, revocable session tokens persisted in SQLite `companion_sessions`
  - [x] Paired device viewer + per-device revoke & revoke-all (immediately closes active WebSockets)
  - [x] Mandatory auth on all sensitive endpoints & WS (no unauthenticated LAN access — live verified `401`)
  - [x] Rate limiting on pairing & AI endpoints, request body size caps, concurrent WS cap, strict Host/Origin validation (live verified `403`)
- [x] **SEC-02:** Enable restrictive functional CSP in `src-tauri/tauri.conf.json`
- [x] **SEC-03:** Split Tauri capabilities into least-privilege `main.json` & `overlay.json` + validate external URLs
- [x] **SEC-04:** Provider-aware destination allowlist in `ai_proxy.rs`, disable redirects, proper `IpAddr` validation blocking cloud metadata & spoofed hostnames, HTTP method & response size limits
- [x] **SEC-05:** Single-flight OAuth loopback cancellation + credential hardening
- [x] Create `SECURITY.md`, `docs/THREAT_MODEL.md`, `docs/PRIVACY_AND_DATA_FLOW.md`

## Phase 2 — Architecture, Maintainability, AI Cost Tracking & Diagnostics
- [x] Extract cohesive Settings cards (`CompanionSecurityCard.tsx`, `DiagnosticsAndUsageCard.tsx`) under `src/features/settings/` *(further provider-form splitting tracked as follow-up)*
- [x] Centralize constants in `src/shared/constants.ts` and `src-tauri/src/constants.rs`
- [x] Add local-first AI usage & budget tracker (`src/services/ai/usageTracker.ts`)
- [x] Add local-first redacted structured diagnostics (`src-tauri/src/diagnostics.rs`) + export button

## Phase 3 — Database Integrity & Migrations
- [x] Add transactional versioned `schema_migrations` (`v1` -> `v2` `companion_sessions`) in `src-tauri/src/db.rs`
- [x] Add `PRAGMA integrity_check`, database migration tests, and JSON conversation export

## Phase 4 — Automated Testing Infrastructure
- [x] Add 13 Rust unit & security tests (`cargo test --lib`) covering AI proxy auth, secret placeholders, Companion pairing/sessions/rate-limiting, DB migrations, diagnostics redaction, and capture normalization
- [x] Add 15 Vitest frontend tests (`npm test`) covering fallback engine, retry classification, topic router, URL/secret guards, and usage tracking

## Phase 5 — CI/CD, Hardened Release Script & Documentation
- [x] Add `.github/workflows/ci.yml` (PR checks + Windows build validation)
- [x] Harden `scripts/package-release.ps1` (`try/finally` backup safety, SHA-256 checksums, release manifest)
- [x] Complete documentation suite (`README.md`, `ARCHITECTURE.md`, `DATABASE_MIGRATIONS.md`, `TESTING.md`, `PERFORMANCE_BASELINE.md`, `RELEASE_PROCESS.md`, `KNOWN_LIMITATIONS.md`, `PRODUCTION_READINESS_REPORT.md`, `CONTRIBUTING.md`, `CHANGELOG.md`)

## Phase 6 — Full Validation & Commit (No Release)
- [x] Run `npx tsc --noEmit`, `npm test`, `cargo test --lib`, `cargo check`, and `scripts/package-release.ps1` *(local `cargo-clippy` not installed; enforced in CI)*
- [x] Verify Portable app runs cleanly and live Companion auth/Host guards enforce `401` / `403`
- [x] Commit all work cleanly on `main` (without publishing a GitHub Release)
