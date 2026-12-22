# Changelog

All notable changes to **SunSync** are documented in this file.

## [1.1.3]

### New
- **Capture quality:** Settings -> Capture lets you choose Economy, Balanced (as before), High or Original. Images that would be too large to send are compressed instead of failing.
- **Math from every AI provider:** `\( \)`, `\[ \]`, bare `\begin{align}` blocks and `latex` code blocks now render as formulas, and chemistry (`\ce`), physics (`\dv`, `\pdv`, `\norm`…) and unit (`\SI`) commands are supported in the chat, the phone companion and PDF export.
- **Thinking level for subscriptions:** the thinking button now works with the Claude, Codex and Gemini CLIs.
- **Phone companion:** a switch in the history drawer decides whether answers also open the chat on the PC, the send button turns into a red stop button while an answer is being prepared, and images and diagrams can be saved to the phone.
- The chat and pinned windows can be moved with a finger, and text selected with the pen gets a Copy button (formulas are copied as LaTeX).

### Fixed
- An answer could turn into one long red block when the model wrote `$$` right next to a multi-line formula. Existing messages are displayed correctly too.
- The phone companion showed diagram buttons that only work on the PC (floating window, copy as image). Diagram zoom and download now work on the phone.
- The Gemini CLI's background updater could flash a terminal window. SunSync now turns that updater off for its own calls.
- A double tap on the title bar could leave the chat maximized and zoomed with no way back. The floating windows can no longer be maximized.
- After hiding the chat, its area could stay blocked for the pen and the mouse until the chat was shown and hidden again.
- Scrolling the chat with the pen could lag.
- Opening a long conversation from the history was slow and scrolling it was heavy, in the chat on the PC and in the phone companion: a chat of 200 answers built over 100,000 page elements at once. Now only the latest messages are built when it opens, the older ones are built in the background (a few at a time, sized to what the device can do quickly) and as you scroll up (the view never jumps and you never reach an unbuilt part), and parts of the chat that are off screen are not laid out or painted. In a 204-message conversation with about 2,800 formulas the work on opening dropped from about 4.4 s to under 1 s, and scrolling went from about 30 to 60 frames per second.
- The phone companion no longer disconnects every phone when the PC changes network (a momentary network blip used to restart its server, dozens of times a day); the address and QR code just refresh. The QR code and the address in Settings now use a fixed address by computer name that stays the same on every network, so a paired phone stays connected (the IP address stays as a backup).
- Pairing the same phone again (scanning the QR code more than once) replaces its entry in the connected devices list instead of adding a new one.
- Gemini CLI is detected again on its own (Settings and the model list) instead of only after pressing "test connection", also on a fresh install.
- Scrolling up in a long chat could jump (the page length was guessed for messages not shown yet) and the "latest" button could stop far above the last message, on the phone and on the PC. Messages are now measured as they are built, and the button always ends on the last message.
- Scrolling up fast in the phone companion no longer stops at the top of the built messages: close to it, older messages are built without waiting for the scrolling to stop.
- Very long answers with many formulas no longer stall while they are written: converting the formulas copied the whole message once per formula.
- The pen can no longer drag a selected word away and drop it into a text box while selecting; moving the pen keeps extending the selection.
- Holding the pen to start selecting no longer marks the held word or keeps an earlier selection: the mode starts clean and the selection begins when the pen moves, so there is no need to lift the pen to clear it first.
- Holding the pen on text marked a single word and could not be extended. The same press now goes on into a drag that selects any amount of text and formulas.

### Changed
- Cleaner model list: no "(latest)" suffixes, and Gemini CLI effort variants are one entry controlled by the thinking button.

## [1.1.2]

