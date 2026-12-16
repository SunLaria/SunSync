use serde::{Deserialize, Serialize};
use tauri::{Emitter, PhysicalPosition, PhysicalSize, WebviewWindow};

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
            VirtualScreenBounds {
                x,
                y,
                width: w,
                height: h,
            }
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

#[cfg(windows)]
mod floating_hud {
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, CallWindowProcW, GetForegroundWindow, GetWindowLongPtrW,
        GetWindowThreadProcessId, IsIconic, IsWindow, PostMessageW, SetForegroundWindow,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, GWLP_WNDPROC, GWL_EXSTYLE, HWND_NOTOPMOST,
        HWND_TOPMOST, MA_NOACTIVATE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, WM_ACTIVATE,
        WM_APP, WM_MOUSEACTIVATE, WNDPROC, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST,
    };

    const WM_POINTERACTIVATE_MSG: u32 = 0x024B;
    const PA_NOACTIVATE_RES: isize = 3;
    const WM_APP_BOUNCE_FOCUS: u32 = WM_APP + 0x51;

    /// When true, `main` floats as a pure non-activating HUD (clicks/scroll/pen never steal focus
    /// or wake the Windows Taskbar). Temporarily set to false ONLY while the user is typing in an input.
    pub static MAIN_NOACTIVATE: AtomicBool = AtomicBool::new(true);
    /// `overlay` is ALWAYS non-activating so region selection never wakes the Taskbar over fullscreen video.
    pub static OVERLAY_NOACTIVATE: AtomicBool = AtomicBool::new(true);
    /// Remembers the last external foreground HWND so returning from typing or bouncing accidental
    /// WebView2 activation hands focus right back cleanly without disturbing fullscreen YouTube/Zoom.
    pub static LAST_EXTERNAL_FG: AtomicIsize = AtomicIsize::new(0);
    static MAIN_ORIG_WNDPROC: AtomicIsize = AtomicIsize::new(0);
    static OVERLAY_ORIG_WNDPROC: AtomicIsize = AtomicIsize::new(0);

    pub fn remember_external_foreground() {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() || !IsWindow(fg).as_bool() {
                return;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            if pid != 0 && pid != std::process::id() {
                LAST_EXTERNAL_FG.store(fg.0 as isize, Ordering::Release);
            }
        }
    }

    pub fn restore_last_external_foreground() {
        let raw = LAST_EXTERNAL_FG.load(Ordering::Acquire);
        if raw == 0 {
            return;
        }
        unsafe {
            // CRITICAL: Only hand foreground back if OUR OWN process currently holds foreground!
            // If another app or popup/dropdown window currently has foreground, touching SetForegroundWindow
            // would steal focus from that popup and unexpectedly close/dismiss it!
            let cur_fg = GetForegroundWindow();
            if cur_fg.0.is_null() {
                return;
            }
            let mut cur_pid: u32 = 0;
            GetWindowThreadProcessId(cur_fg, Some(&mut cur_pid));
            if cur_pid != std::process::id() {
                return;
            }

            let target = HWND(raw as *mut _);
            if !IsWindow(target).as_bool() || IsIconic(target).as_bool() {
                return;
            }
            if cur_fg.0 != target.0 {
                let _ = SetForegroundWindow(target);
            }
        }
    }

    /// Configures permanent floating HUD extended style:
    /// `WS_EX_TOOLWINDOW | WS_EX_TOPMOST` + optional `WS_EX_NOACTIVATE`, stripping `WS_EX_APPWINDOW`.
    /// Never flips `WS_EX_TOOLWINDOW` off at runtime -> zero Taskbar glitches or visibility races.
    pub fn apply_hud_exstyle(hwnd: HWND, noactivate: bool) {
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let tool = WS_EX_TOOLWINDOW.0 as isize;
            let topmost = WS_EX_TOPMOST.0 as isize;
            let noact = WS_EX_NOACTIVATE.0 as isize;
            let app = WS_EX_APPWINDOW.0 as isize;

            let next = if noactivate {
                (ex | tool | topmost | noact) & !app
            } else {
                (ex | tool | topmost) & !noact & !app
            };

            if next != ex {
                let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
                let _ = SetWindowPos(
                    hwnd,
                    HWND(std::ptr::null_mut()),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE
                        | SWP_NOSIZE
                        | SWP_NOZORDER
                        | SWP_NOACTIVATE
                        | SWP_NOOWNERZORDER
                        | SWP_FRAMECHANGED,
                );
            }
        }
    }

    /// Reliably lifts a floating HUD window to the very top of the `HWND_TOPMOST` Z-band
    /// (GUARANTEED above fullscreen Chrome/Edge YouTube & Zoom!) WITHOUT activating it or waking the Taskbar.
    /// Re-orders NOTOPMOST while still hidden, then atomically lifts to TOPMOST + SHOWWINDOW in a single DWM call
    /// so there is NEVER an intermediate NOTOPMOST flicker frame.
    pub fn lift_to_absolute_top_noactivate(hwnd: HWND) {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                HWND_NOTOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            );
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
            );
        }
    }

    pub fn hide_hwnd(hwnd: HWND) {
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }

    /// Reliably grants OS foreground & keyboard focus to `hwnd`, even when called after
    /// interacting with a `WS_EX_NOACTIVATE` capture overlay or across multiple monitors
    /// where Windows' foreground lock would otherwise silently ignore `SetForegroundWindow`.
    pub fn force_foreground_window(hwnd: HWND) {
        unsafe {
            let _ = SetForegroundWindow(hwnd);
            if GetForegroundWindow().0 == hwnd.0 {
                let _ = SetFocus(hwnd);
                return;
            }
            let fg = GetForegroundWindow();
            let fg_tid = if !fg.0.is_null() {
                GetWindowThreadProcessId(fg, None)
            } else {
                0
            };
            let cur_tid = GetCurrentThreadId();
            let attached = fg_tid != 0
                && fg_tid != cur_tid
                && AttachThreadInput(fg_tid, cur_tid, true).as_bool();

            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
            let _ = SetFocus(hwnd);

            if attached {
                let _ = AttachThreadInput(fg_tid, cur_tid, false);
            }
        }
    }

    unsafe extern "system" fn main_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        handle_subclass_msg(hwnd, msg, wparam, lparam, &MAIN_NOACTIVATE, &MAIN_ORIG_WNDPROC)
    }

    unsafe extern "system" fn overlay_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        handle_subclass_msg(
            hwnd,
            msg,
            wparam,
            lparam,
            &OVERLAY_NOACTIVATE,
            &OVERLAY_ORIG_WNDPROC,
        )
    }

    unsafe fn handle_subclass_msg(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        noact_flag: &AtomicBool,
        orig_proc_slot: &AtomicIsize,
    ) -> LRESULT {
        if noact_flag.load(Ordering::Acquire) {
            if msg == WM_MOUSEACTIVATE {
                return LRESULT(MA_NOACTIVATE as isize);
            }
            if msg == WM_POINTERACTIVATE_MSG {
                return LRESULT(PA_NOACTIVATE_RES);
            }
            if msg == WM_APP_BOUNCE_FOCUS {
                restore_last_external_foreground();
                lift_to_absolute_top_noactivate(hwnd);
                return LRESULT(0);
            }
        }

        let orig = orig_proc_slot.load(Ordering::Acquire);
        let orig_fn: WNDPROC = if orig != 0 {
            Some(std::mem::transmute::<
                isize,
                unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
            >(orig))
        } else {
            None
        };
        let res = CallWindowProcW(orig_fn, hwnd, msg, wparam, lparam);

        // Track activation transitions so SunSync NEVER steals focus from or closes popups/windows underneath:
        // 1. On WA_ACTIVE: always record `lparam` (the exact deactivated external HWND) so LAST_EXTERNAL_FG is never stale.
        //    If in non-activating HUD mode, bounce focus right back to that exact HWND on the next tick.
        // 2. On WA_INACTIVE: immediately re-arm non-activating HUD mode (without touching foreground!) so
        //    clicking X / scrolling later never steals focus from whatever popup/window the user switched to.
        if msg == WM_ACTIVATE {
            let active_state = wparam.0 & 0xFFFF;
            if active_state != 0 {
                let prev_hwnd = HWND(lparam.0 as *mut _);
                if !prev_hwnd.0.is_null() && IsWindow(prev_hwnd).as_bool() {
                    let mut prev_pid: u32 = 0;
                    GetWindowThreadProcessId(prev_hwnd, Some(&mut prev_pid));
                    if prev_pid != 0 && prev_pid != std::process::id() {
                        LAST_EXTERNAL_FG.store(prev_hwnd.0 as isize, Ordering::Release);
                    }
                }
                if noact_flag.load(Ordering::Acquire) {
                    let _ = PostMessageW(hwnd, WM_APP_BOUNCE_FOCUS, WPARAM(0), LPARAM(0));
                }
            } else if !noact_flag.load(Ordering::Acquire) {
                noact_flag.store(true, Ordering::Release);
                apply_hud_exstyle(hwnd, true);
            }
        }

        res
    }

    pub fn install_subclass(hwnd: HWND, is_overlay: bool) {
        let slot = if is_overlay {
            &OVERLAY_ORIG_WNDPROC
        } else {
            &MAIN_ORIG_WNDPROC
        };
        if slot.load(Ordering::Acquire) != 0 {
            return;
        }
        let proc_ptr = if is_overlay {
            overlay_subclass_proc as *const () as isize
        } else {
            main_subclass_proc as *const () as isize
        };
        unsafe {
            let prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, proc_ptr);
            if prev != 0 {
                slot.store(prev, Ordering::Release);
            }
        }
        apply_hud_exstyle(hwnd, true);
    }
}

