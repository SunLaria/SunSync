use serde::{Deserialize, Serialize};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualScreenBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorRect {
    pub id: u32,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    pub is_primary: bool,
}

/// Returns the full physical virtual desktop bounding box across all connected monitors,
/// supporting negative coordinates (e.g. a secondary monitor to the left/top of primary)
/// and mixed DPI scaling.
#[allow(dead_code)]
pub fn get_virtual_screen_bounds() -> VirtualScreenBounds {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
            SM_YVIRTUALSCREEN,
        };
        unsafe {
            let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let w = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1) as u32;
            let h = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1) as u32;
            return VirtualScreenBounds {
                x,
                y,
                width: w,
                height: h,
            };
        }
    }

    #[cfg(not(windows))]
    {
        VirtualScreenBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }
    }
}

/// Toggles Windows `SetWindowDisplayAffinity` so the assistant panel can be excluded
/// from Zoom / Teams / OBS screen sharing and recordings (`WDA_EXCLUDEFROMCAPTURE`).
pub fn set_exclude_from_capture(window: &WebviewWindow, exclude: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
        };

        let raw_hwnd = window
            .hwnd()
            .map_err(|e| format!("Failed to read window HWND: {e}"))?;
        let hwnd = HWND(raw_hwnd.0);
        let affinity = if exclude {
            WDA_EXCLUDEFROMCAPTURE
        } else {
            WDA_NONE
        };

        unsafe {
            SetWindowDisplayAffinity(hwnd, affinity)
                .map_err(|e| format!("SetWindowDisplayAffinity failed: {e}"))?;
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (window, exclude);
        Ok(())
    }
}

/// Checks whether the current Windows foreground window (belonging to another process)
/// is running in true fullscreen mode (e.g., fullscreen YouTube, Zoom, PowerPoint).
#[cfg(windows)]
fn is_other_app_fullscreen(our_hwnd: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId,
    };

    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() || fg.0 == our_hwnd.0 {
            return false;
        }
        let mut fg_pid: u32 = 0;
        let mut our_pid: u32 = 0;
        GetWindowThreadProcessId(fg, Some(&mut fg_pid));
        GetWindowThreadProcessId(our_hwnd, Some(&mut our_pid));
        if fg_pid == 0 || fg_pid == our_pid {
            return false;
        }
        let mut win_rect = RECT::default();
        if GetWindowRect(fg, &mut win_rect).is_err() {
            return false;
        }
        let hmon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(hmon, &mut mi).as_bool() {
            return false;
        }
        let mr = mi.rcMonitor;
        // Fullscreen window covers the entire monitor bounds (including taskbar area)
        win_rect.left <= mr.left
            && win_rect.top <= mr.top
            && win_rect.right >= mr.right
            && win_rect.bottom >= mr.bottom
    }
}

