<div align="center">

<img src="docs/images/sunsync-icon.png" alt="SunSync Icon" width="88" height="88" />

# SunSync

**Ultra-lightweight Universal AI Screen Assistant Overlay for Windows (macOS in beta) — capture and analyze anything on any screen (YouTube, IDEs, PDFs, browsers, apps, or live Zoom lectures) with global hotkeys, Windows Stylus/Pen support, and Real-Time Phone Companion Sync.**

[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Native_Backend-000000?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React 18](https://img.shields.io/badge/React-18_+_TypeScript-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![Windows 10/11](https://img.shields.io/badge/Windows-10_%2F_11-0078D6?style=for-the-badge&logo=windows&logoColor=white)](#installation--quick-start)

[🇮🇱 עברית](#hebrew) · [🇺🇸 English](#english) · [⬇️ Releases](https://github.com/SunLaria/SunSync/releases)

<br />

<img src="docs/media/sunsync-demo.gif" alt="SunSync demo: capture a lecture slide, get an explanation, pin windows, ask for a PDF and fix a code bug" width="92%" />

<p dir="rtl"><b>עוזר AI שצף מעל כל חלון ב-Windows: לוכדים, מקבלים תשובה, מצמידים ושומרים כ-PDF, בלי לעזוב את מה שעושים.</b></p>

**Capture → answer → pin → PDF, without leaving what you are doing.** [Watch the full-quality video](docs/media/sunsync-demo.mp4)

</div>

---

<a id="hebrew"></a>
<div dir="rtl">

## 🇮🇱 עברית

### למה SunSync?

בין אם אתה צופה **בסרטון YouTube במסך מלא**, מדבג קוד ב-**VS Code**, קורא **PDF או מאמר**, גולש בדפדפן, או נמצא **בהרצאה חיה בזום / Teams** — מעבר חלונות, חיתוך צילומי מסך והדבקה בצ׳אט בדפדפן שוברים את הרצף והריכוז.

**SunSync** רצה בשקט ב-System Tray של Windows (צריכת CPU אפסית, פתיחה מיידית בלי הבהובים) וצפה בצורה חלקה מעל **כל תוכנה או וידאו במסך מלא** — כך שבלחיצת כפתור אחת (מקלדת או עט סטיילוס) אפשר ללכוד כל אזור על המסך ולקבל הסבר מיידי, להעתיק/לשמור את התמונה, לסנכרן בזמן אמת לטלפון (**Companion LIVE**), ולשמור הכל מסודר בתיקיות נושא מתקפלות.

---

### 📸 ככה זה נראה

צילומים של התוכנה עצמה מעל דפי הדגמה (התשובות המוצגות הן תוכן לדוגמה). [לצפייה בסרטון](docs/media/sunsync-demo.mp4)

| לכידה בלחיצה אחת | תשובה ליד החומר |
| :---: | :---: |
| <img src="docs/images/demo-capture.png" alt="בחירת אזור במסך ותפריט פעולות מהירות" /> | <img src="docs/images/demo-answer.png" alt="הסבר בצ׳אט עם נוסחה ותרשים" /> |
| **חלוניות צמודות** | **סיכום ב-PDF** |
| <img src="docs/images/demo-pinned.png" alt="שתי חלוניות צמודות ליד הצ׳אט" /> | <img src="docs/images/demo-pdf.png" alt="כרטיס PDF ותצוגה מקדימה בחלונית" /> |

<img src="docs/images/demo-code.png" alt="SunSync מצביע על באג בעורך קוד" />

### 🆕 חדש בגרסה 1.1.3

- **🖼️ איכות לכידה לבחירתכם:** חסכונית, מאוזנת, גבוהה או מקורית, בהגדרות ← לכידה.
- **➗ מתמטיקה מכל ספק AI:** כל צורות הכתיבה הנפוצות של LaTeX מוצגות כנוסחאות, כולל כימיה, פיזיקה ויחידות, בצ׳אט, בנייד וב-PDF.
- **🧠 רמת חשיבה גם במנוי:** הכפתור עובד עכשיו גם עם Claude, Codex ו-Gemini דרך ה-CLI.
- **📱 Companion משופר:** מתג "פתח צ׳אט גם במחשב", כפתור עצירה אדום בזמן תשובה, ושמירת תמונות ותרשימים למכשיר.
- **🖊️ סימון טקסט בעט** עם כפתור העתקה (נוסחאות מועתקות כ-LaTeX), והזזת הצ׳אט באצבע.
- **🚀 שיחות ארוכות נפתחות מהר וגוללים אותן חלק:** נטענות קודם ההודעות האחרונות, והישנות נבנות ברקע, בלי קפיצות ובלי "קיר" בגלילה למעלה.

### 🆕 חדש בגרסה 1.1.2

- **🔑 מתחברים עם המנוי שלכם (CLI):** Claude, ChatGPT (Codex) ו-Gemini דרך ה-CLI הרשמי שכבר מחובר אצלכם. בלי טוקנים: SunSync לא רואה סיסמאות, מריצה את ה-CLI בלי כלים ובלי גישה לקבצים, ולעולם לא עוברת למודל אחר בלי ידיעתכם. כדאי לוודא שהשימוש תואם לתנאי המנוי שלכם.
- **🧭 מקום אחד להתחברות:** כל ספק נפתח לחלונית קטנה עם האפשרויות שלו (מפתח API, Google Cloud OAuth, מנוי), תג **מחובר** וכפתור **התנתק** בשתי לחיצות. הגדרה מהירה חדשה עם שלוש בחירות ברורות.
- **⚡ לכידה מהירה בהרבה:** צילום המסכים במקביל, הרקע המוקפא מוכן מיד אחרי שהחלון כבר על המסך, וגרירת הבחירה חלקה יותר. ההסבר "גרור… Esc" מופיע במסך שבו העכבר נמצא.
- **🍎 macOS (בטא):** התוכנה רצה גם ב-macOS, בשלבי בטא. פרטים ב-[docs/MACOS.md](docs/MACOS.md).
- **🛠️ תיקון:** מפתח API תקין שהמכסה שלו נגמרה כבר לא נחשב "לא תקין", הוא נשמר עם הודעה ברורה.

| אשף הגדרה מהירה | חלונית "איך להתחבר" (אנגלית) |
| :---: | :---: |
| <img src="docs/images/preview-connect-wizard-he.png" alt="אשף הגדרה מהירה עם שלוש דרכי התחברות" /> | <img src="docs/images/preview-connect-dialog-en.png" alt="Connect dialog with API key and subscription options" /> |

### 🆕 חדש בגרסה 1.1

- **📄 מבקשים PDF ומקבלים PDF:** כותבים "תשלח לי סיכום ב-PDF" ומקבלים כרטיס קובץ עם כפתורי **הצצה** ו-**הורד** (טקסט שניתן לסימון, עברית מימין לשמאל, טבלאות, נוסחאות ותרשימים; הקובץ נוצר מקומית במחשב).
- **🖼️ חלוניות תמונה צמודות:** אפשר להשאיר עד שש לכידות או תרשימים פתוחים ליד הצ׳אט בזמן ששואלים עליהם.
- **💾 שמירה בשם:** אתם בוחרים לאיזו תיקייה לשמור תמונות, תרשימים וגיבויים.
- **🛡️ הגנה על המידע:** גיבוי ושחזור אוטומטיים של מסד הנתונים, וכשל בטעינה לעולם לא מאפס את ההגדרות.

### ✨ יכולות עיקריות

- **⚡ חלון צף אוניברסלי (Floating HUD) מעל כל אפליקציה ומסך מלא:** עובד חלק מעל YouTube במסך מלא, VS Code, קבצי PDF, דפדפנים וזום — **בלי להקפיץ את שורת המשימות של Windows** ובלי לסגור חלונות או חלוניות שמתחתיו.
- **🤖 תמיכה מאוחדת בכל ספקי ה-AI + רמת חשיבה ותקרת תקציב:** **Google Gemini** (התחברות Google OAuth 2.0 PKCE *או* מפתח API), **OpenAI**, **Anthropic Claude**, **OpenRouter**, **DeepSeek**, ו-**AI מקומי 100% אופליין** (**Ollama / LM Studio**) — עם בדיקת תקינות לפני שמירה, גילוי מודלים אוטומטי, **בורר רמת חשיבה** (`Auto` / `Low` / `Medium` / `High` / `Extra-High`) למודלים תומכים (בהגדרות ובלחיצה מהירה בצ׳אט), **סטטוס טוקנים ותקרת הוצאה חודשית מקומית ($)** עם הגנת Hard Stop, התאוששות אוטומטית מתקיעות ומעבר חכם בין מודלים.
- **📊 תרשימי זרימה וגרפים וקטוריים (`Mermaid` + `SVG`) + נוסחאות וקוד:** רינדור וקטורי מאובטח וחד של **גרפים של פונקציות, תרשימי זרימה, עצים ודיאגרמות** ישירות בצ׳אט וב-Companion (כולל הגדלה בלחיצה, הורדת `.svg`, צפייה בקוד מקור ומתג אופציונלי להזרקת הנחיית גרפים בהגדרות לחיסכון בטוקנים), לצד **KaTeX / LaTeX**, הדגשת קוד ויישור RTL/LTR אוטומטי.
- **🎯 לכידת מסך חדה ומהירה מכל מקום (ריבוי מסכים ו-DPI מעורב):**
  - קיצור לכידה גלובלי (<span dir="ltr"><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>&#96;</kbd></span>) ופתיחה/הסתרה מיידית של הצ׳אט מכל מקום (<span dir="ltr"><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd></span>) עם **פוקוס מקלדת מיידי** לשורת הכתיבה (גם בריבוי מסכים).
  - לכידות אזור ב-PNG חד ללא איבוד איכות (לטקסט קטן, קוד ונוסחאות) וכפתורי **העתק** (איכות מקורית ל-OneNote/Word/WhatsApp) ו-**שמור** (PNG/JPG) ישר מתפריט הלכידה בלי לקרוא ל-AI.
  - בחירה בין **הקפאת מסך** ל-**מסך חי**, פעולת ברירת מחדל אוטומטית בשחרור העט, וגרירת קבצים מבחוץ (תמונות, PDF, קוד וטקסט).
- **🖊️ תמיכה מלאה בעט/סטיילוס, הקלדה קולית ושפת מקלדת:** זיהוי אוטומטי של עט מחובר, שתי תוכניות ייעודיות להגדרות העט (**`SunSyncCapture.exe`** ו-**`SunSyncOpen.exe`**), גלילה טבעית בצ׳אט עם העט, **הקלדה קולית של Windows** (<span dir="ltr"><kbd>Win</kbd> + <kbd>H</kbd></span>), כפתור שפת מקלדת חיה (`עב` / `EN`), **ביטול חשיבה (`✕`)**, **המשך** ו-**חוזר**.
- **📱 אפליקציית Companion מאובטחת לטלפון/טאבלט (`● LIVE`):** שרת LAN מובנה (כבוי כברירת מחדל עד הפעלה), צימוד חד-פעמי מאובטח באמצעות **QR או קוד 6 ספרות** (עובד מושלם גם מאפליקציית מסך הבית באייפון), סנכרון אוטומטי במעבר רשת Wi-Fi, וניהול/ניתוק מכשירים.
- **🗂️ היסטוריה חכמה עם תיקיות מתקפלות (Collapsible Folders):** סיווג אוטומטי של שיחות לנושאים אחרי השלמת התשובה (0ms המתנה) ותיקיות נושא שנפתחות ומתקפלות בלחיצה — גם במחשב וגם ב-Companion.
- **🎨 ערכות עיצוב (זכוכית מודרנית / קלאסי) במצב כהה ובהיר:** כולל **KaTeX / LaTeX**, הדגשת קוד, יישור RTL/LTR אוטומטי והחרגה משיתוף מסך (`WDA_EXCLUDEFROMCAPTURE`).

---

### ⬇️ הורדה והפעלה מהירה

ניתן להוריד את הגרסה האחרונה מעמוד ה-**[Releases](https://github.com/SunLaria/SunSync/releases)** בשתי גרסאות:

1. **גרסת Portable ללא התקנה (`SunSync-Portable.zip`):** חילוץ והפעלה מיידית של `SunSync.exe` — כל ההיסטוריה וההגדרות נשמרות בתיקייה המקומית `./data/`.
2. **קובץ התקנה מלא ל-Windows (`SunSync-Setup.exe` או `SunSync.msi`):** התקנה נקייה עם קיצור בתפריט ההתחלה והפעלה אוטומטית עם Windows.

**macOS (בטא):** אפשר לבנות DMG אוניברסלי לא חתום (`npm run package:mac` או דרך ה-CI). הוראות ושינויים ידועים ב-[docs/MACOS.md](docs/MACOS.md).

*להסברים על אבטחה, בנייה מקוד המקור ופתרון תקלות ראו את [החלק באנגלית](#english). הפרויקט מופץ ברישיון [MIT](LICENSE).*

</div>

---

<a id="english"></a>
## 🇺🇸 English

### Why SunSync?

Whether you're watching a **fullscreen YouTube tutorial**, debugging code in **VS Code**, reading a dense **PDF or research paper**, browsing the web, or sitting in a **live Zoom/Teams lecture**, constantly alt-tabbing, cropping screenshots, and pasting into a browser breaks your flow.

**SunSync** runs quietly in your Windows System Tray (< 1% CPU when idle, instant zero-flicker wake-up) and floats effortlessly over **any application or fullscreen video** on Windows — turning any code block, formula, chart, error message, or slide on your screen into an instant AI answer with **one click of a global hotkey or Windows Stylus/Pen button**, optional **Phone/Tablet Companion streaming (`● LIVE`)**, and **collapsible topic-organized chat history**.

---

### 📸 See It in Action

Screenshots of the running app over demo pages (the answers shown are sample content).

#### 1. Capture anything with one hotkey
Press <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>&#96;</kbd> (or your **Windows Pen button**), drag over any part of the screen and pick **Copy**, **Save**, or an AI quick action.

<div align="center">
  <img src="docs/images/demo-capture.png" alt="Region selection over a lecture slide with the quick action menu" width="92%" />
</div>

#### 2. Get the answer beside what you are reading
Formulas, diagrams and code render right in the floating chat, with one-tap follow-ups.

<div align="center">
  <img src="docs/images/demo-answer.png" alt="Chat explaining binary search with a formula and a flow diagram next to the slide" width="92%" />
</div>

#### 3. Pin captures and diagrams
Keep up to six of them open, each where you put it, and they hide and show together with the chat.

<div align="center">
  <img src="docs/images/demo-pinned.png" alt="Two pinned windows, a captured slide and a diagram, beside the chat" width="92%" />
</div>

#### 4. Ask for a PDF
Peek at it in its own window beside the chat, then save it wherever you like.

<div align="center">
  <img src="docs/images/demo-pdf.png" alt="PDF summary card in the chat with the document previewed in a floating window" width="92%" />
</div>

#### 5. Debug code without switching windows
Capture the editor and ask in your own words.

<div align="center">
  <img src="docs/images/demo-code.png" alt="SunSync pointing out an off-by-one bug over a code editor" width="92%" />
</div>

#### 4. Dark & Light Themes — Modern Frosted Glass & Classic Cards
Switch effortlessly between **Modern Frosted Glass** and **Classic Cards**, in both **Dark** and **Light** modes — complete with native **Windows Voice Typing** (<kbd>Win</kbd> + <kbd>H</kbd>), live keyboard language switcher (`עב` / `EN`), inline **Cancel Thinking (`✕`)**, **Continue**, and compact **Retry** controls.

<div align="center">
  <img src="docs/images/preview-themes.png" alt="SunSync Dark Glass, Light Glass, and Dark Classic themes side-by-side" width="90%" />
</div>

#### 5. Built for Windows Stylus / Pen Workflows
Use a Surface, Lenovo, or Wacom stylus directly over any app: bind **`SunSyncCapture.exe`** to capture and **`SunSyncOpen.exe`** to toggle the floating chat HUD, scroll responses naturally with the pen, and long-press to select text.

<div align="center">
  <img src="docs/images/preview-stylus-workflow.jpg" alt="Student using a Windows digital stylus pen on a 2-in-1 laptop with SunSync HUD and Phone Companion" width="90%" />
</div>

#### 6. Real-Time Phone / Tablet Companion (`● LIVE` Sync)
Want to keep your PC screen 100% unobstructed? Scan the built-in QR code (or enter the one-time **6-digit pairing code** in an iOS/Android Home Screen PWA) on the same Wi-Fi network. Capture anything silently on your PC while answers stream live to your phone — complete with collapsible History folders, Copy, Retry, Continue, Cancel Thinking, `- A +` font sizing, Glass/Classic themes, and remote follow-up questions.

<div align="center">
  <img src="docs/images/preview-companion-sync.png" alt="Unobstructed PC screen synced live to SunSync Companion on smartphone" width="90%" />
</div>

#### 7. Native Windows Pen Settings & Zero-Click Workflow
When a pen/stylus digitizer is detected on your Windows PC, SunSync unlocks a dedicated **Pen** tab with 1-click registration of both **`SunSyncCapture.exe`** and **`SunSyncOpen.exe`** into **Windows Pen & Windows Ink Settings**, custom default post-selection actions, and output routing preferences.

<div align="center">
  <img src="docs/images/preview-pen-settings.png" alt="SunSync Pen & Stylus configuration tab inside Settings" width="90%" />
</div>

---

### 🆕 New in 1.1.3
- **🖼️ Capture quality of your choice** — Economy, Balanced, High or Original, in Settings → Capture.
- **➗ Math from every AI provider** — all common LaTeX notations render as formulas, including chemistry, physics and units, in the chat, on the phone and in PDFs.
- **🧠 Thinking level for subscriptions** — the thinking button now works with the Claude, Codex and Gemini CLIs.
- **📱 Better companion** — an "Also open the chat on the PC" switch, a red stop button while answering, and saving images and diagrams to the phone.
- **🖊️ Select text with the pen** and copy it (formulas as LaTeX); move the chat with a finger.
- **🚀 Long conversations open fast and scroll smoothly** — the latest messages are built first and the older ones in the background, with no jumps and no wall when you scroll up.

### 🆕 New in 1.1.2
- **🔑 Connect with your own subscription (CLI)** — use your Claude, ChatGPT (Codex) or Gemini plan through the official CLI you already signed in to. No tokens: SunSync never sees passwords, runs the CLI without tools or file access, and never silently switches models. Make sure your usage fits your plan's terms.
- **🧭 One place to connect** — each provider opens a small dialog with its options (API key, Google Cloud OAuth, subscription), a **Connected** badge and a two-step **Disconnect**. The first-run wizard now offers three clear choices.
- **⚡ Much faster capture** — monitors are grabbed in parallel, the frozen backdrop is prepared after the overlay is already visible, and dragging the selection is smoother. The hint bar follows your pointer across monitors.
- **🍎 macOS (beta)** — SunSync also runs on macOS. It is in beta; see [docs/MACOS.md](docs/MACOS.md).
- **🛠️ Fix** — a valid API key whose quota is used up is no longer reported as "invalid"; it is saved with a clear message.

<div align="center">
  <img src="docs/images/preview-connect-wizard-en.png" alt="First-run wizard: subscription (CLI), API key or local AI" width="46%" />
  <img src="docs/images/preview-connect-dialog-en.png" alt="Connect dialog with API key and subscription options" width="46%" />
</div>

### 🆕 New in 1.1
- **📄 Ask for a PDF, get a PDF** — "send me a PDF summary" returns a file card with Preview and Download buttons (selectable text, Hebrew RTL, tables, formulas and diagrams; generated locally).
- **🖼️ Pinned image windows** — keep up to six captures or diagrams open beside the chat while you ask about them.
- **💾 Save As** — you choose the folder for images, diagrams and backups.
- **🛡️ Safer data** — automatic database backup and restore; a failed load never resets your settings.

### ✨ Key Features

| Category | Capabilities |
| :--- | :--- |
| **⚡ Ultra-Lightweight Native HUD** | Built with **Tauri v2 (Rust)** + **SQLite** + **Windows Credential Manager**. Permanent zero-flicker floating HUD (`WS_EX_NOACTIVATE` + `WS_EX_TOPMOST`) that floats cleanly above **any app or fullscreen video (YouTube, Zoom, games, browsers)** without waking the Windows Taskbar or dismissing popups underneath. |
| **🤖 Unified Multi-Provider AI** | Switch anytime between **Google Gemini** (Native Desktop Google OAuth 2.0 PKCE *or* API Key), **OpenAI**, **Anthropic Claude**, **OpenRouter**, **DeepSeek**, and **100% Offline Local AI** (**Ollama / LM Studio**). Verify-before-save credentials, automatic model discovery, **Thinking Effort** control (`Auto` / `Low` / `Medium` / `High` / `Extra-High`) for reasoning models, **Local Token Usage & Monthly Spending Cap ($)** with Hard Stop protection, mid-stream stall recovery, and deterministic priority fallback. |
| **🎯 Universal DPI-Aware Multi-Monitor Capture** | Works across every monitor, mixed DPI scaling (100% / 125% / 150%), and negative coordinates. Crisp lossless fast-PNG region captures for sharp text/code/LaTeX, **Freeze Screen** or **Live Screen** mode, instant lossless **Copy** & **Save** image buttons, automatic keyboard focus into chat on open/capture, and external-file Drag & Drop (images, PDFs, code, text). |
| **🖊️ Native Windows Pen, Voice & Hotkeys** | Global capture (<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>&#96;</kbd>), global open/toggle (<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd>), auto-detected pen support with **`SunSyncCapture.exe`** + **`SunSyncOpen.exe`**, native **Windows Voice Typing** (<kbd>Win</kbd> + <kbd>H</kbd>), and live silent keyboard language switcher (`עב` / `EN`). |
| **🧠 Smart Topic Routing & Collapsible Folders** | Automatically categorizes completed exchanges into **collapsible topic folders** (in both Desktop & Companion) without delaying your answers, keeping related chats together and archiving previous topics cleanly. |
| **🎨 Frosted Glass & Classic Themes** | Switch anytime between **Modern Glass** and **Classic Cards**, in both **Dark** and **Light** modes — on both PC and Companion. |
| **📐 Interactive Graphs, Diagrams, Math & Code** | Native sanitized **SVG** & **Mermaid** vector rendering (function plots, flowcharts, trees, algorithms — with 1-click Lightbox zoom, `.svg` download, source toggle & optional prompt toggle in Settings) + **KaTeX** LaTeX (`$...$` / `$$...$$`) + syntax-highlighted code blocks + automatic RTL/LTR (`dir="auto"`) + full **English & Hebrew** UI + `- A +` typography control + **Exclude from Screen Share** (`WDA_EXCLUDEFROMCAPTURE`). |

---

### ⬇️ Installation & Quick Start

Download the latest release from the **[Releases](https://github.com/SunLaria/SunSync/releases)** page — available in **two formats**:

1. **Portable Edition (`SunSync-Portable.zip`) — Zero Install:**
   - Extract anywhere and run `SunSync.exe`.
   - All local history & settings stay self-contained inside `./data/`.
2. **Windows Installer (`SunSync-Setup.exe` or `SunSync.msi`):**
   - Clean 1-click Windows installation with Start Menu shortcut and optional Windows Auto-Start.

**macOS (beta):** an unsigned universal DMG can be built with `npm run package:mac` or by the CI job. Setup notes and known differences are in [docs/MACOS.md](docs/MACOS.md).

---

### 🔐 Security, Privacy & Companion Pairing

- **Local-First Architecture:** All conversation history and screenshots are stored locally in SQLite (WAL mode). Zero telemetry, zero mandatory cloud servers.
- **Credential Isolation:** API keys and Google OAuth tokens are stored exclusively in **Windows Credential Manager** and never leave the Rust backend (`ai_proxy.rs` enforces provider-to-host allowlists and blocks HTTP redirects).
- **Secure-by-Default LAN Companion:** Disabled by default on fresh installs. Enabling Companion in **Settings -> Mobile / Companion** generates a short-lived, single-use cryptographic **QR + 6-digit pairing code** (`POST /api/pair`) exchanged for a revocable SHA-256-hashed session token. Manage and revoke paired devices anytime in Settings. Automatic Wi-Fi detection restarts the server and refreshes the QR when your network changes.
- **Portable Mode Note:** Portable builds store chats/settings in `./data/sunsync.db`, while API keys remain safely in the host PC's Windows Credential Manager (moving the folder never exports your keys).

See [SECURITY.md](SECURITY.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), and [docs/PRIVACY_AND_DATA_FLOW.md](docs/PRIVACY_AND_DATA_FLOW.md) for full details.

---

### 🛠️ Build & Test from Source

**Prerequisites:** Windows 10/11 (x64), [Node.js 20+](https://nodejs.org/), [Rust](https://rustup.rs/), and Windows C++ Build Tools.

```powershell
# 1. Install dependencies from lockfile
npm ci

# 2. Run type checking, Vitest frontend tests, Rust security/unit tests, and Clippy
npx tsc --noEmit
npm test
cargo test --lib --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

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
- **More documentation:** [Architecture](docs/ARCHITECTURE.md) · [Testing](docs/TESTING.md) · [Database Migrations](docs/DATABASE_MIGRATIONS.md) · [Release Process](docs/RELEASE_PROCESS.md) · [Known Limitations](docs/KNOWN_LIMITATIONS.md)

### 📄 License

SunSync is released under the [MIT License](LICENSE). All third-party Rust and npm dependencies are open-source (MIT / Apache-2.0 / BSD / ISC).

---

<div align="center">
  <sub>Built with Rust, Tauri v2, React, TypeScript & Tailwind CSS.</sub>
</div>