/// Installs the permanent Floating HUD subclass & extended styles (`WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST`)
/// once per window at startup so SunSync ALWAYS floats cleanly above every app (including fullscreen YouTube/Zoom)
/// without ever popping up the Windows Taskbar.
pub fn install_fullscreen_overlay_subclass(window: &WebviewWindow, is_overlay: bool) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        if let Ok(raw_hwnd) = window.hwnd() {
            floating_hud::install_subclass(HWND(raw_hwnd.0), is_overlay);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, is_overlay);
    }
}

/// Records the active external foreground window before starting capture or typing,
/// so focus can be smoothly returned to it when done.
pub fn remember_external_foreground() {
    #[cfg(windows)]
    {
        floating_hud::remember_external_foreground();
    }
}

/// Hides the capture overlay synchronously via Win32 `SW_HIDE` (keeping WebView2 hot).
/// Never forces `SetForegroundWindow` onto a potentially stale window — Windows natively preserves
/// whatever window or popup is currently active underneath.
pub fn hide_overlay_cleanly(window: &WebviewWindow) {
    let _ = window.emit("capture-session-cleared", ());
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        if let Ok(raw_hwnd) = window.hwnd() {
            floating_hud::hide_hwnd(HWND(raw_hwnd.0));
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window.hide();
    }
}

