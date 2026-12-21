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
        // macOS: NSWindow.sharingType = none (hidden from screen sharing / recordings)
        window
            .set_content_protected(exclude)
            .map_err(|e| format!("set_content_protected failed: {e}"))
    }
}

#[cfg(windows)]
mod floating_hud {
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::Shell::{ITaskbarList2, TaskbarList};
    use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, CallWindowProcW, GetForegroundWindow, GetWindowLongPtrW,
        GetWindowThreadProcessId, IsIconic, IsWindow, PostMessageW, SetForegroundWindow,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, GWLP_WNDPROC, GWL_EXSTYLE, HWND_NOTOPMOST,
        HWND_TOPMOST, MA_NOACTIVATE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, WM_ACTIVATE,
        WM_APP, WM_MOUSEACTIVATE, WNDPROC, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, GetClassNameW, GetWindowRect, IsWindowVisible, RemovePropW, SetPropW, GWL_STYLE,
        WS_CAPTION,
    };

    const WM_POINTERACTIVATE_MSG: u32 = 0x024B;
    const PA_NOACTIVATE_RES: isize = 3;
    pub const WM_APP_BOUNCE_FOCUS: u32 = WM_APP + 0x51;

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

    /// Tells the shell to ignore this window when deciding whether a fullscreen app is active,
    /// so showing / focusing our floating panels never pops the Taskbar over fullscreen video.
    pub fn mark_non_rude(hwnd: HWND) {
        unsafe {
            let _ = SetPropW(hwnd, windows::core::w!("NonRudeHWND"), HANDLE(std::ptr::dangling_mut()));
        }
    }

    /// The window currently declared "fullscreen" to the shell (0 = none).
    static MARKED_FULLSCREEN: AtomicIsize = AtomicIsize::new(0);
    static UNMARK_PENDING: AtomicBool = AtomicBool::new(false);
    const WM_APP_UNMARK_FULLSCREEN: u32 = WM_APP + 0x52;
    /// Un-declaring while focus is still changing hands makes the Taskbar flash, so wait a beat.
    const UNMARK_DELAY: std::time::Duration = std::time::Duration::from_millis(450);

    /// While the user types over a fullscreen app our window must hold the foreground, and
    /// `NonRudeHWND` alone does not keep the Taskbar down after a real mouse click. So for exactly
    /// that period we declare the window fullscreen (`ITaskbarList2::MarkFullscreenWindow`),
    /// which keeps the Taskbar underneath it.
    fn set_taskbar_suppressed(hwnd: HWND, on: bool) {
        let marked = MARKED_FULLSCREEN.load(Ordering::Acquire) == hwnd.0 as isize;
        if on {
            UNMARK_PENDING.store(false, Ordering::Release);
            if !marked {
                declare_fullscreen(hwnd, true);
            }
        } else if marked && !UNMARK_PENDING.swap(true, Ordering::AcqRel) {
            let target = hwnd.0 as isize;
            std::thread::spawn(move || {
                std::thread::sleep(UNMARK_DELAY);
                unsafe {
                    let _ = PostMessageW(
                        HWND(target as *mut _),
                        WM_APP_UNMARK_FULLSCREEN,
                        WPARAM(0),
                        LPARAM(0),
                    );
                }
            });
        }
    }

    fn declare_fullscreen(hwnd: HWND, on: bool) {
        MARKED_FULLSCREEN.store(if on { hwnd.0 as isize } else { 0 }, Ordering::Release);
        unsafe {
            if on {
                let _ = RemovePropW(hwnd, windows::core::w!("NonRudeHWND"));
            }
            let taskbar: windows::core::Result<ITaskbarList2> =
                CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER);
            if let Ok(taskbar) = taskbar {
                if taskbar.HrInit().is_ok() {
                    let _ = taskbar.MarkFullscreenWindow(hwnd, on);
                }
            }
            if !on {
                mark_non_rude(hwnd);
            }
        }
    }

    /// The shell re-evaluates on activation, so repeat the declaration once we hold the foreground.
    pub fn reassert_taskbar_suppressed(hwnd: HWND) {
        if MARKED_FULLSCREEN.load(Ordering::Acquire) == hwnd.0 as isize {
            declare_fullscreen(hwnd, true);
        }
    }

    /// Already focused for typing: repeating the activation (second click, double click)
    /// would only make the shell re-evaluate and raise the Taskbar.
    pub fn is_typing_in(hwnd: HWND) -> bool {
        !MAIN_NOACTIVATE.load(Ordering::Acquire) && unsafe { GetForegroundWindow().0 == hwnd.0 }
    }

    /// Before hiding a window we typed in over fullscreen video, hand focus straight back to the
    /// video, so Windows never picks another window (and flashes the Taskbar) in between.
    pub fn release_focus_to_fullscreen(hwnd: HWND) {
        if MARKED_FULLSCREEN.load(Ordering::Acquire) == hwnd.0 as isize {
            restore_last_external_foreground();
        }
    }

    /// True when the app the user is looking at covers its whole monitor without a title bar
    /// (fullscreen video, Zoom, slideshow, game).
    pub fn is_external_fullscreen_active() -> bool {
        unsafe {
            let mut hwnd = GetForegroundWindow();
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == std::process::id() {
                hwnd = HWND(LAST_EXTERNAL_FG.load(Ordering::Acquire) as *mut _);
            }
            if hwnd.0.is_null()
                || !IsWindow(hwnd).as_bool()
                || !IsWindowVisible(hwnd).as_bool()
                || IsIconic(hwnd).as_bool()
            {
                return false;
            }
            let mut class = [0u16; 64];
            let len = GetClassNameW(hwnd, &mut class).max(0) as usize;
            let class = String::from_utf16_lossy(&class[..len]);
            if matches!(class.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd") {
                return false;
            }
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
            if style & WS_CAPTION.0 == WS_CAPTION.0 {
                return false;
            }
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_err() {
                return false;
            }
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                return false;
            }
            let m = info.rcMonitor;
            rect.left <= m.left && rect.top <= m.top && rect.right >= m.right && rect.bottom >= m.bottom
        }
    }

    /// Configures permanent floating HUD extended style:
    /// `WS_EX_TOOLWINDOW | WS_EX_TOPMOST` + optional `WS_EX_NOACTIVATE`, stripping `WS_EX_APPWINDOW`.
    /// Never flips `WS_EX_TOOLWINDOW` off at runtime -> zero Taskbar glitches or visibility races.
    pub fn apply_hud_exstyle(hwnd: HWND, noactivate: bool) {
        // Every switch into / out of typing mode passes through here
        set_taskbar_suppressed(hwnd, !noactivate && is_external_fullscreen_active());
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
                reassert_taskbar_suppressed(hwnd);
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
            reassert_taskbar_suppressed(hwnd);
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
        if msg == WM_APP_UNMARK_FULLSCREEN {
            if UNMARK_PENDING.swap(false, Ordering::AcqRel) {
                declare_fullscreen(hwnd, false);
            }
            return LRESULT(0);
        }
        if noact_flag.load(Ordering::Acquire) {
            if msg == WM_MOUSEACTIVATE {
                return LRESULT(MA_NOACTIVATE as isize);
            }
            if msg == WM_POINTERACTIVATE_MSG {
                return LRESULT(PA_NOACTIVATE_RES);
            }
            if msg == WM_APP_BOUNCE_FOCUS {
                restore_last_external_foreground();
                // The window may have been hidden since this was posted. Lifting also shows it,
                // which would leave a transparent window blocking clicks and pen input.
                if IsWindowVisible(hwnd).as_bool() {
                    lift_to_absolute_top_noactivate(hwnd);
                }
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
        mark_non_rude(hwnd);
        apply_hud_exstyle(hwnd, true);
    }
}

/// Whether a fullscreen external app is currently in front (never steal its focus uninvited).
pub fn is_external_fullscreen_active() -> bool {
    #[cfg(windows)]
    {
        floating_hud::is_external_fullscreen_active()
    }
    #[cfg(not(windows))]
    {
        false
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

/// Orders the chat and the pinned window: whichever the user touched last stays on top.
/// While the pinned window is on top it is *owned* by the chat, so Windows keeps it there however
/// often the chat is re-raised; otherwise the two are independent and the chat is lifted over it.
pub fn set_pinned_layer(viewer: &WebviewWindow, main: &WebviewWindow, viewer_on_top: bool) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowLongPtrW, SetWindowPos, GWLP_HWNDPARENT, HWND_TOPMOST, SWP_NOACTIVATE,
            SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE,
        };
        if let (Ok(viewer), Ok(main)) = (viewer.hwnd(), main.hwnd()) {
            let (viewer, main) = (HWND(viewer.0), HWND(main.0));
            let owner = if viewer_on_top { main.0 as isize } else { 0 };
            unsafe {
                let _ = SetWindowLongPtrW(viewer, GWLP_HWNDPARENT, owner);
                let _ = SetWindowPos(
                    if viewer_on_top { viewer } else { main },
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                );
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (viewer, main, viewer_on_top);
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
            floating_hud::release_focus_to_fullscreen(hwnd);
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

        if let Ok(raw_hwnd) = window.hwnd() {
            if floating_hud::is_typing_in(HWND(raw_hwnd.0)) {
                return;
            }
            // A late request after hiding must not move the keyboard to an invisible window
            if !unsafe {
                windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(HWND(raw_hwnd.0)).as_bool()
            } {
                return;
            }
        }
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
        // Follow the user into full-screen app Spaces (needs the Accessory activation policy)
        let _ = window.set_visible_on_all_workspaces(true);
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

    #[cfg(target_os = "macos")]
    {
        // On macOS the layout is in points (logical units), not physical pixels
        let _ = window.set_visible_on_all_workspaces(true);
        let _ = window.set_position(tauri::LogicalPosition::new(bounds.x as f64, bounds.y as f64));
        let _ = window.set_size(tauri::LogicalSize::new(bounds.width as f64, target_h as f64));
        let _ = window.set_always_on_top(true);
        let _ = window.show();
        crate::diagnostics::record(
            "info",
            "window",
            format!(
                "overlay placed at {},{} size {}x{} (points); actual {:?} {:?}",
                bounds.x,
                bounds.y,
                bounds.width,
                target_h,
                window.outer_position().ok(),
                window.outer_size().ok()
            ),
        );
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = window.set_position(PhysicalPosition::new(bounds.x, bounds.y));
        let _ = window.set_size(PhysicalSize::new(bounds.width, target_h));
        let _ = window.set_always_on_top(true);
        let _ = window.show();
    }
    Ok(())
}

/// Shows the floating image viewer window as a TOPMOST toolwindow WITHOUT stealing keyboard focus
/// from the chat input.
pub fn show_viewer_window(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        if let Ok(raw_hwnd) = window.hwnd() {
            let hwnd = HWND(raw_hwnd.0);
            // The viewer has no text input, so it never needs keyboard focus
            floating_hud::mark_non_rude(hwnd);
            floating_hud::apply_hud_exstyle(hwnd, true);
            floating_hud::lift_to_absolute_top_noactivate(hwnd);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window.set_visible_on_all_workspaces(true);
        let _ = window.set_always_on_top(true);
        let _ = window.show();
    }
}

/// Hides the floating image viewer window cleanly without touching foreground focus.
pub fn hide_viewer_window(window: &WebviewWindow) {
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

/// Positions the floating image viewer BESIDE the main chat window (never overlapping it):
/// - dock == "left"  -> opens to the RIGHT of the chat window
/// - dock == "right" -> opens to the LEFT of the chat window
/// - dock == "center" -> picks whichever side of chat has more room
pub fn position_viewer_beside_main(
    viewer: &WebviewWindow,
    main: &WebviewWindow,
    dock: &str,
    already_open: usize,
    (width, height): (f64, f64),
) {
    let main_pos = match main.outer_position() {
        Ok(p) => p,
        Err(_) => return,
    };
    let main_size = match main.outer_size() {
        Ok(s) => s,
        Err(_) => return,
    };
    let monitor = main
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| main.primary_monitor().ok().flatten());
    let Some(mon) = monitor else { return };

    let mp = mon.position();
    let ms = mon.size();
    let scale = mon.scale_factor();
    let mon_left = mp.x;
    let mon_top = mp.y;
    let mon_right = mp.x + ms.width as i32;
    let mon_bottom = mp.y + ms.height as i32;

    let gap = (12.0 * scale) as i32;
    let margin = (12.0 * scale) as i32;
    let vw = ((width * scale) as i32).min((ms.width as i32 - margin * 2).max(240));
    let vh = ((height * scale) as i32).min((ms.height as i32 - margin * 2).max(200));

    let right_x = main_pos.x + main_size.width as i32 + gap;
    let left_x = main_pos.x - vw - gap;
    let space_right = mon_right - (main_pos.x + main_size.width as i32);
    let space_left = main_pos.x - mon_left;

    let prefer_right = match dock {
        "left" => true,
        "right" => false,
        _ => space_right >= space_left,
    };

    let raw_x = if prefer_right {
        if right_x + vw <= mon_right - margin || space_right >= space_left {
            right_x
        } else {
            left_x
        }
    } else if left_x >= mon_left + margin || space_left >= space_right {
        left_x
    } else {
        right_x
    };

    // Cascade additional windows so each title bar stays reachable
    let step = (34.0 * scale) as i32 * already_open as i32;
    let raw_x = raw_x + step;

    let clamped_x = raw_x.clamp(mon_left + margin, (mon_right - vw - margin).max(mon_left + margin));
    let clamped_y = (main_pos.y + step)
        .clamp(mon_top + margin, (mon_bottom - vh - margin).max(mon_top + margin));

    let _ = viewer.set_position(PhysicalPosition::new(clamped_x, clamped_y));
    let _ = viewer.set_size(PhysicalSize::new(vw as u32, vh as u32));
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

/// Our floating windows have no "maximized" look or button: getting into that state (double tap on
/// the title bar, dragging to the screen edge) left the chat zoomed with no way back.
pub fn undo_maximize(window: &WebviewWindow) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
        crate::diagnostics::record("info", "window", "maximize undone");
    }
}

/// Reads the current physical bounds of the main window when it is visible and not minimized
/// (ignoring Windows' -32000 minimized sentinel coordinates).
pub fn read_current_window_bounds(window: &WebviewWindow) -> Option<SavedWindowBounds> {
    if !window.is_visible().unwrap_or(false)
        || window.is_minimized().unwrap_or(false)
        || window.is_maximized().unwrap_or(false)
    {
        return None;
    }
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    if pos.x <= -10000 || pos.y <= -10000 || size.width < 200 || size.height < 160 {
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
    if bounds.width < 200 || bounds.height < 160 || bounds.width > 4200 || bounds.height > 3000 {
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
    #[cfg(target_os = "macos")]
    {
        let (code, label) = crate::mac_utils::current_keyboard_language();
        KeyboardLanguageInfo { code, label }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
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
    #[cfg(target_os = "macos")]
    {
        let _ = window;
        let (code, label) = crate::mac_utils::cycle_keyboard_language();
        KeyboardLanguageInfo { code, label }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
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
            GetCursorPos, PostMessageW, HTBOTTOM, HTBOTTOMLEFT, HTBOTTOMRIGHT, HTLEFT, HTRIGHT,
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
            // POST, never SEND: SendMessageW would run Windows' modal resize loop *inside* the
            // WebView2 IPC callback that invoked us, which can wedge the whole UI permanently.
            let _ = PostMessageW(hwnd, WM_NCLBUTTONDOWN, WPARAM(ht_code as usize), lparam);
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (window, direction);
        Ok(())
    }
}

#[cfg(all(test, windows))]
mod hidden_window_tests {
    use super::floating_hud;
    use windows::core::w;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, IsWindowVisible, SendMessageW, WS_EX_NOACTIVATE, WS_POPUP,
    };

    /// A focus bounce can still be queued when the window is hidden. It used to show the window
    /// again while its content stayed transparent, which blocked every click in that area.
    #[test]
    fn late_focus_bounce_does_not_bring_back_a_hidden_window() {
        unsafe {
            let hwnd = CreateWindowExW(
                WS_EX_NOACTIVATE,
                w!("STATIC"),
                w!("sunsync-test"),
                WS_POPUP,
                -32000,
                -32000,
                1,
                1,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            floating_hud::install_subclass(hwnd, false);

            floating_hud::lift_to_absolute_top_noactivate(hwnd);
            assert!(IsWindowVisible(hwnd).as_bool());
            floating_hud::hide_hwnd(hwnd);
            SendMessageW(hwnd, floating_hud::WM_APP_BOUNCE_FOCUS, WPARAM(0), LPARAM(0));
            let came_back = IsWindowVisible(hwnd).as_bool();

            let _ = DestroyWindow(hwnd);
            assert!(!came_back, "hidden window became visible again");
        }
    }
}
