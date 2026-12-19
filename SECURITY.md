# Security Policy — SunSync

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.x     | Yes       |

## Reporting a Vulnerability

If you discover a security vulnerability in SunSync, please **do not open a public GitHub issue** with exploit details.

Instead, report it privately via GitHub Security Advisories on `https://github.com/SunLaria/SunSync` or contact the repository owner (`sunlaria12@gmail.com`) with:
- A clear description of the vulnerability and affected component(s).
- Minimal reproduction steps or proof-of-concept.
- Potential impact and any suggested remediation.

We aim to acknowledge reports within 72 hours and provide a remediation timeline once reproduced.

---

## Security Architecture Summary

### 1. Local-First Credential Isolation (`src-tauri/src/secrets.rs` & `src-tauri/src/ai_proxy.rs`)
- API keys and OAuth tokens are stored in **Windows Credential Manager** (`keyring` crate with `windows-native` backend) and are never persisted in SQLite, `localStorage`, logs, or exported diagnostics.
- Raw secrets remain inside the Rust backend. The WebView frontend passes only placeholder tokens (`__SECRET:key__`), which Rust resolves **only after validating**:
  1. HTTP method is `GET` or `POST`.
  2. Target URL scheme is `https` (or `http` strictly for explicit local providers such as `127.0.0.1` / `localhost` / private LAN).
  3. Target host matches the strict provider-to-host allowlist for that specific credential (`constants::approved_hosts_for_secret`). Cross-provider credential forwarding (e.g., sending a Google API key to an attacker host or another provider) is rejected.
  4. HTTP redirects are disabled (`reqwest::redirect::Policy::none()`) on the shared proxy client so credentials can never leak across 30x redirects.
  5. Cloud metadata endpoints (`169.254.169.254`, link-local ranges, spoofed hostnames like `192.168.evil.com`) are rejected using parsed `std::net::IpAddr` checks rather than prefix matching.

### 2. Secure-by-Default LAN Companion (`src-tauri/src/companion_server.rs`)
- **Opt-in by default** on fresh installations (`companionEnabled = false`). Users must explicitly enable LAN Companion in Settings.
- **Zero unauthenticated access:** Every sensitive REST endpoint (`/api/conversations`, `/api/conversations/:id/messages`, `/api/conversations/:id/followup`, `/api/conversations/:id/regenerate`, `/api/attachments/:id`) and the WebSocket endpoint (`/ws`) require a valid paired device session. Leaving PIN empty no longer grants unauthenticated access.
- **Single-use cryptographic pairing:** Scanning the QR code or entering the short-lived pairing code exchanges a 5-minute single-use code via `POST /api/pair` for a high-entropy bearer session token. Only the SHA-256 hash of the session token is stored in SQLite (`companion_sessions` table).
- **Device management & live revocation:** Paired devices are listed in Settings and can be revoked individually or all at once. Revoking a session marks it revoked in SQLite and immediately terminates any active WebSocket connections for that session.
- **Abuse & CSRF/DNS-rebinding defenses:**
  - Strict `Host` and `Origin` header validation (loopback + RFC1918 private LAN + matching server port).
  - Per-IP rate limiting on `/api/pair` (8 attempts/min) and AI-triggering endpoints `/followup` & `/regenerate` (12 requests/min) with bounded in-memory state.
  - 64 KiB JSON body cap and max 16 concurrent WebSocket clients.
  - Query pairing parameter (`?pair=...`) is stripped immediately from browser history via `window.history.replaceState`.
- **Transport caveat:** Local LAN Companion currently serves over HTTP/WS on the user's private Wi-Fi network because mobile OS browsers reject self-signed TLS certificates without manual CA installation. Users should only enable Companion on trusted private Wi-Fi networks and revoke devices when finished.

### 3. Content Security Policy & Least-Privilege Tauri Capabilities
- Production WebView enforces an explicit CSP in `src-tauri/tauri.conf.json` (`default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'`).
- Window capabilities are split into least-privilege files:
  - `src-tauri/capabilities/main.json` (`main` window)
  - `src-tauri/capabilities/overlay.json` (`capture-overlay` window — no autostart, no external opener)
  - `src-tauri/capabilities/viewer.json` (pinned image window — events, drag and resize only)
  - `src-tauri/capabilities/print.json` (hidden, short-lived PDF render window)
- Files are written only to a path the user picks in the Windows **Save As** dialog.
- External links opened via `openUrl` are validated through `isSafeExternalUrl()` (`https:` / `http:` / `ms-settings:` allowlist).

### 4. Portable Mode Credential Behavior
- Portable mode (`release/portable/SunSync.exe`) stores SQLite conversations, settings, and attachments in `./data/sunsync.db` next to the executable.
- **Credentials remain in the current Windows user's Credential Manager**, NOT inside `./data/`. Moving the portable folder to another PC transfers conversations/settings without exporting your API keys or OAuth tokens.

### 5. Redacted Diagnostics
- The built-in diagnostic export (`diagnostics_export`) redacts API keys (`AIza...`, `sk-...`, `GOCSPX-...`, `ya29...`), URL secret query parameters, and base64 image payloads, and excludes conversation contents, screenshots, pairing codes, and session tokens.