/// Hides the main floating HUD cleanly via Win32 `SW_HIDE` and re-arms non-activating mode.
/// Intentionally does NOT call `SetForegroundWindow(LAST_EXTERNAL_FG)` — Windows natively keeps focus
/// on the exact window/popup underneath (or hands it to the top Z-order window if SunSync was focused),
/// preventing stale focus-stealing that would close popups or bury the active window.
pub fn hide_main_panel_cleanly(window: &WebviewWindow) {
    let _ = window.emit("panel-hidden", ());
    #[cfg(windows)]
    {
        use std::sync::atomic::Ordering;
        use windows::Win32::Foundation::HWND;

        floating_hud::MAIN_NOACTIVATE.store(true, Ordering::Release);
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            floating_hud::hide_hwnd(hwnd);
            floating_hud::apply_hud_exstyle(hwnd, true);
        }
        crate::diagnostics::record("info", "window", "hide_main_panel HUD");
    }
    #[cfg(not(windows))]
    {
        let _ = window.hide();
    }
}

/// Temporarily enables keyboard focus on the floating HUD ONLY when the user clicks
/// inside a text input / textarea (or picks "Custom question...") to type.
pub fn activate_main_panel_for_input(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        use std::sync::atomic::Ordering;
        use windows::Win32::Foundation::HWND;

        floating_hud::remember_external_foreground();
        floating_hud::MAIN_NOACTIVATE.store(false, Ordering::Release);
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            floating_hud::apply_hud_exstyle(hwnd, false);
            floating_hud::force_foreground_window(hwnd);
        }
        let _ = window.set_focus();
    }
    #[cfg(not(windows))]
    {
        let _ = window.set_focus();
    }
}

/// In Permanent Floating HUD mode, Minimize (`-`) cleanly hides the HUD to System Tray
/// (preventing Windows' bottom-left toolwindow stub).
pub fn minimize_main_panel_smart(window: &WebviewWindow) {
    hide_main_panel_cleanly(window);
}

