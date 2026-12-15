# Performance & Resource Baseline — SunSync

All measurements below were collected directly on the target Windows hardware from the compiled **SunSync v1.0.0** release binary (`release/portable/SunSync.exe`). No benchmark numbers were fabricated or extrapolated.

## 1. Measurement Environment

| Parameter | Measured Value |
| :--- | :--- |
| **Operating System** | Microsoft Windows 11 Pro (`10.0.26300`, x64) |
| **Processor** | 11th Gen Intel(R) Core(TM) i7-1195G7 @ 2.90GHz (8 logical processors) |
| **System Memory** | 15.7 GB RAM |
| **Rust Profile** | `release` (`lto = true`, `opt-level = "s"`, `strip = true`, `panic = "abort"`) |
| **Portable SQLite DB Tested** | Real user DB (`release/portable/data/studylens.db` — `1,216,512 bytes` / `1.16 MiB`, migrated v1 -> v2) |

## 2. Measured Build & Artifact Footprints

| Metric / Artifact | Measured Value |
| :--- | :--- |
| **Full Packaging Pipeline (`scripts/package-release.ps1`)** | `260.85 s` (`4m 21s`) end-to-end (Companion + Desktop + `SunSyncCapture.exe` + Tauri Release + MSI + NSIS + Portable ZIP + SHA-256) |
| **Frontend Vite Build (`dist/`)** | `8.62 s` (`main.js`: `850.63 kB` / `248.56 kB` gzip; `index.js`: `172.59 kB` / `56.69 kB` gzip; `overlay.js`: `8.05 kB` / `3.47 kB` gzip; CSS: `75.07 kB` / `17.20 kB` gzip) |
| **`SunSync.exe` (Release Binary)** | `8,611,328 bytes` (`8.21 MiB`) |
| **`SunSyncCapture.exe` (Windows Pen Helper)** | `205,824 bytes` (`201 KiB`) |
| **`SunSync-Setup.exe` (NSIS Installer)** | `5,212,986 bytes` (`4.97 MiB`) |
| **`SunSync.msi` (MSI Installer)** | `6,524,928 bytes` (`6.22 MiB`) |
| **`SunSync-Portable.zip` (Clean Portable Archive)** | `6,179,286 bytes` (`5.89 MiB`) |

## 3. Measured Runtime & Resource Footprint (`SunSync.exe`)

Measured by launching `release/portable/SunSync.exe` with `-WorkingDirectory release\portable`, waiting 4–5 seconds for full tray, WebView2, SQLite migration, and Companion initialization, and sampling Windows process counters (`Get-Process`):

| Metric | Measured Value | Notes |
| :--- | :--- | :--- |
| **Startup + Init Cumulative CPU Time (4s post-launch)** | `0.219 s` | Includes SQLite v1->v2 migration, tray icon setup, and Companion startup |
| **Idle Working Set RAM (Rust Host Process)** | `33.45 – 33.77 MB` | WebView2 shared browser runtime processes are managed separately by Windows |
| **Idle Private Memory (Rust Host Process)** | `7.89 MB` | Compact native Rust memory footprint |
| **Idle CPU Delta (3-second quiet window)** | `0.0000 s` | Effectively 0% idle CPU while sitting in System Tray |
| **Threads / Handles (Idle)** | `22 threads` / `423 handles` | Includes Tokio runtime + 4s Wi-Fi IP watcher + Axum server |
| **Companion `/api/health` Local Response Latency** | `57 ms` | First cold PowerShell `Invoke-WebRequest` loopback round-trip on `127.0.0.1:17842` |
| **Rust Unit & Security Test Suite (`cargo test --lib`, 13 tests)** | `0.01 s` execution | Includes SQLite in-memory migration, session hashing, capture crop, and proxy tests |
| **Frontend Vitest Suite (`npm test`, 15 tests)** | `1.15 s` total (`35 ms` test execution) | Runs in Node without browser startup overhead |

## 4. Methodology & Known Measurement Limitations

- **Not measured in automated benchmarks (requires interactive hardware or live paid API calls):**
  - Multi-monitor 4K mixed-DPI screenshot capture wall-clock latency (depends on active physical monitors and GPU/DWM composition).
  - External AI Time-To-First-Token (TTFT) and streaming tokens/sec (dominated by external provider network latency and model load; not benchmarked against paid APIs).
  - Large-scale (>10,000 messages) SQLite query latency or multi-client simultaneous Companion Wi-Fi stress tests.
- **Bundle Size Observation:** `dist/assets/main-*.js` (`850.63 kB` raw / `248.56 kB` gzip) exceeds Vite's default 500 kB chunk warning primarily because KaTeX, Highlight.js, and Lucide icons are bundled into the main chunk. Lazy-loading `SettingsModal` and splitting syntax-highlighting grammars via `rollupOptions.output.manualChunks` is a straightforward P2 optimization for a future release.
