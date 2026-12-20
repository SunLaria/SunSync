//! macOS-only helpers. They use `osascript` (always present on macOS) so there are no extra
//! native crates to maintain: a native "Save As" sheet and PNG clipboard copy.

use image::RgbaImage;
use std::path::PathBuf;
use std::process::Command;

/// Shows the native macOS "Save As" panel. Returns `None` when the user cancels.
/// Blocking: never call from the UI thread.
pub fn save_dialog(default_name: &str) -> Option<PathBuf> {
    let output = Command::new("osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "tell current application to activate",
            "-e",
            "POSIX path of (choose file name with prompt \"SunSync\" default name (item 1 of argv))",
            "-e",
            "end run",
            default_name,
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None; // cancelled (error -128) or unavailable
    }
    let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!chosen.is_empty()).then(|| PathBuf::from(chosen))
}

/// Puts a PNG on the system clipboard (pasteable into Pages, Notes, Slack, browsers...).
pub fn copy_image_to_clipboard(img: &RgbaImage) -> Result<(), String> {
    let tmp = std::env::temp_dir().join(format!("sunsync-clip-{}.png", uuid::Uuid::new_v4()));
    img.save(&tmp)
        .map_err(|e| format!("Failed preparing clipboard image: {e}"))?;
    let result = Command::new("osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "set the clipboard to (read (POSIX file (item 1 of argv)) as \u{ab}class PNGf\u{bb})",
            "-e",
            "end run",
        ])
        .arg(&tmp)
        .output();
    let _ = std::fs::remove_file(&tmp);
    match result {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) => Err(format!(
            "Clipboard copy failed: {}",
            String::from_utf8_lossy(&o.stderr).trim()
        )),
        Err(e) => Err(format!("Could not run osascript: {e}")),
    }
}

// ============================================================================
// Keyboard input sources (Carbon TIS). Must be called on the main thread.
// ============================================================================

use core_foundation_sys::array::{CFArrayGetCount, CFArrayGetValueAtIndex, CFArrayRef};
use core_foundation_sys::base::{CFRelease, CFTypeRef};
use core_foundation_sys::number::{CFBooleanGetValue, CFBooleanRef};
use core_foundation_sys::string::{kCFStringEncodingUTF8, CFStringGetCString, CFStringRef};
use std::ffi::{c_char, c_void};

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    static kTISPropertyInputSourceID: CFStringRef;
    static kTISPropertyInputSourceType: CFStringRef;
    static kTISPropertyInputSourceIsSelectCapable: CFStringRef;
    static kTISPropertyInputSourceLanguages: CFStringRef;
    static kTISTypeKeyboardLayout: CFStringRef;
    fn TISCopyCurrentKeyboardInputSource() -> CFTypeRef;
    fn TISCreateInputSourceList(properties: *const c_void, include_all_installed: u8) -> CFArrayRef;
    fn TISGetInputSourceProperty(source: CFTypeRef, key: CFStringRef) -> *const c_void;
    fn TISSelectInputSource(source: CFTypeRef) -> i32;
}

unsafe fn cf_to_string(s: CFStringRef) -> Option<String> {
    if s.is_null() {
        return None;
    }
    let mut buf = [0 as c_char; 256];
    if CFStringGetCString(s, buf.as_mut_ptr(), buf.len() as _, kCFStringEncodingUTF8) == 0 {
        return None;
    }
    Some(
        std::ffi::CStr::from_ptr(buf.as_ptr())
            .to_string_lossy()
            .into_owned(),
    )
}

unsafe fn source_string(src: CFTypeRef, key: CFStringRef) -> Option<String> {
    cf_to_string(TISGetInputSourceProperty(src, key) as CFStringRef)
}

unsafe fn source_language(src: CFTypeRef) -> Option<String> {
    let arr = TISGetInputSourceProperty(src, kTISPropertyInputSourceLanguages) as CFArrayRef;
    if arr.is_null() || CFArrayGetCount(arr) == 0 {
        return None;
    }
    cf_to_string(CFArrayGetValueAtIndex(arr, 0) as CFStringRef)
}

/// Maps a BCP-47 language code to the `(code, label)` pair the chat UI shows.
fn language_label(lang: &str) -> (String, String) {
    let code = lang.split(['-', '_']).next().unwrap_or("en").to_ascii_lowercase();
    let label = match code.as_str() {
        "he" => "עב".to_string(),
        other => other.to_ascii_uppercase(),
    };
    (code, label)
}