/// Forces a floating window to the very top of Windows' TOPMOST Z-order band,
/// reliably appearing ABOVE fullscreen Chrome/Edge YouTube and fullscreen Zoom windows.
/// When `allow_steal_focus` is false AND another app is in fullscreen mode, shows the panel
/// with `SW_SHOWNOACTIVATE` + `SWP_NOACTIVATE` so Windows Shell does NOT pop up the Taskbar!
pub fn force_show_above_fullscreen(window: &WebviewWindow, allow_steal_focus: bool) {
    let mut keep_no_activate = false;

    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::Threading::AttachThreadInput;
        use windows::Win32::UI::WindowsAndMessaging::{
            BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsIconic,
            SetForegroundWindow, SetWindowPos, ShowWindow, HWND_NOTOPMOST, HWND_TOPMOST,
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_RESTORE, SW_SHOW,
            SW_SHOWNOACTIVATE,
        };

        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            keep_no_activate = !allow_steal_focus && is_other_app_fullscreen(hwnd);

            unsafe {
                if keep_no_activate {
                    // Float cleanly ABOVE fullscreen YouTube/Zoom WITHOUT stealing focus ->
                    // Windows keeps the fullscreen video active and the Taskbar stays hidden!
                    let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    let _ = SetWindowPos(
                        hwnd,
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                } else {
                    let fg_hwnd = GetForegroundWindow();
                    let fg_tid = if !fg_hwnd.0.is_null() {
                        GetWindowThreadProcessId(fg_hwnd, None)
                    } else {
                        0
                    };
                    let win_tid = GetWindowThreadProcessId(hwnd, None);
                    let attached = fg_tid != 0
                        && win_tid != 0
                        && fg_tid != win_tid
                        && AttachThreadInput(win_tid, fg_tid, true).as_bool();

                    if IsIconic(hwnd).as_bool() {
                        let _ = ShowWindow(hwnd, SW_RESTORE);
                    } else {
                        let _ = ShowWindow(hwnd, SW_SHOW);
                    }

                    let _ = SetWindowPos(
                        hwnd,
                        HWND_NOTOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                    let _ = SetWindowPos(
                        hwnd,
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                    );
                    let _ = BringWindowToTop(hwnd);
                    let _ = SetForegroundWindow(hwnd);

                    if attached {
                        let _ = AttachThreadInput(win_tid, fg_tid, false);
                    }
                }
            }
        }
    }

    let _ = window.set_always_on_top(true);
    if !keep_no_activate {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Positions the frameless capture overlay window across the exact physical virtual screen
/// (including negative x/y offsets on multi-monitor setups).
/// In Live Screen mode (`!frozen`), keeps the window 1px shy of exact fullscreen height
/// and forces RGBA(0,0,0,0) WebView2 background to prevent Windows DWM DirectFlip from
/// promoting a transparent fullscreen HWND to opaque black over hardware video (YouTube/Zoom).
pub fn position_overlay_on_virtual_screen(
    window: &WebviewWindow,
    bounds: VirtualScreenBounds,
    frozen: bool,
) -> Result<(), String> {
    let target_h = if frozen {
        bounds.height
    } else {
        bounds.height.saturating_sub(1).max(1)
    };

    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));

    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            SWP_SHOWWINDOW,
        };

        let raw_hwnd = window
            .hwnd()
            .map_err(|e| format!("Failed to read overlay HWND: {e}"))?;
        let hwnd = HWND(raw_hwnd.0);
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                HWND_NOTOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                bounds.x,
                bounds.y,
                bounds.width as i32,
                target_h as i32,
                SWP_SHOWWINDOW,
            );
        }
    }

    #[cfg(not(windows))]
    {
        let _ = window.set_position(PhysicalPosition::new(bounds.x, bounds.y));
        let _ = window.set_size(PhysicalSize::new(bounds.width, target_h));
    }
    let _ = window.set_always_on_top(true);
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// Positions the main floating assistant panel docked cleanly at top-left (default for RTL reading),
/// top-center, or top-right of the primary monitor with comfortable margins.
pub fn position_main_panel_dock(window: &WebviewWindow, dock: &str) -> Result<(), String> {
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let mon_pos = monitor.position();
        let mon_size = monitor.size();
        let scale = monitor.scale_factor();

        let margin_top = (14.0 * scale) as i32;
        let margin_side = (18.0 * scale) as i32;
        let max_panel_h = (mon_size.height as i32 - margin_top - (56.0 * scale) as i32).max(380);
        let max_panel_w = (mon_size.width as i32 - margin_side * 2).max(340);
        let panel_w = ((460.0 * scale) as i32).min(max_panel_w);
        let panel_h = (((mon_size.height as f64 * 0.78).clamp(520.0 * scale, 780.0 * scale)) as i32)
            .min(max_panel_h);

        let x = match dock {
            "right" => mon_pos.x + (mon_size.width as i32) - panel_w - margin_side,
            "center" => mon_pos.x + ((mon_size.width as i32) - panel_w) / 2,
            _ => mon_pos.x + margin_side, // "left" default — keeps right side clear for Hebrew RTL content
        };
        let y = mon_pos.y + margin_top;

        let _ = window.set_position(PhysicalPosition::new(x.max(mon_pos.x), y));
        let _ = window.set_size(PhysicalSize::new(panel_w as u32, panel_h as u32));
    }
    Ok(())
}

/// Reads the current physical bounds of the main window when it is visible and not minimized
/// (ignoring Windows' -32000 minimized sentinel coordinates).
pub fn read_current_window_bounds(window: &WebviewWindow) -> Option<SavedWindowBounds> {
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return None;
    }
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    if pos.x <= -10000 || pos.y <= -10000 || size.width < 320 || size.height < 380 {
        return None;
    }
    Some(SavedWindowBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    })
}

