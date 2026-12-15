# Contributing to SunSync

Thank you for your interest in contributing to **SunSync**!

## Development Prerequisites

- **OS:** Windows 10/11 (x64) — required for Win32 overlay, stylus/pen APIs, Windows Credential Manager, and MSI/NSIS bundling.
- **Node.js:** v20+ (`npm` with `package-lock.json`).
- **Rust:** Stable MSVC toolchain (`rustup` + Visual Studio C++ Build Tools).
- **WebView2 Runtime:** Pre-installed on Windows 11 and modern Windows 10.

## Local Setup

```powershell
# 1. Install frontend dependencies from lockfile
npm ci

# 2. Run automated frontend & Rust tests
npx tsc --noEmit
npm test
cargo test --lib --manifest-path src-tauri/Cargo.toml

# 3. Build Companion PWA (required before Tauri dev/build embeds assets)
npm run build:companion

# 4. Run full desktop app in dev mode
npm run tauri:dev
```

## Validation Checklist Before Opening a PR

1. `npx tsc --noEmit` passes with zero errors.
2. `npm test` passes (Vitest unit & security tests).
3. `npm run build:all` builds both `companion-dist/` and `dist/` cleanly.
4. `cargo test --lib --manifest-path src-tauri/Cargo.toml` passes all Rust tests.
5. `cargo fmt --manifest-path src-tauri/Cargo.toml --check` is clean.
6. No secrets, personal `.db` files, screenshots, or `release/` artifacts are committed.

## Architectural Guidelines

- **Keep secrets in Rust:** Never expose raw API keys or OAuth tokens to the WebView frontend or persist them in SQLite / `localStorage`.
- **Validate at the Rust boundary:** Treat IPC arguments and Companion HTTP/WS inputs as untrusted.
- **Preserve RTL & bilingual support:** All user-facing UI strings must support both Hebrew (`he`, RTL) and English (`en`, LTR).
- **Preserve existing user data:** Any SQLite schema change must be an additive, transactional migration in `src-tauri/src/db.rs` (`schema_migrations`) with a corresponding migration unit test.
- **Hooks ordering:** In modal components (`SettingsModal.tsx`, etc.), keep all React hooks unconditionally above early returns.

## Licensing Notice

Please note that this repository does not currently contain a `LICENSE` file. Before submitting substantial third-party contributions, please check with the repository owner regarding licensing terms.
