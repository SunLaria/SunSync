<div align="center">

<img src="docs/images/sunsync-icon.png" alt="SunSync Icon" width="88" height="88" />

# SunSync

**Ultra-lightweight Universal AI Study Assistant Overlay for Windows — built for live Zoom lectures, Stylus/Pen workflows, Multi-Monitor setups, and Real-Time Phone Companion Sync.**

[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Native_Backend-000000?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React 18](https://img.shields.io/badge/React-18_+_TypeScript-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![Windows 10/11](https://img.shields.io/badge/Windows-10_%2F_11-0078D6?style=for-the-badge&logo=windows&logoColor=white)](#installation--quick-start)

[🇺🇸 English](#-english) · [🇮🇱 עברית](#-עברית) · [⬇️ Releases](../../releases)

<br />

<img src="docs/images/preview-zoom-overlay.png" alt="SunSync floating glass overlay over a live university Zoom Probability lecture" width="92%" />

</div>

---

<a id="-english"></a>
## 🇺🇸 English

### Why SunSync?

During a fast-paced university Zoom lecture, switching tabs, cropping screenshots, pasting into a browser, and losing your place on the slide breaks your focus.

**SunSync** lives quietly in your Windows System Tray (< 1% CPU when idle, instant wake-up) and turns any formula, proof, graph, or code block on your screen into an instant AI explanation — with **one click of your Windows Stylus/Pen button or global hotkey**, optional **zero-clutter Companion streaming to your phone/tablet**, and **automatic vision-based topic organization**.

---

### 📸 Real App Previews

#### 1. Instant Region Capture, Copy/Save & Cursor-Anchored Stylus Quick Menu
Press `Ctrl + Shift + \`` (or click your **Windows Pen button**), drag around any formula or graph across any monitor, and tap **Copy** (lossless clipboard), **Save** (PNG/JPG), or an AI quick action — or set a **Default Action** to send automatically the moment you lift the pen.

<div align="center">
  <img src="docs/images/preview-region-capture.png" alt="SunSync region selection and cursor-anchored quick menu with Copy and Save buttons over a Zoom Algorithms lecture" width="90%" />
</div>

#### 2. Dark & Light Themes — Modern Frosted Glass & Classic Cards
Switch effortlessly between **Modern Frosted Glass** and **Classic Cards**, in both **Dark** and **Light** modes — complete with aligned Voice Typing (`Win + H`), live keyboard language switcher (`עב` / `EN`), inline **Cancel Thinking (`✕`)**, **Continue**, and compact **Retry** controls.

<div align="center">
  <img src="docs/images/preview-themes.png" alt="SunSync Dark Glass, Light Glass, and Dark Classic themes side-by-side" width="90%" />
</div>

#### 3. Built for Windows Stylus / Pen Workflows
Use a Surface, Lenovo, or Wacom stylus directly during live lectures: bind **`SunSyncCapture.exe`** to capture and **`SunSyncOpen.exe`** to toggle the floating chat HUD, scroll responses naturally with the pen, and long-press to select text.

<div align="center">
  <img src="docs/images/preview-stylus-workflow.jpg" alt="Student using a Windows digital stylus pen on a 2-in-1 laptop with SunSync HUD and Phone Companion" width="90%" />
</div>

#### 4. Real-Time Phone / Tablet Companion (`● LIVE` Sync)
Want to keep your lecture screen 100% unobstructed? Scan the built-in QR code (or enter the one-time **6-digit pairing code** in an iOS/Android Home Screen PWA) on the same Wi-Fi network. Capture slides silently on your PC while step-by-step LaTeX solutions stream live to your second screen — complete with Copy, Retry, Continue, Cancel Thinking, `- A +` font sizing, Glass/Classic themes, and remote follow-up questions.

<div align="center">
  <img src="docs/images/preview-companion-sync.png" alt="Unobstructed Zoom Linear Algebra lecture on PC synced live to SunSync Companion on smartphone" width="90%" />
</div>

#### 5. Native Windows Pen Settings & Zero-Click Workflow
When a pen/stylus digitizer is detected on your Windows PC, SunSync unlocks a dedicated **Pen** tab with 1-click registration of both **`SunSyncCapture.exe`** and **`SunSyncOpen.exe`** into **Windows Pen & Windows Ink Settings**, custom default post-selection actions, and output routing preferences.

<div align="center">
  <img src="docs/images/preview-pen-settings.png" alt="SunSync Pen & Stylus configuration tab inside Settings" width="90%" />
</div>

---

### ✨ Key Features

| Category | Capabilities |
| :--- | :--- |
| **⚡ Ultra-Lightweight Native Core** | Built with **Tauri v2 (Rust)** + **SQLite** + **Windows Credential Manager** (never stores plaintext keys). Single-instance tray app (~5 MB installer) where left-click always toggles the app cleanly and right-click opens the tray menu. |
| **🤖 Unified Multi-Provider AI** | Switch anytime between **Google Gemini** (Native Desktop Google OAuth 2.0 PKCE *or* API Key), **OpenAI**, **Anthropic Claude**, **OpenRouter**, **DeepSeek**, and **100% Offline Local AI** (**Ollama / LM Studio**). Automatic live model discovery & priority fallback on startup. |
| **🎯 DPI-Aware Multi-Monitor Capture** | Handles mixed DPI scaling (100% / 125% / 150%) and negative monitor coordinates. Choose **Freeze Screen** (catch fast slides) or **Live Screen** (keep video running underneath). Universal Drag & Drop for images, PDFs, code, and text. |
| **🖊️ Native Windows Pen & Voice Support** | Automatically detects integrated & external pens (Windows Ink, Surface, Lenovo, Wacom). One-click registration of **`SunSyncCapture.exe`** (capture) and **`SunSyncOpen.exe`** (open/toggle chat) + `Ctrl + Shift + Tab` global toggle + **Windows Voice Typing (`Win + H`)** + live keyboard language switcher (`עב` / `EN`). |
| **🧠 Vision-Aware Smart Topic Routing** | Inspects each newly captured screenshot against your active chat's topic: keeps related slides in the same conversation, or opens a freshly titled chat for a new subject while archiving the previous one cleanly in History. |
| **🎨 Frosted Glass & Classic Themes** | Choose between **Modern Glass** (frosted translucent overlay & editorial answers) and **Classic Cards**, in both **Dark** and **Light** modes — on both PC and Companion. |
| **📐 Academic Rendering & Bilingual UX** | Full Markdown + **KaTeX** LaTeX (`$...$` / `$$...$$`) + syntax-highlighted code blocks with 1-click Copy + automatic RTL/LTR (`dir="auto"`) + full **English & Hebrew** UI + `- A +` typography control + **Exclude from Screen Share** (`WDA_EXCLUDEFROMCAPTURE`). |

---

### ⬇️ Installation & Quick Start

Download the latest release from the **[Releases](../../releases)** page — available in **two formats**:

1. **Portable Edition (`SunSync-Portable.zip`) — Zero Install:**
   - Extract anywhere and run `SunSync.exe`.
   - All local history & settings stay self-contained inside `./data/`.
2. **Windows Installer (`SunSync-Setup.exe` or `SunSync.msi`):**
   - Clean 1-click Windows installation with Start Menu shortcut and optional Windows Auto-Start.

---

### 🔐 Security, Privacy & Companion Pairing

- **Local-First Architecture:** All conversation history and screenshots are stored locally in SQLite (WAL mode). Zero telemetry, zero mandatory cloud servers.
- **Credential Isolation:** API keys and Google OAuth tokens are stored exclusively in **Windows Credential Manager** and never leave the Rust backend (`ai_proxy.rs` enforces provider-to-host allowlists and blocks HTTP redirects).
- **Secure-by-Default LAN Companion:** Disabled by default on fresh installs. Enabling Companion in **Settings -> Companion** generates a short-lived, single-use cryptographic QR pairing code (`POST /api/pair`) exchanged for a revocable SHA-256-hashed session token. Manage and revoke paired devices anytime in Settings. Automatic Wi-Fi detection restarts the server and refreshes the QR when your network changes.
- **Portable Mode Note:** Portable builds store chats/settings in `./data/studylens.db`, while API keys remain safely in the host PC's Windows Credential Manager (moving the folder never exports your keys).

See [SECURITY.md](SECURITY.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), and [docs/PRIVACY_AND_DATA_FLOW.md](docs/PRIVACY_AND_DATA_FLOW.md) for full details.

---

### 🛠️ Build & Test from Source

**Prerequisites:** Windows 10/11 (x64), [Node.js 20+](https://nodejs.org/), [Rust](https://rustup.rs/), and Windows C++ Build Tools.

```powershell
# 1. Install dependencies from lockfile
npm ci

# 2. Run type checking, Vitest frontend tests, and Rust security/unit tests
npx tsc --noEmit
npm test
cargo test --lib --manifest-path src-tauri/Cargo.toml

# 3. Run in development mode
npm run build:companion
npm run tauri dev

# 4. Build BOTH Portable (.zip) and Windows Installers (.exe + .msi) + SHA-256 checksums
powershell -ExecutionPolicy Bypass -File scripts/package-release.ps1
```

Build outputs (`SunSync-Setup.exe`, `SunSync.msi`, `SunSync-Portable.zip`, `checksums.sha256`, `release-manifest.json`) are collected automatically inside `./release/`.

---

### 🔧 Troubleshooting

- **Companion not connecting after switching Wi-Fi:** SunSync automatically detects Wi-Fi changes within ~4 seconds and restarts the Companion server. You can also click **Refresh QR & Network** in **Settings -> Companion** and re-scan.
- **Window lost off-screen after disconnecting a monitor:** Right-click the SunSync tray icon and select **Reset Window Position**.
- **Exporting diagnostics / backups:** Open **Settings -> Usage & Diagnostics** to run SQLite integrity checks, export all chats as JSON, or copy a redacted diagnostic report (automatically stripped of keys, tokens, and screenshots).
- **More documentation:** [Architecture](docs/ARCHITECTURE.md) · [Testing](docs/TESTING.md) · [Database Migrations](docs/DATABASE_MIGRATIONS.md) · [Release Process](docs/RELEASE_PROCESS.md) · [Known Limitations](docs/KNOWN_LIMITATIONS.md) · [Production Readiness Report](docs/PRODUCTION_READINESS_REPORT.md)

### 📄 License Status

No `LICENSE` file has been applied yet pending repository owner selection (recommended options: **MIT** for maximum open-source adoption, **Apache-2.0** for explicit patent grants, or **GPL-3.0** to keep derivatives open-source). All third-party Rust and npm dependencies are open-source (MIT / Apache-2.0 / BSD / ISC).

---

<a id="-עברית"></a>
<div dir="rtl">

## 🇮🇱 עברית

### למה SunSync?

באמצע הרצאה מהירה בזום, מעבר בין חלונות, חיתוך צילומי מסך, הדבקה בדפדפן ואיבוד הריכוז בשקף שוברים את רצף הלמידה.

**SunSync** רצה בשקט ב-System Tray של Windows (צריכת CPU אפסית במצב המתנה והתעוררות מיידית), ומאפשרת להפוך כל נוסחה, הוכחה, גרף או קטע קוד על המסך להסבר אקדמי מסודר — **בלחיצת כפתור אחת בעט הסטיילוס או במקלדת**, עם אפשרות לסנכרון חי ישירות לטלפון/טאבלט (**Companion LIVE**) בלי להסתיר את מסך ההרצאה, ומיון שיחות אוטומטי חכם לפי נושא התמונה.

---

### ✨ יכולות עיקריות

- **⚡ קלילה ומהירה במיוחד (Tauri v2 + Rust):** קובץ התקנה ~5 MB, מסד נתונים SQLite מקומי, ושמירת מפתחות מאובטחת ב-Windows Credential Manager (לעולם לא נשמרים כטקסט גלוי).
- **🤖 תמיכה מאוחדת בכל ספקי ה-AI:** **Google Gemini** (התחברות עם חשבון Google דרך OAuth 2.0 PKCE *או* מפתח API חינמי ב-AI Studio), **OpenAI**, **Anthropic Claude**, **OpenRouter**, **DeepSeek**, ו-**AI מקומי 100% אופליין** (**Ollama / LM Studio**) — עם עדכון מודלים אוטומטי בכל הפעלה ומעבר חכם בין מודלים לפי סדר עדיפויות.
- **🎯 לכידת מסך מתקדמת (ריבוי מסכים ו-DPI מעורב):**
  - בחירה בין **הקפאת מסך** (לתפיסת שקפים שמתחלפים מהר) לבין **מסך חי** (הווידאו ממשיך לרוץ מאחורי הבחירה).
  - **תפריט פעולות צף ליד הסמן/העט** (ניתן להתאמה אישית והוספת פעולות) **או** בחירת **פעולת ברירת מחדל** שנשלחת אוטומטית ברגע שמשחררים את העט!
  - גרירה ושחרור (Drag & Drop) של תמונות, קובצי PDF, קוד וטקסט ישירות לצ׳אט.
- **🖊️ הגדרות עט חכמות ל-Windows:** זיהוי אוטומטי של עט/סטיילוס מחובר, רישום פעולת **`SunSync Capture`** (`SunSyncCapture.exe`) בלחיצה אחת ופתיחה ישירה של הגדרות העט של Windows לחיבור כפתור העט לצילום המסך המיוחד.
- **📱 אפליקציית Companion לטלפון/טאבלט (LIVE Sync):** שרת מקומי מובנה ברשת הביתית + סריקת QR. התשובות זורמות בזמן אמת לטלפון עם כפתור **`LIVE`** (אדום כשמחובר, אפור כשמנותק), העתקה מותאמת ל-iPhone ו-Android, ניסיון חוזר, הגדלת/הקטנת פונט (`- A +`), ובחירה האם להקפיץ את הצ׳אט גם במחשב או להעביר ישירות לטלפון.
- **🎨 ערכות עיצוב לבחירה (זכוכית מודרנית / קלאסי):** החלפה חופשית בהגדרות (במחשב וב-Companion) בין עיצוב זכוכית חלבית מודרני לבין עיצוב הכרטיסיות הקלאסי, במצב כהה או בהיר.
- **🧠 זיהוי נושא חכם מתוך התמונה:** התוכנה מזהה את הנושא האקדמי מתוך צילום המסך ומשווה אותו לנושא הצ׳אט הפתוח — אם זה אותו נושא היא ממשיכה באותו צ׳אט, ואם עברת לקורס/נושא חדש היא פותחת צ׳אט חדש עם כותרת מתאימה ושומרת את הקודם בהיסטוריה.
- **📐 עיצוב אקדמי מושלם לעברית ואנגלית:** תמיכה מלאה ב-Markdown, נוסחאות **LaTeX / KaTeX**, הדגשת קוד עם העתקה בלחיצה, יישור RTL/LTR אוטומטי לכל פסקה, והחרגה משיתוף מסך בזום (`WDA_EXCLUDEFROMCAPTURE`).

---

### ⬇️ הורדה והפעלה מהירה

ניתן להוריד את הגרסה האחרונה מעמוד ה-**[Releases](../../releases)** בשתי גרסאות:

1. **גרסת Portable ללא התקנה (`SunSync-Portable.zip`):** חילוץ והפעלה מיידית של `SunSync.exe` — כל ההיסטוריה וההגדרות נשמרות בתיקייה המקומית `./data/`.
2. **קובץ התקנה מלא ל-Windows (`SunSync-Setup.exe` או `SunSync.msi`):** התקנה נקייה עם קיצור בתפריט ההתחלה והפעלה אוטומטית עם Windows.

</div>

---

<div align="center">
  <sub>Built with Rust, Tauri v2, React, TypeScript & Tailwind CSS.</sub>
</div>