/// After submitting a typed message, smoothly re-arms non-activating HUD mode, returns
/// foreground focus to the underlying app (so any popped Taskbar drops back down!),
/// and re-asserts `main` at the absolute top of `HWND_TOPMOST`.
pub fn return_to_fullscreen_hud_if_needed(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        use std::sync::atomic::Ordering;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;

        if floating_hud::MAIN_NOACTIVATE.load(Ordering::Acquire) {
            return;
        }
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            unsafe {
                if !IsWindowVisible(hwnd).as_bool() {
                    return;
                }
            }
            floating_hud::MAIN_NOACTIVATE.store(true, Ordering::Release);
            floating_hud::apply_hud_exstyle(hwnd, true);
            floating_hud::restore_last_external_foreground();
            floating_hud::lift_to_absolute_top_noactivate(hwnd);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

/// Shows the permanent floating HUD cleanly at the absolute top of Windows' TOPMOST Z-band
/// (reliably ABOVE fullscreen YouTube/Chrome/Zoom and normal desktop apps alike!).
/// When `allow_steal_focus` is false (the default), shows strictly with `SW_SHOWNOACTIVATE`
/// so the Windows Taskbar NEVER pops up. When `allow_steal_focus` is true (e.g., Custom question),
/// activates keyboard input cleanly while keeping HUD styling.
pub fn force_show_above_fullscreen(window: &WebviewWindow, allow_steal_focus: bool) {
    #[cfg(windows)]
    {
        use std::sync::atomic::Ordering;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
            SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_SHOWWINDOW,
        };

        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            if !allow_steal_focus {
                floating_hud::MAIN_NOACTIVATE.store(true, Ordering::Release);
                floating_hud::apply_hud_exstyle(hwnd, true);
                floating_hud::lift_to_absolute_top_noactivate(hwnd);
                crate::diagnostics::record("info", "window", "show_main_panel HUD (noactivate)");
            } else {
                floating_hud::remember_external_foreground();
                floating_hud::MAIN_NOACTIVATE.store(false, Ordering::Release);
                floating_hud::apply_hud_exstyle(hwnd, false);
                unsafe {
                    let _ = SetWindowPos(
                        hwnd,
                        HWND_NOTOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                    );
                    let _ = SetWindowPos(
                        hwnd,
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
                    );
                }
                floating_hud::force_foreground_window(hwnd);
                let _ = window.set_focus();
                crate::diagnostics::record("info", "window", "show_main_panel HUD (typing focus)");
            }
        }
    }

    #[cfg(not(windows))]
    {
        let _ = window.set_always_on_top(true);
        let _ = window.show();
        if allow_steal_focus {
            let _ = window.set_focus();
        }
    }
}

/// Positions and shows the frameless capture overlay across the entire virtual screen
/// as a pure non-activating TOPMOST HUD (`WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`) so it NEVER
/// steals foreground from YouTube/Zoom or wakes the Windows Taskbar — and ALWAYS lifts
/// cleanly above fullscreen video via `HWND_NOTOPMOST -> HWND_TOPMOST` with `SWP_NOACTIVATE`.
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
        use std::sync::atomic::Ordering;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE,
            SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_SHOWWINDOW,
        };

        let raw_hwnd = window
            .hwnd()
            .map_err(|e| format!("Failed to read overlay HWND: {e}"))?;
        let hwnd = HWND(raw_hwnd.0);

        floating_hud::OVERLAY_NOACTIVATE.store(true, Ordering::Release);
        floating_hud::apply_hud_exstyle(hwnd, true);

        unsafe {
            let _ = SetWindowPos(
                hwnd,
                HWND_NOTOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            );
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                bounds.x,
                bounds.y,
                bounds.width as i32,
                target_h as i32,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
            );
        }
    }

    #[cfg(not(windows))]
    {
        let _ = window.set_position(PhysicalPosition::new(bounds.x, bounds.y));
        let _ = window.set_size(PhysicalSize::new(bounds.width, target_h));
        let _ = window.set_always_on_top(true);
        let _ = window.show();
    }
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardLanguageInfo {
    pub code: String,
    pub label: String,
}

#[cfg(windows)]
fn lang_info_from_hkl(hkl_raw: isize) -> KeyboardLanguageInfo {
    let lang_id = (hkl_raw as usize) & 0xFFFF;
    let primary = lang_id & 0x03FF;
    match primary {
        0x0D => KeyboardLanguageInfo {
            code: "he".to_string(),
            label: "עב".to_string(),
        },
        0x09 => KeyboardLanguageInfo {
            code: "en".to_string(),
            label: "EN".to_string(),
        },
        0x01 => KeyboardLanguageInfo {
            code: "ar".to_string(),
            label: "AR".to_string(),
        },
        0x19 => KeyboardLanguageInfo {
            code: "ru".to_string(),
            label: "RU".to_string(),
        },
        0x0C => KeyboardLanguageInfo {
            code: "fr".to_string(),
            label: "FR".to_string(),
        },
        0x0A => KeyboardLanguageInfo {
            code: "es".to_string(),
            label: "ES".to_string(),
        },
        0x07 => KeyboardLanguageInfo {
            code: "de".to_string(),
            label: "DE".to_string(),
        },
        _ => KeyboardLanguageInfo {
            code: format!("{lang_id:04x}"),
            label: "KB".to_string(),
        },
    }
}

