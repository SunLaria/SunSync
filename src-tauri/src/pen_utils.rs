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
    pub open_helper_path: Option<String>,
    pub start_menu_shortcut_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PenSetupResult {
    pub helper_path: String,
    pub open_helper_path: Option<String>,
    pub shortcut_path: String,
    pub opened_windows_settings: bool,
}

fn resolve_named_helper_path(app: &AppHandle, exe_name: &str) -> Option<PathBuf> {
    // 1. Next to running executable (Portable & Windows install)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join(exe_name);
            if sibling.exists() {
                return Some(sibling);
            }
        }
    }
    // 2. Inside Tauri bundled resource dir
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join(exe_name);
        if bundled.exists() {
            return Some(bundled);
        }
    }
    None
}

pub fn resolve_capture_helper_path(app: &AppHandle) -> Option<PathBuf> {
    resolve_named_helper_path(app, "SunSyncCapture.exe")
}

pub fn resolve_open_helper_path(app: &AppHandle) -> Option<PathBuf> {
    resolve_named_helper_path(app, "SunSyncOpen.exe")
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

fn start_menu_open_shortcut_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(
        PathBuf::from(appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join("SunSync Chat.lnk"),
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
    let open_helper_path =
        resolve_open_helper_path(app).map(|p| p.to_string_lossy().to_string());
    let shortcut = start_menu_shortcut_path()
        .filter(|p| p.exists())
        .map(|p| p.to_string_lossy().to_string());

    PenHardwareInfo {
        detected,
        is_integrated,
        is_external,
        device_names,
        capture_helper_path,
        open_helper_path,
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
        open_helper_path: resolve_open_helper_path(app)
            .map(|p| p.to_string_lossy().to_string()),
        start_menu_shortcut_path: None,
    }
}

#[cfg(target_os = "windows")]
fn strip_verbatim_prefix(p: &std::path::Path) -> String {
    let s = p.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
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
    let open_helper_path = resolve_open_helper_path(app);

    let (target_exe, arguments) = match &helper_path {
        Some(h) => (h.clone(), String::new()),
        None => (main_exe.clone(), "--capture".to_string()),
    };
    let (open_target_exe, open_arguments) = match &open_helper_path {
        Some(h) => (h.clone(), String::new()),
        None => (main_exe.clone(), "--toggle".to_string()),
    };

    let working_dir = strip_verbatim_prefix(
        target_exe
            .parent()
            .unwrap_or_else(|| std::path::Path::new(".")),
    );
    let target_str = strip_verbatim_prefix(&target_exe);
    let open_target_str = strip_verbatim_prefix(&open_target_exe);
    let icon_str = strip_verbatim_prefix(&main_exe);

    let shortcut_buf = start_menu_shortcut_path()
        .ok_or_else(|| "Could not locate Windows Start Menu Programs directory".to_string())?;
    let shortcut_str = strip_verbatim_prefix(&shortcut_buf);
    let open_shortcut_str = start_menu_open_shortcut_path()
        .map(|p| strip_verbatim_prefix(&p))
        .unwrap_or_default();

    // Pass all paths via environment variables (immune to PowerShell quote/Unicode escaping bugs)
    let ps_script = r#"$ws = New-Object -ComObject WScript.Shell;
$lnk = $ws.CreateShortcut($env:SUNSYNC_SHORTCUT);
$lnk.TargetPath = $env:SUNSYNC_TARGET;
$lnk.Arguments = $env:SUNSYNC_ARGS;
$lnk.WorkingDirectory = $env:SUNSYNC_WORKDIR;
$lnk.IconLocation = "$($env:SUNSYNC_ICON),0";
$lnk.Description = 'SunSync - Instant Region Screen Capture';
$lnk.Save();
$regPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\SunSyncCapture.exe';
if (-not (Test-Path $regPath)) { New-Item -Path $regPath -Force | Out-Null };
Set-ItemProperty -Path $regPath -Name '(Default)' -Value $env:SUNSYNC_TARGET;
Set-ItemProperty -Path $regPath -Name 'Path' -Value $env:SUNSYNC_WORKDIR;
if ($env:SUNSYNC_OPEN_SHORTCUT) {
  $lnk2 = $ws.CreateShortcut($env:SUNSYNC_OPEN_SHORTCUT);
  $lnk2.TargetPath = $env:SUNSYNC_OPEN_TARGET;
  $lnk2.Arguments = $env:SUNSYNC_OPEN_ARGS;
  $lnk2.WorkingDirectory = $env:SUNSYNC_WORKDIR;
  $lnk2.IconLocation = "$($env:SUNSYNC_ICON),0";
  $lnk2.Description = 'SunSync - Open / Toggle Floating AI Chat';
  $lnk2.Save();
  $regPath2 = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\SunSyncOpen.exe';
  if (-not (Test-Path $regPath2)) { New-Item -Path $regPath2 -Force | Out-Null };
  Set-ItemProperty -Path $regPath2 -Name '(Default)' -Value $env:SUNSYNC_OPEN_TARGET;
  Set-ItemProperty -Path $regPath2 -Name 'Path' -Value $env:SUNSYNC_WORKDIR;
}"#;

    let output = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            ps_script,
        ])
        .env("SUNSYNC_SHORTCUT", &shortcut_str)
        .env("SUNSYNC_TARGET", &target_str)
        .env("SUNSYNC_ARGS", &arguments)
        .env("SUNSYNC_OPEN_SHORTCUT", &open_shortcut_str)
        .env("SUNSYNC_OPEN_TARGET", &open_target_str)
        .env("SUNSYNC_OPEN_ARGS", &open_arguments)
        .env("SUNSYNC_WORKDIR", &working_dir)
        .env("SUNSYNC_ICON", &icon_str)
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
        open_helper_path: Some(open_target_str),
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
    let clean = strip_verbatim_prefix(&target);
    std::process::Command::new("explorer")
        .raw_arg(format!("/select,\"{clean}\""))
        .spawn()
        .map_err(|e| format!("Failed to open Explorer: {e}"))?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn reveal_capture_helper_in_explorer(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}
