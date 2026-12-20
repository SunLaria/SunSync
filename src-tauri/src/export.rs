//! Saving things to disk ("Save As" dialog), native PDF export via WebView2 `PrintToPdf`,
//! image clipboard copy, and WebView2 renderer-crash recovery.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

use crate::diagnostics;

const PRINTER_LABEL: &str = "printer";
const PDF_RENDER_TIMEOUT: Duration = Duration::from_secs(40);
const MAX_EXPORT_BYTES: usize = 40 * 1024 * 1024;

// ============================================================================
// Native "Save As" dialog
// ============================================================================

/// Strips path separators and characters Windows forbids in file names.
pub fn sanitize_file_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed: String = collapsed
        .trim_matches(|c: char| c == '.' || c == ' ')
        .chars()
        .take(120)
        .collect();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

/// Opens the Windows "Save As" dialog, owned by the window that asked (so it always appears
/// above our TOPMOST panels). Returns `None` when the user cancels.
/// Must run on a blocking thread — never on the UI thread.
#[cfg(windows)]
fn show_save_dialog(owner: isize, default_name: &str) -> Option<PathBuf> {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Controls::Dialogs::{
        GetSaveFileNameW, OFN_EXPLORER, OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST,
        OPENFILENAMEW,
    };

    let ext = Path::new(default_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let filter_text = if ext.is_empty() {
        "All files (*.*)\0*.*\0\0".to_string()
    } else {
        let upper = ext.to_ascii_uppercase();
        format!("{upper} file (*.{ext})\0*.{ext}\0All files (*.*)\0*.*\0\0")
    };
    let filter: Vec<u16> = filter_text.encode_utf16().collect();
    let def_ext: Vec<u16> = ext.encode_utf16().chain(std::iter::once(0)).collect();

    let mut file_buf = vec![0u16; 1024];
    for (slot, ch) in file_buf.iter_mut().zip(default_name.encode_utf16().take(1000)) {
        *slot = ch;
    }

    let mut ofn = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: HWND(owner as *mut _),
        lpstrFilter: PCWSTR(filter.as_ptr()),
        nFilterIndex: 1,
        lpstrFile: PWSTR(file_buf.as_mut_ptr()),
        nMaxFile: file_buf.len() as u32,
        lpstrDefExt: PCWSTR(def_ext.as_ptr()),
        Flags: OFN_EXPLORER | OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
        ..Default::default()
    };

    if !unsafe { GetSaveFileNameW(&mut ofn).as_bool() } {
        return None;
    }
    let len = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
    let chosen = String::from_utf16_lossy(&file_buf[..len]);
    (!chosen.trim().is_empty()).then(|| PathBuf::from(chosen))
}

#[cfg(target_os = "macos")]
fn show_save_dialog(_owner: isize, default_name: &str) -> Option<PathBuf> {
    crate::mac_utils::save_dialog(default_name)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn show_save_dialog(_owner: isize, _default_name: &str) -> Option<PathBuf> {
    None
}

/// Shows the dialog off the UI thread and tells the panel to pause auto-hide meanwhile.
async fn ask_save_path(window: &WebviewWindow, default_name: String) -> Result<Option<PathBuf>, String> {
    #[cfg(windows)]
    let owner = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let owner = 0isize;

    let app = window.app_handle().clone();
    let _ = app.emit("native-dialog", true);
    let chosen = tokio::task::spawn_blocking(move || show_save_dialog(owner, &default_name))
        .await
        .map_err(|e| format!("Save dialog thread error: {e}"));
    let _ = app.emit("native-dialog", false);
    chosen
}

/// Saves arbitrary bytes (image, SVG, JSON…) wherever the user chooses.
#[tauri::command]
pub async fn save_file_with_dialog(
    window: WebviewWindow,
    data_base64: String,
    suggested_name: String,
) -> Result<Option<String>, String> {
    if data_base64.len() > MAX_EXPORT_BYTES {
        return Err("File is too large to save".to_string());
    }
    let bytes = BASE64
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("Invalid file payload: {e}"))?;
    let name = sanitize_file_name(&suggested_name, "sunsync-file");
    let Some(path) = ask_save_path(&window, name).await? else {
        return Ok(None);
    };
    std::fs::write(&path, bytes).map_err(|e| format!("Failed saving file: {e}"))?;
    diagnostics::record("info", "export", "saved file chosen by user");
    Ok(Some(path.to_string_lossy().to_string()))
}