### New
- **Connect with your subscription (CLI):** use your own Claude, ChatGPT (Codex) or Gemini plan through the official CLI you already signed in to. SunSync never sees passwords or tokens, runs the CLI without tools or file access, and never switches models behind your back (so a quota is never burned on a fallback).
- **One place to connect:** each provider tile opens a small dialog with its options (API key, Google Cloud OAuth, subscription), a **Connected** badge and a two-step **Disconnect** (first click arms the red button, second click disconnects).
- **New first-run wizard:** three clear choices (subscription, API key, local AI) with a pinned result strip and a compact last step that needs no scrolling.
- **macOS (beta):** the app now builds and runs on macOS (Keychain, Screen Recording permission flow, PDF export, keyboard layout). See [docs/MACOS.md](docs/MACOS.md). The pen helpers and voice typing are Windows-only.
- The capture hint now appears on the monitor where your pointer is.
- **In-app updates:** SunSync checks GitHub for a newer release when it starts (switch it off in Settings -> General, or press "Check for updates") and asks whether to update, later, or skip that version. Installed builds update in place; portable builds replace their own files in the app folder. Packages are signed and verified before anything is installed. Your settings, history and keys are never touched.
- **Import chats:** Settings -> Usage & Diagnostics can now import a chat export (JSON). Import only adds chats that are not already there.

### Changed
- **Much faster capture:** the screen is grabbed in parallel per monitor and the frozen backdrop is prepared right after the overlay is already on screen; dragging the selection is smoother.
- The connection check row sits directly under the active-provider card.
- The binary and crate are now named `sunsync` (existing data and saved keys are migrated automatically).

### Fixed
- A valid API key whose quota was used up (HTTP 429) was reported as "invalid" and not saved. It is now saved with a clear "key is valid, quota is used up right now" message.
- Background checks no longer launch the CLIs dozens of times per page load.

## [1.1.0]

### New
- **PDF documents on request:** ask for a summary "as a PDF" and the answer arrives as a file card with **Preview** (opens in its own window beside the chat) and **Download** buttons. The PDF is produced locally by WebView2 (selectable text, Hebrew RTL, tables, KaTeX formulas, Mermaid / SVG diagrams) — nothing is uploaded and no extra library is bundled.
- **Pinned image windows:** pop captures and diagrams out beside the chat, up to six at once; move and resize each one freely. They open and close together with the chat using the same animation, keep their places while open, and return to the default spot after being closed.
- **Save As everywhere:** images, diagrams, diagnostics and chat backups ask where to save instead of going to Downloads.

### Changed
- Sending a capture with a quick action now clears the unsent draft in the composer; **Custom question** keeps it.

### AI providers
- Claude: current models (Opus / Sonnet / Haiku 5.5), adaptive thinking with effort levels, no more rejected request parameters, server-side fallback on declined requests.
- OpenAI GPT-5 and newer reasoning models no longer fail the connection test.
- Long "thinking" pauses are no longer mistaken for a stalled stream; local models get time to load.
- DeepSeek explains that it cannot read images instead of failing with an API error.
- Errors sent in the middle of a stream are shown instead of an empty answer.

### Fixed
- The Windows Taskbar no longer pops up over fullscreen video when the chat or a capture result opens.
- Resizing a floating window could freeze the whole app until it was restarted.
- Mermaid flowchart boxes rendered without their text.
- A pinned window could not be dragged by its title text.
- Copying a captured image failed while the panel did not have keyboard focus.
- The chat could get stuck invisible, so the hotkey showed nothing until a restart.
- The pinned image window slipped behind the chat after being moved over it. Whichever you clicked last now stays on top.
- Typing over fullscreen video no longer raises the Taskbar, including on repeated or double clicks and when closing with the hotkey.
- **Retry** now respects the monthly spending cap.
- Updated KaTeX past advisory GHSA-238p-pmpm-9mq7.

### Data safety
- If saved data cannot be read, SunSync now shows a retry screen instead of the first-run wizard, and refuses to overwrite configured settings with defaults.
- Rolling database backup (`sunsync.db.bak`) with automatic restore of a damaged database.
- A crashed web renderer is reloaded automatically.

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
