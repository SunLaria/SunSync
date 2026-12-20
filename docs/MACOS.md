# SunSync on macOS

Status: **beta** — SunSync is developed and tested mainly on Windows. The macOS build works but has had limited testing on real Macs, so expect rough edges; feedback and diagnostics are very welcome (see the end of this page).

## Building
- On a Mac: `npm run package:mac` → `release-mac/SunSync-macOS-universal.dmg` (Intel + Apple Silicon).
- Without a Mac: the `macos-build` job in `.github/workflows/ci.yml` builds the DMG on a GitHub macOS runner and uploads it as the `SunSync-macOS` artifact.

## First launch (unsigned build)
No Apple Developer ID is used (ad-hoc signature only). Open the DMG, drag SunSync to Applications, then **right-click → Open** once.
If macOS says the app is damaged: `xattr -dr com.apple.quarantine /Applications/SunSync.app`.
Grant **System Settings → Privacy & Security → Screen Recording** to SunSync, then restart the app.

## What differs from Windows
| Area | macOS behavior |
| :--- | :--- |
| Secrets | macOS Keychain |
| Floating panel | Accessory app (no Dock icon) + visible on all Spaces |
| Hide from screen sharing | `set_content_protected` (NSWindow sharingType) |
| Save dialog / image clipboard | `osascript` |
| Default toggle hotkey | `Control+Shift+Tab` (⌘⇧Tab is reserved by macOS) |
| PDF export | `WKWebView.createPDF` → one continuous page with selectable text (no page breaks) |
| Keyboard language | Carbon input sources (read + cycle layouts) |
| Subscription (CLI) login | Works the same as on Windows with the official `claude`, `codex` and `agy` CLIs |
| Not available | Pen helper (`SunSyncCapture`/`SunSyncOpen`), Win+H voice typing |

## Checklist for the tester
1. App starts, tray icon appears, panel shows.
2. Capture hotkey → Screen Recording permission → region select → answer.
3. Retina + multi-monitor: selected region matches what was captured.
4. Panel stays above a full-screen app (e.g. full-screen Safari).
5. API key survives restart (Keychain). Save image / copy image work.

## Sending logs back (for the tester)
1. Open SunSync → Settings → "Usage, Backup & Diagnostics".
2. Press **Run Mac self-test** (it asks for Screen Recording the first time — allow it, then press it again).
3. Try the features in the checklist above, especially: capture, PDF export (save a chat as PDF), keyboard-language button, save/copy image.
4. Press **Export Diagnostics** and send the saved `.json` file. It contains no API keys, tokens, screenshots or chat text.
5. If the app does not even start: send `~/Library/Application Support/com.sunsync.ai/sunsync.log`, and a screenshot of the error.
