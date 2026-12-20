# SunSync on macOS

Status: **experimental, never run on real hardware yet** — built to be verified by a tester with a Mac.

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
| Not available | Pen helper (`SunSyncCapture`/`SunSyncOpen`), Win+H voice typing, keyboard-language cycling, **PDF export** |

## Checklist for the tester
1. App starts, tray icon appears, panel shows.
2. Capture hotkey → Screen Recording permission → region select → answer.
3. Retina + multi-monitor: selected region matches what was captured.
4. Panel stays above a full-screen app (e.g. full-screen Safari).
5. API key survives restart (Keychain). Save image / copy image work.
