# Known Limitations & Future Roadmap — SunSync

## 1. Known Limitations

### Security & Networking
1. **LAN Companion Plaintext HTTP/WS:** Companion serves over local HTTP and WebSocket (`ws://`) on the user's private Wi-Fi network. Self-signed TLS certificates are blocked by iOS Safari and Android Chrome unless the user manually installs a custom root CA profile. Companion is disabled by default (`companionEnabled = false`) and should only be used on trusted private networks.
2. **Unsigned Windows Binaries:** No Windows Authenticode code-signing certificate is currently configured. Windows SmartScreen may warn on first launch; verify downloads using `checksums.sha256`.
3. **No Built-in `LICENSE` File Yet:** The repository intentionally omits a `LICENSE` file pending explicit owner selection (see Licensing Recommendations in `README.md` and `docs/PRODUCTION_READINESS_REPORT.md`).

### Platform & Hardware
4. **Windows Only (x64):** Deep Win32 integrations (`WDA_EXCLUDEFROMCAPTURE`, `HWND_TOPMOST` fullscreen detection, Windows Pen digitizer APIs, `SunSyncCapture.exe`, Windows Credential Manager) target Windows 10/11 exclusively.
5. **DRM-Protected Video Streams:** In Live Screen Capture mode, hardware-protected DRM streams (e.g., Netflix, protected YouTube movies) may render black due to OS/browser HDCP protection; Freeze mode or standard lecture platforms (Zoom, Teams, standard YouTube, PDFs) work normally.
6. **Local AI Usage Cost Estimates:** Token counts and USD estimates in **Usage & Diagnostics** are conservative local approximations when provider streaming responses do not emit exact `usage` metadata. Local models (Ollama / LM Studio) and `:free` models always report `$0.00`.

### Engineering / Tooling Environment Notes
7. **`cargo-clippy` Local Component:** On developer machines where the optional `clippy` rustup component is not installed locally, Clippy runs automatically in GitHub Actions CI (`.github/workflows/ci.yml`).
8. **Remaining Large Frontend Views:** While `SettingsModal.tsx` was modularized by extracting `CompanionSecurityCard.tsx` and `DiagnosticsAndUsageCard.tsx`, further decomposition of `SettingsModal.tsx` (provider forms), `ChatView.tsx`, and `CompanionApp.tsx` remains an incremental maintainability opportunity.

---

## 2. Future Feature Roadmap (Prioritized)

| Priority | Feature | User Value | Effort | Security / Maintenance Notes |
| :--- | :--- | :--- | :--- | :--- |
| **P1** | **Conversation Export to Markdown & PDF** | High (exam prep & sharing study notes with KaTeX math) | Medium | Purely local rendering; sanitize HTML before PDF print. |
| **P1** | **Signed Auto-Updater (Tauri Updater Plugin)** | High (seamless security patches) | Medium | Requires signing keypair + Authenticode cert; strict signature verification mandatory. |
| **P2** | **Course-Based Knowledge Organization & Full-Text Search (SQLite FTS5)** | High (finding past formulas across semesters) | Medium | Additive SQLite `v3` migration with FTS5 virtual table; 100% local. |
| **P2** | **AI Lecture Summaries & Flashcard Generation** | High (active recall from captured slides) | Medium | Uses existing provider orchestrator & deterministic structured output schemas. |
| **P3** | **Local Semantic Search (Embeddings via Ollama / Local ONNX)** | Medium–High | High | Keep optional and local-first to avoid bloating the ~5 MB core binary. |
| **P3** | **Optional Local HTTPS Companion (mDNS + Local CA Wizard)** | Medium (encrypted LAN Companion for campus Wi-Fi) | High | Requires explicit opt-in UX for mobile certificate trust; avoid fragile workarounds. |
| **P3** | **macOS Support** | Medium | High | Requires macOS ScreenCaptureKit, Keychain, and notarization pipeline. |