/// Restores saved window position & size ONLY if the header remains safely reachable inside
/// an actual connected monitor (protects against unplugged second monitors & staggered dead zones).
pub fn restore_saved_window_bounds(window: &WebviewWindow, bounds: SavedWindowBounds) -> bool {
    if bounds.width < 320 || bounds.height < 380 || bounds.width > 4200 || bounds.height > 3000 {
        return false;
    }
    let bw = bounds.width.min(i32::MAX as u32) as i32;
    let b_right = bounds.x.saturating_add(bw);

    let reachable = if let Ok(monitors) = window.available_monitors() {
        monitors.iter().any(|m| {
            let mp = m.position();
            let ms = m.size();
            let m_right = mp.x.saturating_add(ms.width as i32);
            let m_bottom = mp.y.saturating_add(ms.height as i32);
            let overlap_x = b_right.min(m_right).saturating_sub(bounds.x.max(mp.x));
            let top_in_view = bounds.y >= mp.y.saturating_sub(20) && bounds.y <= m_bottom.saturating_sub(80);
            overlap_x >= 120 && top_in_view
        })
    } else {
        let vs = get_virtual_screen_bounds();
        let vs_right = vs.x.saturating_add(vs.width as i32);
        let vs_bottom = vs.y.saturating_add(vs.height as i32);
        let overlap_x = b_right.min(vs_right).saturating_sub(bounds.x.max(vs.x));
        let top_in_view = bounds.y >= vs.y.saturating_sub(20) && bounds.y <= vs_bottom.saturating_sub(80);
        overlap_x >= 120 && top_in_view
    };

    if !reachable {
        return false;
    }

    // Position FIRST, then size — prevents mixed-DPI WM_DPICHANGED shrink loops
    let _ = window.set_position(PhysicalPosition::new(bounds.x, bounds.y));
    let _ = window.set_size(PhysicalSize::new(bounds.width, bounds.height));
    true
}

/// Starts a rock-solid native Win32 8-directional window resize directly via
/// `ReleaseCapture()` + `SendMessageW(WM_NCLBUTTONDOWN, HT*, MAKELPARAM(x, y))`
/// so dragging the left edge anchors the right edge (never expands the opposite side)
/// and every edge/corner works cleanly on frameless transparent windows.
pub fn start_native_resize(window: &WebviewWindow, direction: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
        use windows::Win32::UI::Input::KeyboardAndMouse::ReleaseCapture;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetCursorPos, SendMessageW, HTBOTTOM, HTBOTTOMLEFT, HTBOTTOMRIGHT, HTLEFT, HTRIGHT,
            HTTOP, HTTOPLEFT, HTTOPRIGHT, WM_NCLBUTTONDOWN,
        };

        let ht_code: u32 = match direction {
            "n" | "north" => HTTOP,
            "s" | "south" => HTBOTTOM,
            "e" | "east" => HTRIGHT,
            "w" | "west" => HTLEFT,
            "ne" | "northeast" => HTTOPRIGHT,
            "nw" | "northwest" => HTTOPLEFT,
            "se" | "southeast" => HTBOTTOMRIGHT,
            "sw" | "southwest" => HTBOTTOMLEFT,
            other => return Err(format!("Unknown resize direction: {other}")),
        };

        let raw_hwnd = window
            .hwnd()
            .map_err(|e| format!("Failed to read window HWND: {e}"))?;
        let hwnd = HWND(raw_hwnd.0);

        unsafe {
            let mut pt = POINT::default();
            let _ = GetCursorPos(&mut pt);
            let _ = ReleaseCapture();
            // Pack signed 16-bit screen coordinates properly (supports negative multi-monitor coords)
            let x_lo = (pt.x as i16) as u16 as u32;
            let y_hi = (pt.y as i16) as u16 as u32;
            let lparam = LPARAM(((y_hi << 16) | x_lo) as isize);
            let _ = SendMessageW(hwnd, WM_NCLBUTTONDOWN, WPARAM(ht_code as usize), lparam);
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (window, direction);
        Ok(())
    }
}