/// `(code, label)` of the active keyboard layout, e.g. `("he", "עב")`.
pub fn current_keyboard_language() -> (String, String) {
    unsafe {
        let src = TISCopyCurrentKeyboardInputSource();
        if src.is_null() {
            return ("en".into(), "EN".into());
        }
        let lang = source_language(src).unwrap_or_else(|| "en".into());
        CFRelease(src);
        language_label(&lang)
    }
}

/// Switches to the next enabled keyboard layout and returns it.
pub fn cycle_keyboard_language() -> (String, String) {
    unsafe {
        let list = TISCreateInputSourceList(std::ptr::null(), 0);
        if list.is_null() {
            return current_keyboard_language();
        }
        let layout_type = cf_to_string(kTISTypeKeyboardLayout).unwrap_or_default();
        let mut layouts: Vec<(CFTypeRef, String)> = Vec::new();
        for i in 0..CFArrayGetCount(list) {
            let src = CFArrayGetValueAtIndex(list, i) as CFTypeRef;
            let kind = source_string(src, kTISPropertyInputSourceType).unwrap_or_default();
            let selectable = TISGetInputSourceProperty(src, kTISPropertyInputSourceIsSelectCapable)
                as CFBooleanRef;
            if kind == layout_type && !selectable.is_null() && CFBooleanGetValue(selectable) {
                layouts.push((src, source_string(src, kTISPropertyInputSourceID).unwrap_or_default()));
            }
        }

        let current_id = {
            let cur = TISCopyCurrentKeyboardInputSource();
            let id = if cur.is_null() {
                None
            } else {
                let id = source_string(cur, kTISPropertyInputSourceID);
                CFRelease(cur);
                id
            };
            id.unwrap_or_default()
        };

        let result = if layouts.len() < 2 {
            None
        } else {
            let pos = layouts.iter().position(|(_, id)| *id == current_id).unwrap_or(0);
            let (next, _) = layouts[(pos + 1) % layouts.len()];
            if TISSelectInputSource(next) == 0 {
                Some(language_label(&source_language(next).unwrap_or_else(|| "en".into())))
            } else {
                None
            }
        };
        CFRelease(list as CFTypeRef);
        result.unwrap_or_else(current_keyboard_language)
    }
}

// ============================================================================
// Native PDF export (WKWebView.createPDF — selectable text, Hebrew RTL, one tall page)
// ============================================================================

/// Starts `createPDF` on the given WKWebView (must run on the main thread — call it from
/// `WebviewWindow::with_webview`). The result is reported through `tx`.
pub fn create_pdf(
    webview_ptr: *mut c_void,
    path: PathBuf,
    tx: tokio::sync::oneshot::Sender<Result<(), String>>,
) {
    use block2::RcBlock;
    use objc2_foundation::{NSData, NSError};
    use objc2_web_kit::WKWebView;
    use std::sync::Mutex;

    if webview_ptr.is_null() {
        let _ = tx.send(Err("No web view available for PDF export".into()));
        return;
    }
    let wk: &WKWebView = unsafe { &*(webview_ptr as *const WKWebView) };
    let tx = Mutex::new(Some(tx));
    let handler = RcBlock::new(move |data: *mut NSData, err: *mut NSError| {
        let result = match unsafe { data.as_ref() } {
            Some(d) => std::fs::write(&path, d.to_vec())
                .map_err(|e| format!("Could not write the PDF: {e}")),
            None => Err(match unsafe { err.as_ref() } {
                Some(e) => format!("PDF rendering failed: {}", e.localizedDescription()),
                None => "PDF rendering failed".to_string(),
            }),
        };
        if let Some(tx) = tx.lock().ok().and_then(|mut g| g.take()) {
            let _ = tx.send(result);
        }
    });
    unsafe { wk.createPDFWithConfiguration_completionHandler(None, &handler) };
}

// ============================================================================
// Platform self-test (results go to the redacted diagnostics log)
// ============================================================================

fn command_output(program: &str, args: &[&str]) -> String {
    Command::new(program)
        .args(args)
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|e| format!("unavailable ({e})"))
}

/// Facts a tester cannot easily report by hand. Never includes personal data.
pub fn system_summary() -> String {
    format!(
        "macOS {} ({}), model {}",
        command_output("sw_vers", &["-productVersion"]),
        std::env::consts::ARCH,
        command_output("sysctl", &["-n", "hw.model"]),
    )
}
