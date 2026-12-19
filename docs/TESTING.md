# Testing Strategy & Verification — SunSync

SunSync uses a layered automated testing strategy across Rust (`cargo test`) and TypeScript/React (`vitest` + `tsc`), plus a documented Windows hardware verification matrix for capabilities that cannot be emulated in headless CI.

## 1. Running Automated Tests Locally

```powershell
# TypeScript static type check (Desktop + Companion + Tests)
npx tsc --noEmit

# Frontend & AI orchestration unit tests (Vitest)
npm test

# Rust backend security, DB migration, capture & Companion tests
cargo test --lib --manifest-path src-tauri/Cargo.toml

# Full production builds (Companion PWA + Desktop Vite)
npm run build:all
```

## 2. Automated Test Coverage Inventory

### Rust Backend Tests (`cargo test --lib` — 13 Tests)
| Module | Test Name | What It Verifies |
| :--- | :--- | :--- |
| `ai_proxy.rs` | `allows_legitimate_provider_destinations` | Official Gemini, OpenAI, Anthropic, OpenRouter, DeepSeek HTTPS endpoints and local Ollama/LM Studio endpoints pass authorization. |
| `ai_proxy.rs` | `blocks_cross_provider_and_malicious_credential_forwarding` | Rejects forwarding a Google API key to an attacker host or another provider's host. |
| `ai_proxy.rs` | `blocks_spoofed_private_hostnames_cloud_metadata_and_bad_methods` | Blocks AWS/cloud metadata `169.254.169.254`, spoofed `192.168.evil.com`, and disallowed HTTP methods (`DELETE`, `PUT`). |
| `companion_server.rs` | `pairing_code_is_single_use_and_high_entropy` | Pairing codes are cryptographically random, valid once, and rejected on replay. |
| `companion_server.rs` | `host_and_origin_validation_blocks_dns_rebinding_and_cross_origin` | Blocks DNS rebinding (`evil.com`) and cross-origin CSRF requests while allowing valid LAN/loopback hosts. |
| `companion_server.rs` | `rate_limiter_blocks_after_threshold` | Per-IP rate limiter rejects excessive attempts after configured threshold. |
| `db.rs` | `migrates_legacy_unversioned_db_cleanly` | Legacy v1.0.0 SQLite DB without `schema_migrations` migrates cleanly to v2 while preserving all existing conversations, messages, and settings. |
| `db.rs` | `move_messages_rejects_empty_and_updates_count` | Rejects invalid empty reassignment and atomically updates target conversation message counts. |
| `db.rs` | `companion_session_lifecycle_and_revocation` | Verifies session creation (SHA-256 hash storage), validation, revocation, and rejection of revoked tokens. |
| `db.rs` | `refuses_to_reset_completed_settings` | Configured settings can never be overwritten by first-run defaults. |
| `db.rs` | `restores_a_damaged_database_from_backup` | A corrupted database is restored from the rolling backup. |
| `export.rs` | `sanitizes_names_without_allowing_paths` | Suggested file names cannot contain paths or forbidden characters. |
| `diagnostics.rs` | `redacts_api_keys_and_query_secrets` | Strips `AIza...`, `sk-...`, `GOCSPX-...`, `ya29...`, and secret query parameters from diagnostic output. |
| `diagnostics.rs` | `handles_hebrew_utf8_truncation_safely` | Truncates multi-byte Hebrew strings cleanly on UTF-8 character boundaries without panicking. |
| `secrets.rs` | `rejects_invalid_secret_keys_and_non_allowlisted_placeholders` | Enforces allowlisted secret key identifiers. |
| `capture.rs` | `crop_and_compress_clamps_normalized_coords_and_rejects_tiny_regions` | Clamps normalized coordinates safely and rejects accidental tiny/degenerate selections. |

### Frontend / AI Orchestration Tests (`npm test` — 23 Tests)
| Test File | Tests | What It Verifies |
| :--- | :--- | :--- |
| `src/shared/__tests__/securityAndConstants.test.ts` | 3 | `isSafeExternalUrl` scheme allowlist (blocking `javascript:`, `file:`, `data:`), `redactClientSecrets` scrubbing, and opt-in Companion default (`false`). |
| `src/services/ai/__tests__/aiReliability.test.ts` | 8 | Deterministic fallback selection, verified-model ordering, non-retryable auth failures, SSE parsing, malformed topic JSON handling, and safe cancellation behavior. |
| `src/services/ai/__tests__/usageTracker.test.ts` | 4 | Hebrew/English token estimation, local/free zero-cost & cloud model pricing (including regression test ensuring `gemini-*` is not misclassified as `mini`), HTTP error classification, and daily/monthly aggregation. |

## 3. Continuous Integration (`.github/workflows/ci.yml`)

Every pull request and push to `main` runs:
1. `npm ci` (lockfile-enforced)
2. `npx tsc --noEmit`
3. `npm test`
4. `npm run build:all` (Companion PWA + Desktop Vite)
5. `cargo fmt --check`
6. `cargo clippy -- -D warnings`
7. `cargo test --lib`
8. Windows full Tauri + `SunSyncCapture.exe` compilation check (no production API keys required in CI).

## 4. Hardware-Specific Manual Verification Matrix (Windows)

The following interactions depend on physical Windows hardware, GPU drivers, or mobile LAN devices and must be manually verified before publishing a release:

- [ ] **Multi-monitor mixed DPI (100% + 125% / 150%) & negative coordinates:** Trigger <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>&#96;</kbd> across secondary monitor left of primary; verify crop aligns precisely with selection.
- [ ] **Fullscreen YouTube / Zoom overlay behavior:** Trigger region capture while YouTube is fullscreen; verify SunSync appears above the video **without** surfacing the Windows Taskbar until clicked.
- [ ] **Windows Pen / Stylus workflow:** Click pen top button mapped to `SunSyncCapture.exe`; verify single-instance capture triggers cleanly and stylus drag scrolls chat without accidental text selection.
- [ ] **Screen-Share Exclusion (`WDA_EXCLUDEFROMCAPTURE`):** Share full desktop in Zoom/Teams; verify SunSync panel is invisible to viewers.
- [ ] **Companion Pairing & Wi-Fi Switch on Physical iPhone/Android:**
  1. Enable Companion in Settings, scan QR on phone, verify pairing succeeds and `?pair=` disappears from URL bar.
  2. Switch PC Wi-Fi network; verify Companion server auto-restarts and updates IP/QR (or click **Refresh QR & Network**).
  3. Revoke device in Settings; verify phone WebSocket disconnects immediately and requires re-pairing.
- [ ] **Portable Data Preservation:** Run `scripts/package-release.ps1` with existing `release/portable/data/sunsync.db`; verify conversations and settings survive packaging intact.