/// Reads the live Windows keyboard input language (Hebrew `עב`, English `EN`, etc.)
/// for the currently focused HWND (including cross-process WebView2 child HWNDs).
pub fn get_active_keyboard_language() -> KeyboardLanguageInfo {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, GUITHREADINFO,
        };

        unsafe {
            let mut gui = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            let target_hwnd = if GetGUIThreadInfo(0, &mut gui).is_ok() && !gui.hwndFocus.0.is_null() {
                gui.hwndFocus
            } else {
                GetForegroundWindow()
            };
            let tid = if !target_hwnd.0.is_null() {
                GetWindowThreadProcessId(target_hwnd, None)
            } else {
                0
            };
            let hkl = GetKeyboardLayout(tid);
            lang_info_from_hkl(hkl.0 as isize)
        }
    }
    #[cfg(not(windows))]
    {
        KeyboardLanguageInfo {
            code: "en".to_string(),
            label: "EN".to_string(),
        }
    }
}

/// Cycles to the next installed Windows keyboard layout silently (no OS flyout banner over fullscreen!)
/// and returns the updated language indicator.
pub fn cycle_keyboard_language(window: &WebviewWindow) -> KeyboardLanguageInfo {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            ActivateKeyboardLayout, GetKeyboardLayout, GetKeyboardLayoutList, HKL,
            KLF_SETFORPROCESS,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, PostMessageW,
            GUITHREADINFO, WM_INPUTLANGCHANGEREQUEST,
        };

        unsafe {
            let mut gui = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            let focused_hwnd = if GetGUIThreadInfo(0, &mut gui).is_ok() && !gui.hwndFocus.0.is_null() {
                gui.hwndFocus
            } else {
                GetForegroundWindow()
            };
            let tid = if !focused_hwnd.0.is_null() {
                GetWindowThreadProcessId(focused_hwnd, None)
            } else {
                0
            };
            let cur_hkl = GetKeyboardLayout(tid);

            let count = GetKeyboardLayoutList(None);
            if count <= 1 {
                return lang_info_from_hkl(cur_hkl.0 as isize);
            }
            let mut list: Vec<HKL> = vec![HKL::default(); count as usize];
            let actual = GetKeyboardLayoutList(Some(&mut list)) as usize;
            if actual <= 1 {
                return lang_info_from_hkl(cur_hkl.0 as isize);
            }

            let cur_idx = list[..actual]
                .iter()
                .position(|h| h.0 == cur_hkl.0)
                .unwrap_or(0);
            let next_hkl = list[(cur_idx + 1) % actual];

            let _ = ActivateKeyboardLayout(next_hkl, KLF_SETFORPROCESS);
            if !focused_hwnd.0.is_null() {
                let _ = PostMessageW(
                    focused_hwnd,
                    WM_INPUTLANGCHANGEREQUEST,
                    WPARAM(0),
                    LPARAM(next_hkl.0 as isize),
                );
            }
            if let Ok(raw_hwnd) = window.hwnd() {
                let main_hwnd = HWND(raw_hwnd.0);
                if main_hwnd.0 != focused_hwnd.0 {
                    let _ = PostMessageW(
                        main_hwnd,
                        WM_INPUTLANGCHANGEREQUEST,
                        WPARAM(0),
                        LPARAM(next_hkl.0 as isize),
                    );
                }
            }
            lang_info_from_hkl(next_hkl.0 as isize)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        KeyboardLanguageInfo {
            code: "en".to_string(),
            label: "EN".to_string(),
        }
    }
}

/// Triggers native Windows 10/11 neural Voice Typing (`Win + H`) directly into the focused chat textarea.
pub fn send_windows_voice_typing_shortcut() -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_H, VK_LWIN,
        };

        let make_key = |vk, flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };

        let inputs = [
            make_key(VK_LWIN, Default::default()),
            make_key(VK_H, Default::default()),
            make_key(VK_H, KEYEVENTF_KEYUP),
            make_key(VK_LWIN, KEYEVENTF_KEYUP),
        ];

        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent == 0 {
            return Err("Failed sending Win+H shortcut for Windows Voice Typing".to_string());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Windows Voice Typing is only available on Windows".to_string())
    }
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
