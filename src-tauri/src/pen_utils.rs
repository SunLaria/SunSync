use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PenHardwareInfo {
    pub detected: bool,
    pub is_integrated: bool,
    pub is_external: bool,
    pub device_names: Vec<String>,
    pub capture_helper_path: Option<String>,
    pub start_menu_shortcut_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PenSetupResult {
    pub helper_path: String,
    pub shortcut_path: String,
    pub opened_windows_settings: bool,
}

pub fn resolve_capture_helper_path(app: &AppHandle) -> Option<PathBuf> {
    // 1. Next to running executable (Portable & Windows install)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("SunSyncCapture.exe");
            if sibling.exists() {
                return Some(sibling);
            }
        }
    }
    // 2. Inside Tauri bundled resource dir
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("SunSyncCapture.exe");
        if bundled.exists() {
            return Some(bundled);
        }
    }
    None
}

fn start_menu_shortcut_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(
        PathBuf::from(appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join("SunSync Capture.lnk"),
    )
}

#[cfg(target_os = "windows")]
pub fn detect_pen_hardware(app: &AppHandle) -> PenHardwareInfo {
    use windows::Win32::UI::Controls::{
        POINTER_DEVICE_INFO, POINTER_DEVICE_TYPE_EXTERNAL_PEN, POINTER_DEVICE_TYPE_INTEGRATED_PEN,
    };
    use windows::Win32::UI::Input::Pointer::GetPointerDevices;
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_DIGITIZER};

    let digitizer_flags = unsafe { GetSystemMetrics(SM_DIGITIZER) };
    // NID_INTEGRATED_PEN = 0x00000004, NID_EXTERNAL_PEN = 0x00000008
    let mut is_integrated = (digitizer_flags & 0x04) != 0;
    let mut is_external = (digitizer_flags & 0x08) != 0;
    let mut device_names: Vec<String> = Vec::new();

    unsafe {
        let mut count: u32 = 0;
        if GetPointerDevices(&mut count, None).is_ok() && count > 0 {
            let mut devices: Vec<POINTER_DEVICE_INFO> = vec![std::mem::zeroed(); count as usize];
            if GetPointerDevices(&mut count, Some(devices.as_mut_ptr())).is_ok() {
                for dev in devices.iter().take(count as usize) {
                    let is_pen_type = if dev.pointerDeviceType == POINTER_DEVICE_TYPE_INTEGRATED_PEN
                    {
                        is_integrated = true;
                        true
                    } else if dev.pointerDeviceType == POINTER_DEVICE_TYPE_EXTERNAL_PEN {
                        is_external = true;
                        true
                    } else {
                        false
                    };

                    if is_pen_type {
                        let nul_pos = dev
                            .productString
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(dev.productString.len());
                        let name = String::from_utf16_lossy(&dev.productString[..nul_pos])
                            .trim()
                            .to_string();
                        if !name.is_empty() && !device_names.contains(&name) {
                            device_names.push(name);
                        }
                    }
                }
            }
        }
    }

    let detected = is_integrated || is_external || !device_names.is_empty();
    let capture_helper_path =
        resolve_capture_helper_path(app).map(|p| p.to_string_lossy().to_string());
    let shortcut = start_menu_shortcut_path()
        .filter(|p| p.exists())
        .map(|p| p.to_string_lossy().to_string());

    PenHardwareInfo {
        detected,
        is_integrated,
        is_external,
        device_names,
        capture_helper_path,
        start_menu_shortcut_path: shortcut,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn detect_pen_hardware(app: &AppHandle) -> PenHardwareInfo {
    PenHardwareInfo {
        detected: false,
        is_integrated: false,
        is_external: false,
        device_names: vec![],
        capture_helper_path: resolve_capture_helper_path(app)
            .map(|p| p.to_string_lossy().to_string()),
        start_menu_shortcut_path: None,
    }
}

#[cfg(target_os = "windows")]
fn ps_escape(s: &str) -> String {
    s.replace('\'', "''")
}

#[cfg(target_os = "windows")]
pub fn open_windows_pen_settings_only() -> Result<(), String> {
    std::process::Command::new("cmd")
        .args(["/C", "start", "", "ms-settings:pen"])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Failed to open Windows Pen settings: {e}"))?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn open_windows_pen_settings_only() -> Result<(), String> {
    Err("Windows Pen settings are only available on Windows".to_string())
}

#[cfg(target_os = "windows")]
pub fn setup_windows_pen_capture_action(
    app: &AppHandle,
    open_settings: bool,
) -> Result<PenSetupResult, String> {
    let main_exe = std::env::current_exe()
        .map_err(|e| format!("Could not resolve current executable: {e}"))?;
    let helper_path = resolve_capture_helper_path(app);

    let (target_exe, arguments) = match &helper_path {
        Some(h) => (h.clone(), String::new()),
        None => (main_exe.clone(), "--capture".to_string()),
    };

    let working_dir = target_exe
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .to_string_lossy()
        .to_string();
    let target_str = target_exe.to_string_lossy().to_string();
    let icon_str = main_exe.to_string_lossy().to_string();

    let shortcut_buf = start_menu_shortcut_path()
        .ok_or_else(|| "Could not locate Windows Start Menu Programs directory".to_string())?;
    let shortcut_str = shortcut_buf.to_string_lossy().to_string();

    // Create Start Menu shortcut (.lnk) so "SunSync Capture" appears directly in Windows Pen Settings
    // AND register App Paths so Windows indexes SunSyncCapture.exe cleanly
    let ps_script = format!(
        r#"$ws = New-Object -ComObject WScript.Shell;
$lnk = $ws.CreateShortcut('{shortcut}');
$lnk.TargetPath = '{target}';
$lnk.Arguments = '{args}';
$lnk.WorkingDirectory = '{workdir}';
$lnk.IconLocation = '{icon},0';
$lnk.Description = 'SunSync - Instant Region Screen Capture';
$lnk.Save();
$regPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\SunSyncCapture.exe';
if (-not (Test-Path $regPath)) {{ New-Item -Path $regPath -Force | Out-Null }};
Set-ItemProperty -Path $regPath -Name '(Default)' -Value '{target}';
Set-ItemProperty -Path $regPath -Name 'Path' -Value '{workdir}';"#,
        shortcut = ps_escape(&shortcut_str),
        target = ps_escape(&target_str),
        args = ps_escape(&arguments),
        workdir = ps_escape(&working_dir),
        icon = ps_escape(&icon_str),
    );

    let output = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &ps_script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed creating Windows Pen shortcut: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Shortcut creation failed: {stderr}"));
    }

    if open_settings {
        open_windows_pen_settings_only()?;
    }

    Ok(PenSetupResult {
        helper_path: target_str,
        shortcut_path: shortcut_str,
        opened_windows_settings: open_settings,
    })
}

#[cfg(not(target_os = "windows"))]
pub fn setup_windows_pen_capture_action(
    _app: &AppHandle,
    _open_settings: bool,
) -> Result<PenSetupResult, String> {
    Err("Windows Pen setup is only supported on Windows".to_string())
}

#[cfg(target_os = "windows")]
pub fn reveal_capture_helper_in_explorer(app: &AppHandle) -> Result<(), String> {
    let target = resolve_capture_helper_path(app)
        .or_else(|| std::env::current_exe().ok())
        .ok_or_else(|| "Could not find SunSyncCapture.exe".to_string())?;
    let arg = format!("/select,{}", target.to_string_lossy());
    std::process::Command::new("explorer")
        .arg(arg)
        .spawn()
        .map_err(|e| format!("Failed to open Explorer: {e}"))?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn reveal_capture_helper_in_explorer(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}