/// Copies a PNG to the Windows clipboard natively. The browser clipboard API refuses to
/// write when the floating panel does not hold keyboard focus, which is the normal HUD state.
#[tauri::command]
pub async fn copy_image_to_clipboard(png_base64: String) -> Result<(), String> {
    if png_base64.len() > MAX_EXPORT_BYTES {
        return Err("Image is too large to copy".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let bytes = BASE64
            .decode(png_base64.as_bytes())
            .map_err(|e| format!("Invalid image payload: {e}"))?;
        let img = image::load_from_memory(&bytes)
            .map_err(|e| format!("Failed decoding image: {e}"))?
            .to_rgba8();
        crate::capture::copy_rgba_to_windows_clipboard(&img)
    })
    .await
    .map_err(|e| format!("Clipboard thread error: {e}"))?
}

// ============================================================================
// PDF export (WebView2 PrintToPdf — real selectable text, native Hebrew RTL)
// ============================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintJob {
    markdown: String,
    title: String,
    rtl: bool,
}

#[derive(Default)]
pub struct PdfState {
    /// Only one export at a time (one hidden printer window).
    busy: tokio::sync::Mutex<()>,
    job: Mutex<Option<PrintJob>>,
    ready: Mutex<Option<oneshot::Sender<Option<String>>>>,
    /// Rendered document height in CSS px (macOS sizes its single-page PDF from it).
    content_height: Mutex<Option<f64>>,
}

#[tauri::command]
pub fn get_print_job(state: tauri::State<'_, PdfState>) -> Option<PrintJob> {
    state.job.lock().ok().and_then(|g| g.clone())
}

/// Called by the hidden print page once fonts, math and diagrams have finished rendering.
#[tauri::command]
pub fn print_job_ready(
    state: tauri::State<'_, PdfState>,
    error: Option<String>,
    content_height: Option<f64>,
) {
    if let Ok(mut g) = state.content_height.lock() {
        *g = content_height;
    }
    if let Some(tx) = state.ready.lock().ok().and_then(|mut g| g.take()) {
        let _ = tx.send(error);
    }
}

#[tauri::command]
pub async fn export_pdf(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, PdfState>,
    markdown: String,
    title: String,
    rtl: bool,
) -> Result<Option<String>, String> {
    if markdown.trim().is_empty() || markdown.len() > 2 * 1024 * 1024 {
        return Err("Nothing to export".to_string());
    }
    let _busy = state
        .busy
        .try_lock()
        .map_err(|_| "A PDF export is already in progress".to_string())?;

    let name = format!("{}.pdf", sanitize_file_name(&title, "SunSync"));
    let Some(path) = ask_save_path(&window, name).await? else {
        return Ok(None);
    };

    let (tx, rx) = oneshot::channel();
    if let Ok(mut g) = state.job.lock() {
        *g = Some(PrintJob { markdown, title, rtl });
    }
    if let Ok(mut g) = state.ready.lock() {
        *g = Some(tx);
    }

    let result = render_and_print(&app, &state, rx, &path).await;

    if let Some(win) = app.get_webview_window(PRINTER_LABEL) {
        let _ = win.destroy();
    }
    if let Ok(mut g) = state.job.lock() {
        *g = None;
    }

    match result {
        Ok(()) => {
            diagnostics::record("info", "export", "PDF saved");
            Ok(Some(path.to_string_lossy().to_string()))
        }
        Err(e) => {
            diagnostics::record("error", "export", format!("PDF export failed: {e}"));
            Err(e)
        }
    }
}

