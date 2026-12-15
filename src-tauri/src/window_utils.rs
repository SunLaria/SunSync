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

/// Forces a floating window to the very top of Windows' TOPMOST Z-order band,
/// reliably appearing ABOVE fullscreen Chrome/Edge YouTube and fullscreen Zoom windows!
pub fn force_show_above_fullscreen(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
        use windows::Win32::UI::WindowsAndMessaging::{
            BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsIconic,
            SetForegroundWindow, SetWindowPos, ShowWindow, HWND_NOTOPMOST, HWND_TOPMOST,
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_RESTORE, SW_SHOW,
        };

        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            unsafe {
                let fg_hwnd = GetForegroundWindow();
                let fg_tid = if !fg_hwnd.0.is_null() {
                    GetWindowThreadProcessId(fg_hwnd, None)
                } else {
                    0
                };
                let cur_tid = GetCurrentThreadId();
                let attached = fg_tid != 0
                    && fg_tid != cur_tid
                    && AttachThreadInput(cur_tid, fg_tid, true).as_bool();

                if IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                } else {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                }

                // Toggling NOTOPMOST -> TOPMOST forces Windows DWM to re-promote our window
                // above fullscreen browser video players (YouTube / Zoom fullscreen)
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
                    let _ = AttachThreadInput(cur_tid, fg_tid, false);
                }
            }
        }
    }

    let _ = window.set_always_on_top(true);
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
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
            SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW,
        };

        let raw_hwnd = window
            .hwnd()
            .map_err(|e| format!("Failed to read overlay HWND: {e}"))?;
        let hwnd = HWND(raw_hwnd.0);
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                bounds.x,
                bounds.y,
                bounds.width as i32,
                target_h as i32,
                SWP_SHOWWINDOW | SWP_NOACTIVATE,
            );
        }
    }

    let _ = window.set_position(PhysicalPosition::new(bounds.x, bounds.y));
    let _ = window.set_size(PhysicalSize::new(bounds.width, target_h));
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

        let panel_w = (460.0 * scale) as i32;
        let panel_h = ((mon_size.height as f64 * 0.78).clamp(520.0 * scale, 780.0 * scale)) as i32;
        let margin_top = (14.0 * scale) as i32;
        let margin_side = (18.0 * scale) as i32;

        let x = match dock {
            "right" => mon_pos.x + (mon_size.width as i32) - panel_w - margin_side,
            "center" => mon_pos.x + ((mon_size.width as i32) - panel_w) / 2,
            _ => mon_pos.x + margin_side, // "left" default — keeps right side clear for Hebrew RTL content
        };
        let y = mon_pos.y + margin_top;

        let _ = window.set_size(PhysicalSize::new(panel_w as u32, panel_h as u32));
        let _ = window.set_position(PhysicalPosition::new(x.max(mon_pos.x), y));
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
/// the current connected virtual screen (protects against unplugged second monitors).
pub fn restore_saved_window_bounds(window: &WebviewWindow, bounds: SavedWindowBounds) -> bool {
    if bounds.width < 320 || bounds.height < 380 || bounds.width > 4200 || bounds.height > 3000 {
        return false;
    }
    let vs = get_virtual_screen_bounds();
    let vs_right = vs.x + vs.width as i32;
    let vs_bottom = vs.y + vs.height as i32;

    // Ensure at least 120px horizontally and the top 60px title bar are visibly on-screen
    let visible_x = (bounds.x + bounds.width as i32).min(vs_right) - bounds.x.max(vs.x);
    let top_in_view = bounds.y >= vs.y - 20 && bounds.y <= vs_bottom - 80;
    if visible_x < 120 || !top_in_view {
        return false;
    }

    let _ = window.set_size(PhysicalSize::new(bounds.width, bounds.height));
    let _ = window.set_position(PhysicalPosition::new(bounds.x, bounds.y));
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
