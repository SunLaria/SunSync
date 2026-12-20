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
