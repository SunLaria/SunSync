# Release Process & Packaging — SunSync

SunSync distributes **both** a Zero-Install Portable ZIP and native Windows Installers (NSIS `.exe` + WiX `.msi`) via `scripts/package-release.ps1`.

## 1. Automated Packaging Pipeline

Run from the repository root on Windows x64:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/package-release.ps1
```

### What `scripts/package-release.ps1` Does
1. **Clean Shutdown:** Gracefully stops any running `SunSync.exe` instance so binaries and SQLite files are unlocked.
2. **Safe Portable Data Preservation (`try / finally`):** If `release/portable/data/` exists (containing your local conversations & settings), it is backed up to an isolated temporary directory and guaranteed to be restored inside a `finally` block even if compilation or bundling fails.
3. **Frontend & Companion Production Builds:** Builds `companion-dist/` (`npm run build:companion`) and desktop `dist/` (`npm run build`).
4. **Native Windows Helper Compilation:** Compiles `SunSyncCapture.exe` (Windows Pen / Stylus launcher).
5. **Tauri Release Build:** Compiles `src-tauri` in optimized release mode (`lto = true`, `opt-level = "s"`, `strip = true`, `panic = "abort"`) and generates NSIS (`SunSync-Setup.exe`) and MSI (`SunSync.msi`) installers.
6. **Clean Portable Assembly (Zero User Data Leakage):** Builds `SunSync-Portable.zip` from a clean staging folder containing ONLY `SunSync.exe`, `SunSyncCapture.exe`, `portable.flag`, and `README.txt` — ensuring personal `./data/` or credentials are **never** accidentally zipped into release archives.
7. **Integrity Manifest & Checksums:**
   - Generates `release/checksums.sha256` (SHA-256 hashes of every distributable artifact).
   - Generates `release/release-manifest.json` (version, build timestamp, git commit, artifact filenames, sizes, and SHA-256 digests).

## 2. Expected Artifacts in `./release/`

| Artifact | Purpose |
| :--- | :--- |
| `SunSync-Setup.exe` | Windows NSIS 1-click installer (Start Menu + optional autostart) |
| `SunSync.msi` | Enterprise/standard Windows MSI installer |
| `SunSync-Portable.zip` | Clean portable archive (no personal data included) |
| `portable/SunSync.exe` | Ready-to-run local portable copy (with user `./data/` restored) |
| `checksums.sha256` | SHA-256 integrity hashes for release verification |
| `release-manifest.json` | Machine-readable release metadata |

## 3. Code Signing Status & Optional Signing Hook

- **Current Status:** Releases are currently **unsigned** (no Authenticode OV/EV certificate configured in this repository). Windows SmartScreen may display an "Unknown publisher" prompt on first execution. Users can verify file integrity against `checksums.sha256`.
- **Optional Code Signing:** When an Authenticode certificate is available (e.g., via Azure Trusted Signing or a `.pfx` certificate stored securely in CI secrets), set `TAURI_SIGNING_PRIVATE_KEY` / Windows `signtool.exe` parameters in `tauri.conf.json` -> `bundle.windows.signCommand` before running `package-release.ps1`. Never commit private keys or `.pfx` files to Git.

## 4. Pre-Release Checklist

1. Verify `npx tsc --noEmit`, `npm test`, and `cargo test --lib` all pass.
2. Run `powershell -ExecutionPolicy Bypass -File scripts/package-release.ps1`.
3. Verify `release/checksums.sha256` and `release/release-manifest.json` are generated cleanly.
4. Perform manual hardware checks listed in `docs/TESTING.md`.
5. Update `CHANGELOG.md` and bump version consistently in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.
6. Publish GitHub Release **only with explicit repository owner authorization**.