async fn render_and_print(
    app: &AppHandle,
    state: &PdfState,
    ready: oneshot::Receiver<Option<String>>,
    path: &Path,
) -> Result<(), String> {
    if let Some(stale) = app.get_webview_window(PRINTER_LABEL) {
        let _ = stale.destroy();
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    let builder = WebviewWindowBuilder::new(app, PRINTER_LABEL, WebviewUrl::App("print.html".into()))
        .title("SunSync PDF")
        .inner_size(794.0, 1123.0) // A4 at 96 DPI
        .focused(false)
        .skip_taskbar(true);
    // A hidden WKWebView does not lay out reliably: keep it "visible" but far off-screen
    #[cfg(target_os = "macos")]
    let builder = builder.visible(true).position(-30000.0, -30000.0);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.visible(false);
    let printer = builder
        .build()
        .map_err(|e| format!("Failed creating PDF renderer: {e}"))?;

    match tokio::time::timeout(PDF_RENDER_TIMEOUT, ready).await {
        Ok(Ok(None)) => {}
        Ok(Ok(Some(err))) => return Err(err),
        _ => return Err("Timed out while preparing the PDF".to_string()),
    }
    #[cfg(target_os = "macos")]
    {
        // One continuous page as tall as the whole document
        let height = state
            .content_height
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or(1123.0)
            .clamp(400.0, 14000.0);
        let _ = printer.set_size(tauri::LogicalSize::new(794.0, height));
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = state;
    print_to_pdf(&printer, path).await
}

#[cfg(windows)]
async fn print_to_pdf(window: &WebviewWindow, path: &Path) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_7;
    use webview2_com::PrintToPdfCompletedHandler;
    use windows_core::{Interface, HSTRING};

    let (tx, rx) = oneshot::channel::<Result<(), String>>();
    let path = HSTRING::from(path.as_os_str());
    window
        .with_webview(move |webview| {
            let tx = std::sync::Arc::new(Mutex::new(Some(tx)));
            let done = tx.clone();
            let send = move |res: Result<(), String>| {
                if let Some(tx) = done.lock().ok().and_then(|mut g| g.take()) {
                    let _ = tx.send(res);
                }
            };
            let started: windows_core::Result<()> = (|| unsafe {
                let core: ICoreWebView2_7 = webview.controller().CoreWebView2()?.cast()?;
                let on_done = send.clone();
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                    on_done(match hr {
                        Ok(()) if ok => Ok(()),
                        Ok(()) => Err("Could not write the PDF (is the file open elsewhere?)".into()),
                        Err(e) => Err(format!("PrintToPdf failed: {e}")),
                    });
                    Ok(())
                }));
                core.PrintToPdf(&path, None, &handler)
            })();
            if let Err(e) = started {
                send(Err(format!("PDF printing is unavailable: {e}")));
            }
        })
        .map_err(|e| format!("Failed reaching the PDF renderer: {e}"))?;

    tokio::time::timeout(PDF_RENDER_TIMEOUT, rx)
        .await
        .map_err(|_| "Timed out while writing the PDF".to_string())?
        .map_err(|_| "PDF renderer closed unexpectedly".to_string())?
}

#[cfg(target_os = "macos")]
async fn print_to_pdf(window: &WebviewWindow, path: &Path) -> Result<(), String> {
    let (tx, rx) = oneshot::channel::<Result<(), String>>();
    let path = path.to_path_buf();
    window
        .with_webview(move |webview| {
            crate::mac_utils::create_pdf(webview.inner(), path, tx);
        })
        .map_err(|e| format!("Failed reaching the PDF renderer: {e}"))?;
    tokio::time::timeout(PDF_RENDER_TIMEOUT, rx)
        .await
        .map_err(|_| "Timed out while writing the PDF".to_string())?
        .map_err(|_| "PDF renderer closed unexpectedly".to_string())?
}

#[cfg(not(any(windows, target_os = "macos")))]
async fn print_to_pdf(_window: &WebviewWindow, _path: &Path) -> Result<(), String> {
    Err("PDF export is not available on this platform yet (Windows only for now)".to_string())
}

// ============================================================================
// Renderer crash recovery
// ============================================================================

/// If the WebView2 renderer process dies or hangs, the window would stay blank forever.
/// Reload it instead (all chats and settings live in SQLite, so nothing is lost).
pub fn attach_webview_recovery(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        };
        use webview2_com::ProcessFailedEventHandler;

        let label = window.label().to_string();
        let _ = window.with_webview(move |webview| unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                return;
            };
            let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = args {
                    let _ = args.ProcessFailedKind(&mut kind);
                }
                diagnostics::record(
                    "error",
                    "webview",
                    format!("process failed in '{label}' (kind {})", kind.0),
                );
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    if let Some(core) = sender {
                        let _ = core.Reload();
                    }
                }
                Ok(())
            }));
            let mut token = Default::default();
            let _ = core.add_ProcessFailed(&handler, &mut token);
        });
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

#[cfg(test)]
mod tests {
    use super::sanitize_file_name;

    #[test]
    fn sanitizes_names_without_allowing_paths() {
        assert_eq!(sanitize_file_name("..\\..\\evil:name?", "x"), "evil name");
        assert_eq!(sanitize_file_name("סיכום: פרק 3/4", "x"), "סיכום פרק 3 4");
        assert_eq!(sanitize_file_name("  ...  ", "fallback"), "fallback");
    }
}
