use image::DynamicImage;
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri_plugin_opener::OpenerExt;

use crate::ai_proxy::{self, ProxyRequest, ProxySimpleResponse};
use crate::capture::{self, CaptureSessionPayload, NormalizedRegion, ProcessedScreenshot};
use crate::companion_server::{self, CompanionStatus};
use crate::db::{AttachmentRecord, CompanionSessionRecord, ConversationRecord, MessageRecord};
use crate::diagnostics::{self, DiagnosticExport};
use crate::oauth::{self, GoogleAuthStatus};
use crate::pen_utils::{self, PenHardwareInfo, PenSetupResult};
use crate::secrets;
use crate::state::{AppState, CompanionBroadcastEvent};
use crate::{viewer, window_utils};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRuntimeInfo {
    pub is_portable: bool,
    pub data_dir: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickActionCaptureEvent {
    pub screenshot: ProcessedScreenshot,
    pub prompt: Option<String>,
    pub action_label: Option<String>,
    pub custom_mode: bool,
    /// Explicit per-capture decision whether to open the PC overlay panel
    /// (resolved from user's Companion preference or Quick Menu toggle).
    pub open_pc_panel: bool,
}

#[tauri::command]
pub fn get_app_runtime_info(state: State<'_, AppState>) -> AppRuntimeInfo {
    AppRuntimeInfo {
        is_portable: state.is_portable,
        data_dir: state.data_dir.to_string_lossy().to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

// ============================================================================
// Window & Overlay Controls
// ============================================================================

#[tauri::command]
pub fn show_main_panel(app: AppHandle, steal_focus: Option<bool>) -> Result<(), String> {
    show_panel(app, steal_focus.unwrap_or(true), false)
}

/// Shows the chat (and the pinned image viewer, if open). Unless `explicit_typing` is set,
/// keyboard focus is never taken away from a fullscreen app, so the Taskbar stays hidden.
fn show_panel(app: AppHandle, steal_focus: bool, explicit_typing: bool) -> Result<(), String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        let allow_steal =
            steal_focus && (explicit_typing || !window_utils::is_external_fullscreen_active());
        // Restore the pinned image windows alongside the chat
        viewer::show_all(&app_clone);
        if let Some(win) = app_clone.get_webview_window("main") {
            window_utils::force_show_above_fullscreen(&win, allow_steal);
            viewer::keep_order(&app_clone);
            let _ = app_clone.emit("panel-animate-open", ());
        }
    });
    Ok(())
}

#[tauri::command]
pub fn hide_main_panel(app: AppHandle) -> Result<(), String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        viewer::hide_all(&app_clone);
        if let Some(win) = app_clone.get_webview_window("main") {
            window_utils::hide_main_panel_cleanly(&win);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn activate_main_panel_for_input(app: AppHandle, auto: Option<bool>) -> Result<(), String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        // Automatic composer focus must not pull focus away from fullscreen video
        if auto.unwrap_or(false) && window_utils::is_external_fullscreen_active() {
            return;
        }
        if let Some(win) = app_clone.get_webview_window("main") {
            window_utils::activate_main_panel_for_input(&win);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn return_to_fullscreen_hud(app: AppHandle) -> Result<(), String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_clone.get_webview_window("main") {
            window_utils::return_to_fullscreen_hud_if_needed(&win);
            viewer::keep_order(&app_clone);
        }
    });
    Ok(())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn get_keyboard_language() -> window_utils::KeyboardLanguageInfo {
    window_utils::get_active_keyboard_language()
}

/// macOS input-source APIs must run on the main thread.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn get_keyboard_language(
    app: AppHandle,
) -> Result<window_utils::KeyboardLanguageInfo, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let _ = app.run_on_main_thread(move || {
        let _ = tx.send(window_utils::get_active_keyboard_language());
    });
    rx.await.map_err(|_| "Failed reading keyboard layout".to_string())
}

#[tauri::command]
pub async fn cycle_keyboard_language(
    app: AppHandle,
) -> Result<window_utils::KeyboardLanguageInfo, String> {
    let app_clone = app.clone();
    let (tx, rx) = tokio::sync::oneshot::channel::<window_utils::KeyboardLanguageInfo>();
    let _ = app.run_on_main_thread(move || {
        let info = if let Some(win) = app_clone.get_webview_window("main") {
            window_utils::cycle_keyboard_language(&win)
        } else {
            window_utils::get_active_keyboard_language()
        };
        let _ = tx.send(info);
    });
    rx.await
        .map_err(|_| "Failed cycling keyboard layout".to_string())
}

#[tauri::command]
pub async fn start_windows_voice_typing(app: AppHandle) -> Result<(), String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_clone.get_webview_window("main") {
            window_utils::activate_main_panel_for_input(&win);
        }
    });
    // Wait briefly so WebView2 textarea has live OS keyboard focus before Win+H opens
    tokio::time::sleep(Duration::from_millis(90)).await;
    tokio::task::spawn_blocking(window_utils::send_windows_voice_typing_shortcut)
        .await
        .map_err(|e| format!("Voice typing thread error: {e}"))?
}

#[tauri::command]
pub fn minimize_main_panel(app: AppHandle) -> Result<(), String> {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        viewer::hide_all(&app_clone);
        if let Some(win) = app_clone.get_webview_window("main") {
            window_utils::minimize_main_panel_smart(&win);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn toggle_main_panel(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_visible().unwrap_or(false) && !win.is_minimized().unwrap_or(false) {
            let _ = app.emit("panel-request-close", ());
        } else {
            // Focus chat input immediately when opening the panel
            show_main_panel(app, Some(true))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn set_exclude_from_capture(app: AppHandle, exclude: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        window_utils::set_exclude_from_capture(&win, exclude)?;
    }
    viewer::set_exclude_from_capture(&app, exclude);
    Ok(())
}

#[tauri::command]
pub fn set_panel_dock_position(
    app: AppHandle,
    state: State<'_, AppState>,
    dock: String,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        window_utils::position_main_panel_dock(&win, &dock)?;
        if let Some(bounds) = window_utils::read_current_window_bounds(&win) {
            if let Ok(json) = serde_json::to_string(&bounds) {
                let _ = state.db.set_setting("panel_bounds", &json);
            }
        }
    }
    Ok(())
}

/// Resets the floating panel back to its clean default position & size on the primary monitor
/// and immediately brings it into view (rescue action from the System Tray right-click menu).
#[tauri::command]
pub fn reset_main_panel_bounds(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let _ = state.db.set_setting("panel_bounds", "");
    let saved_dock = state
        .db
        .get_setting("panel_dock")
        .ok()
        .flatten()
        .unwrap_or_else(|| "left".to_string());
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        window_utils::position_main_panel_dock(&win, &saved_dock)?;
        window_utils::force_show_above_fullscreen(&win, true);
        let _ = app.emit("panel-animate-open", ());
    }
    Ok(())
}

#[tauri::command]
pub fn start_resize_window(app: AppHandle, direction: String) -> Result<(), String> {
    let app_clone = app.clone();
    app.run_on_main_thread(move || {
        if let Some(win) = app_clone.get_webview_window("main") {
            let _ = window_utils::start_native_resize(&win, &direction);
        }
    })
    .map_err(|e| format!("Failed dispatching resize on main thread: {e}"))
}

#[derive(Serialize)]
pub struct WindowDragStart {
    window: (i32, i32),
    /// Mouse cursor relative to the window's corner (only used for mouse drags).
    grab: (i32, i32),
}

/// The window's top-left corner in physical pixels, read straight from Windows.
fn window_corner(window: &tauri::WebviewWindow) -> Result<(i32, i32), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, RECT};
        use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
        let hwnd = HWND(window.hwnd().map_err(|e| e.to_string())?.0);
        let mut rect = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(|e| e.to_string())?;
        Ok((rect.left, rect.top))
    }
    #[cfg(not(windows))]
    {
        let pos = window.outer_position().map_err(|e| e.to_string())?;
        Ok((pos.x, pos.y))
    }
}

// The drag commands are async so they run off the UI thread: a busy UI thread must not hold
// every step of the drag back.

/// Start of a title-bar drag of the calling window, in physical pixels.
#[tauri::command]
pub async fn begin_window_drag(window: tauri::WebviewWindow) -> Result<WindowDragStart, String> {
    let corner = window_corner(&window)?;
    // A finger does not need the mouse cursor, so a missing cursor must not stop the drag
    let grab = window
        .cursor_position()
        .map(|c| (c.x as i32 - corner.0, c.y as i32 - corner.1))
        .unwrap_or((0, 0));
    Ok(WindowDragStart { window: corner, grab })
}

/// Keeps the calling window under the mouse cursor while its title bar is dragged.
#[tauri::command]
pub async fn move_window_with_cursor(
    window: tauri::WebviewWindow,
    grab_x: i32,
    grab_y: i32,
) -> Result<(), String> {
    let cursor = window.cursor_position().map_err(|e| e.to_string())?;
    move_window_to(window, cursor.x as i32 - grab_x, cursor.y as i32 - grab_y).await
}

/// Moves the calling window while a finger drags its title bar.
#[tauri::command]
pub async fn move_window_to(window: tauri::WebviewWindow, x: i32, y: i32) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOSIZE,
            SWP_NOZORDER,
        };
        let hwnd = HWND(window.hwnd().map_err(|e| e.to_string())?.0);
        // Async: queued to the window's own thread without waiting for it
        unsafe {
            SetWindowPos(
                hwnd,
                None,
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS,
            )
        }
        .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        window
            .set_position(tauri::PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())
    }
}

/// One line per window drag, so a drag that stops or lags can be understood from the log.
#[tauri::command]
pub fn log_window_drag(summary: String) {
    crate::diagnostics::record("info", "window-drag", summary.chars().take(300).collect::<String>());
}

// ============================================================================
// Screen Capture Engine (Region Select + Full Virtual Screen)
// ============================================================================

/// RAII guard that resets `capture_in_progress` even on early error returns.
struct CaptureGuard<'a>(&'a std::sync::atomic::AtomicBool);
impl Drop for CaptureGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Hides the assistant panel (and any open overlay), waits cleanly for Windows DWM to remove the window & drop shadow,
/// and opens the frameless multi-monitor Region Select overlay (either Frozen or Live mode).
#[tauri::command]
pub async fn start_region_capture(
    app: AppHandle,
    state: State<'_, AppState>,
    freeze: Option<bool>,
) -> Result<(), String> {
    if state
        .capture_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _capture_guard = CaptureGuard(&state.capture_in_progress);

    // Remember external foreground window before hiding/showing overlays
    window_utils::remember_external_foreground();
    diagnostics::record("info", "capture", "start_region_capture begin");

    // Hide any currently visible HUD synchronously via Win32 SW_HIDE (keeps WebView2 hot & synced)
    let (hide_tx, hide_rx) = tokio::sync::oneshot::channel::<bool>();
    let app_hide = app.clone();
    let _ = app.run_on_main_thread(move || {
        let mut had_visible = false;
        if let Some(overlay) = app_hide.get_webview_window("overlay") {
            if overlay.is_visible().unwrap_or(false) {
                had_visible = true;
            }
            window_utils::hide_overlay_cleanly(&overlay);
        }
        if let Some(main_win) = app_hide.get_webview_window("main") {
            if main_win.is_visible().unwrap_or(false) {
                had_visible = true;
                window_utils::hide_main_panel_cleanly(&main_win);
            }
        }
        had_visible |= viewer::any_visible(&app_hide);
        viewer::hide_all(&app_hide);
        let _ = hide_tx.send(had_visible);
    });
    let had_visible_window = hide_rx.await.unwrap_or(false);

    // Resolve freeze preference (explicit arg or persisted setting, default true)
    let should_freeze = match freeze {
        Some(f) => f,
        None => state
            .db
            .get_setting("freeze_screen_on_capture")
            .ok()
            .flatten()
            .map(|v| v != "false")
            .unwrap_or(true),
    };

    // Wait 90ms when hiding our panel so Windows DWM removes its drop shadow;
    // when already hidden (e.g. fullscreen YouTube hotkey), start capture near-instantly!
    let settle_ms = if had_visible_window { 90 } else { 10 };
    tokio::time::sleep(Duration::from_millis(settle_ms)).await;

    static SESSION_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let session_id = SESSION_SEQ.fetch_add(1, Ordering::Relaxed);

    let (bounds, payload) = if should_freeze {
        // Two-phase freeze: grab the pixels now (fast), show the overlay immediately, and encode
        // the dimmed backdrop image right after. The screen is static, so the overlay looks the
        // same before and after the backdrop arrives, but selection becomes available much sooner.
        let captured = tokio::task::spawn_blocking(capture::capture_virtual_screen)
            .await
            .map_err(|e| format!("Capture thread panicked: {e}"))??;

        let bounds = captured.bounds;
        let payload = CaptureSessionPayload {
            preview_base64: None,
            preview_mime: None,
            frozen: true,
            bounds,
            monitors: captured.monitors.clone(),
            session_id,
            cursor: app.cursor_position().ok().map(|p| (p.x, p.y)),
        };
        {
            let mut guard = state.pending_capture.lock().map_err(|e| e.to_string())?;
            *guard = Some(captured);
        }
        (bounds, payload)
    } else {
        // Live Screen mode: screen keeps running underneath transparent overlay; snapshot taken on confirm!
        {
            let mut guard = state.pending_capture.lock().map_err(|e| e.to_string())?;
            *guard = None;
        }
        let (bounds, monitors) = tokio::task::spawn_blocking(capture::get_virtual_screen_layout)
            .await
            .map_err(|e| format!("Monitor layout thread error: {e}"))??;

        let payload = CaptureSessionPayload {
            preview_base64: None,
            preview_mime: None,
            frozen: false,
            bounds,
            monitors,
            session_id,
            cursor: app.cursor_position().ok().map(|p| (p.x, p.y)),
        };
        (bounds, payload)
    };

    if app.get_webview_window("overlay").is_some() {
        let app_clone = app.clone();
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let _ = app.run_on_main_thread(move || {
            let res = if let Some(overlay) = app_clone.get_webview_window("overlay") {
                // Deliver the fresh session payload BEFORE showing the overlay window
                let _ = overlay.emit("capture-session-ready", payload);
                window_utils::position_overlay_on_virtual_screen(
                    &overlay,
                    bounds,
                    should_freeze,
                )
            } else {
                Err("Overlay window not initialized".to_string())
            };
            let _ = tx.send(res);
        });
        rx.await
            .map_err(|_| "Overlay main-thread dispatch failed".to_string())??;

        diagnostics::record("info", "capture", "overlay shown (noactivate HUD)");

        if should_freeze {
            // Encode the frozen backdrop in the background and hand it to the overlay when ready
            let app_prev = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let image = match app_prev.try_state::<AppState>() {
                    Some(st) => match st.pending_capture.lock() {
                        Ok(g) => g.as_ref().map(|c| c.image.clone()),
                        Err(_) => None,
                    },
                    None => None,
                };
                // None = the user already finished/cancelled before the backdrop was needed
                let Some(image) = image else { return };
                if let Ok(p) = capture::encode_preview(&image) {
                    if let Some(ov) = app_prev.get_webview_window("overlay") {
                        let _ = ov.emit(
                            "capture-preview-ready",
                            capture::CapturePreviewPayload {
                                session_id,
                                preview_base64: p.data_base64,
                                preview_mime: p.mime_type,
                            },
                        );
                    }
                }
            });
        }

        // Overlay is permanently non-activating, so register a temporary global Escape hotkey
        // to cancel capture cleanly WITHOUT stealing focus or exiting YouTube fullscreen!
        let _ = app.global_shortcut().unregister("Escape");
        let _ = app
            .global_shortcut()
            .on_shortcut("Escape", move |app_handle, _sc, event| {
                if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                    let _ = app_handle.global_shortcut().unregister("Escape");
                    if let Some(ov) = app_handle.get_webview_window("overlay") {
                        // Let CaptureOverlay paint a blank transparent frame before SW_HIDE
                        // so the next capture never flashes this old frozen screenshot!
                        let _ = ov.emit("capture-request-cancel", ());
                    }
                    let ah = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(120)).await;
                        let ah_inner = ah.clone();
                        let _ = ah.run_on_main_thread(move || {
                            if let Some(ov) = ah_inner.get_webview_window("overlay") {
                                if ov.is_visible().unwrap_or(false) {
                                    window_utils::hide_overlay_cleanly(&ov);
                                }
                            }
                        });
                    });
                    if let Some(st) = app_handle.try_state::<AppState>() {
                        if let Ok(mut guard) = st.pending_capture.lock() {
                            *guard = None;
                        }
                    }
                    diagnostics::record("info", "capture", "capture cancelled via Esc");
                }
            });
    } else {
        return Err("Overlay window not initialized".to_string());
    }

    Ok(())
}

fn capture_quality(state: &AppState) -> capture::CaptureQuality {
    let saved = state.db.get_setting("capture_quality").ok().flatten();
    capture::CaptureQuality::from_setting(saved.as_deref())
}

/// Captures the entire virtual screen (all monitors stitched) and immediately dispatches it.
#[tauri::command]
pub async fn capture_full_virtual_screen(
    app: AppHandle,
    state: State<'_, AppState>,
    open_pc_panel: bool,
) -> Result<ProcessedScreenshot, String> {
    if state
        .capture_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Capture already in progress".to_string());
    }
    let _capture_guard = CaptureGuard(&state.capture_in_progress);

    window_utils::remember_external_foreground();

    let (hide_tx, hide_rx) = tokio::sync::oneshot::channel::<bool>();
    let app_hide = app.clone();
    let _ = app.run_on_main_thread(move || {
        let mut had_visible = false;
        if let Some(overlay) = app_hide.get_webview_window("overlay") {
            if overlay.is_visible().unwrap_or(false) {
                had_visible = true;
            }
            window_utils::hide_overlay_cleanly(&overlay);
        }
        if let Some(main_win) = app_hide.get_webview_window("main") {
            if main_win.is_visible().unwrap_or(false) {
                had_visible = true;
                window_utils::hide_main_panel_cleanly(&main_win);
            }
        }
        had_visible |= viewer::any_visible(&app_hide);
        viewer::hide_all(&app_hide);
        let _ = hide_tx.send(had_visible);
    });
    let had_visible = hide_rx.await.unwrap_or(false);
    tokio::time::sleep(Duration::from_millis(if had_visible { 90 } else { 10 })).await;

    let quality = capture_quality(&state);
    let shot = tokio::task::spawn_blocking(move || {
        let captured = capture::capture_virtual_screen()?;
        capture::encode_capture(DynamicImage::ImageRgba8(captured.image), quality)
    })
    .await
    .map_err(|e| format!("Full capture thread error: {e}"))??;

    if open_pc_panel {
        show_main_panel(app.clone(), Some(true))?;
    }

    let _ = app.emit(
        "capture-completed",
        QuickActionCaptureEvent {
            screenshot: shot.clone(),
            prompt: None,
            action_label: Some("All screens".to_string()),
            custom_mode: true,
            open_pc_panel,
        },
    );

    Ok(shot)
}

/// Called by the Region Select Overlay once the user clicks an item in the Cursor-Anchored Quick Menu.
#[tauri::command]
pub async fn complete_region_capture(
    app: AppHandle,
    state: State<'_, AppState>,
    region: NormalizedRegion,
    prompt: Option<String>,
    action_label: Option<String>,
    custom_mode: bool,
    open_pc_panel: bool,
) -> Result<(), String> {
    let _ = app.global_shortcut().unregister("Escape");
    diagnostics::record(
        "info",
        "capture",
        format!(
            "complete_region_capture start (custom_mode={custom_mode}, open_pc={open_pc_panel})"
        ),
    );

    let quality = capture_quality(&state);

    // Grab frozen buffer immediately so cropping/JPEG encoding can run IN PARALLEL with hiding the overlay!
    let frozen_capture = {
        let mut guard = state.pending_capture.lock().map_err(|e| e.to_string())?;
        guard.take()
    };

    // Hide overlay synchronously on UI thread (via Win32 SW_HIDE) & ensure external app keeps focus
    let (hide_tx, hide_rx) = tokio::sync::oneshot::channel::<()>();
    let app_hide = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(overlay) = app_hide.get_webview_window("overlay") {
            window_utils::hide_overlay_cleanly(&overlay);
        }
        let _ = hide_tx.send(());
    });

    let shot = if let Some(captured) = frozen_capture {
        // Frozen mode: crop & compress concurrently while overlay hides -> near-zero transition latency!
        let crop_task =
            tokio::task::spawn_blocking(move || capture::crop_and_compress(&captured, region, quality));
        let _ = hide_rx.await;
        crop_task
            .await
            .map_err(|e| {
                let msg = format!("Crop thread error: {e}");
                diagnostics::record("error", "capture", &msg);
                msg
            })?
            .map_err(|e| {
                diagnostics::record("error", "capture", format!("Crop failed: {e}"));
                e
            })?
    } else {
        // Live Screen mode: overlay already painted transparent before SW_HIDE; brief 35ms settle then snap
        let _ = hide_rx.await;
        tokio::time::sleep(Duration::from_millis(35)).await;
        let captured = tokio::task::spawn_blocking(capture::capture_virtual_screen)
            .await
            .map_err(|e| format!("Live capture thread panicked: {e}"))??;
        tokio::task::spawn_blocking(move || capture::crop_and_compress(&captured, region, quality))
            .await
            .map_err(|e| {
                let msg = format!("Crop thread error: {e}");
                diagnostics::record("error", "capture", &msg);
                msg
            })?
            .map_err(|e| {
                diagnostics::record("error", "capture", format!("Crop failed: {e}"));
                e
            })?
    };

    diagnostics::record(
        "info",
        "capture",
        format!("crop ok ({}x{}), emitting capture-completed", shot.width, shot.height),
    );

    let payload = QuickActionCaptureEvent {
        screenshot: shot,
        prompt,
        action_label,
        custom_mode,
        open_pc_panel: open_pc_panel || custom_mode,
    };

    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.emit("capture-completed", payload);
    } else {
        let _ = app.emit("capture-completed", payload);
    }

    if open_pc_panel || custom_mode {
        // Focus chat input immediately after capture (both custom question and quick action)
        // "Custom question" means the user wants to type now; quick actions stay polite
        show_panel(app.clone(), true, custom_mode)?;
    }

    Ok(())
}

/// Helper to hide the capture overlay and return the cropped full-resolution RGBA image
/// without opening the Chat panel or invoking any AI provider.
async fn finalize_cropped_rgba(
    app: &AppHandle,
    state: &State<'_, AppState>,
    region: NormalizedRegion,
) -> Result<image::RgbaImage, String> {
    let _ = app.global_shortcut().unregister("Escape");

    let (hide_tx, hide_rx) = tokio::sync::oneshot::channel::<()>();
    let app_hide = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(overlay) = app_hide.get_webview_window("overlay") {
            window_utils::hide_overlay_cleanly(&overlay);
        }
        let _ = hide_tx.send(());
    });
    let _ = hide_rx.await;

    let frozen_capture = {
        let mut guard = state.pending_capture.lock().map_err(|e| e.to_string())?;
        guard.take()
    };

    let captured = match frozen_capture {
        Some(buf) => buf,
        None => {
            tokio::time::sleep(Duration::from_millis(35)).await;
            tokio::task::spawn_blocking(capture::capture_virtual_screen)
                .await
                .map_err(|e| format!("Live capture thread panicked: {e}"))??
        }
    };

    tokio::task::spawn_blocking(move || capture::crop_rgba(&captured, region))
        .await
        .map_err(|e| format!("Crop thread error: {e}"))?
}

/// Crops the selected region at lossless native resolution and copies it directly
/// to the Windows System Clipboard (`CF_DIB`) without opening the Chat panel.
#[tauri::command]
pub async fn copy_region_to_clipboard(
    app: AppHandle,
    state: State<'_, AppState>,
    region: NormalizedRegion,
) -> Result<(), String> {
    let cropped = finalize_cropped_rgba(&app, &state, region).await?;
    tokio::task::spawn_blocking(move || capture::copy_rgba_to_windows_clipboard(&cropped))
        .await
        .map_err(|e| format!("Clipboard copy thread error: {e}"))??;
    diagnostics::record("info", "capture", "copied region image to clipboard");
    Ok(())
}

/// Crops the selected region at lossless native resolution and opens a native Windows
/// "Save As" dialog to save it as PNG/JPEG without opening the Chat panel.
#[tauri::command]
pub async fn save_region_to_file(
    app: AppHandle,
    state: State<'_, AppState>,
    region: NormalizedRegion,
) -> Result<Option<String>, String> {
    let cropped = finalize_cropped_rgba(&app, &state, region).await?;
    let saved = tokio::task::spawn_blocking(move || capture::save_rgba_with_dialog(&cropped))
        .await
        .map_err(|e| format!("Save image dialog thread error: {e}"))??;
    if saved.is_some() {
        diagnostics::record("info", "capture", "saved region image to disk");
    }
    Ok(saved)
}

#[tauri::command]
pub fn cancel_region_capture(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let _ = app.global_shortcut().unregister("Escape");
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(overlay) = app_clone.get_webview_window("overlay") {
            window_utils::hide_overlay_cleanly(&overlay);
        }
    });
    if let Ok(mut guard) = state.pending_capture.lock() {
        *guard = None;
    }
    Ok(())
}

// ============================================================================
// Secure Secrets (Windows Credential Manager) & Google OAuth PKCE
// ============================================================================

#[tauri::command]
pub fn save_secret(key: String, value: String) -> Result<(), String> {
    secrets::set_secret(&key, &value)
}

#[tauri::command]
pub fn delete_secret(key: String) -> Result<(), String> {
    secrets::delete_secret(&key)
}

#[tauri::command]
pub fn has_secret(key: String) -> bool {
    secrets::has_secret(&key)
}

#[tauri::command]
pub async fn google_oauth_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
    client_id: String,
    client_secret: Option<String>,
) -> Result<GoogleAuthStatus, String> {
    oauth::start_google_oauth_flow(
        &state.http_client,
        &state.active_oauth_servers,
        client_id,
        client_secret,
        |url| {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|e| format!("Failed to open browser: {e}"))
        },
    )
    .await
}

#[tauri::command]
pub fn google_oauth_status() -> GoogleAuthStatus {
    oauth::get_google_auth_status()
}

#[tauri::command]
pub fn google_oauth_sign_out() -> Result<(), String> {
    oauth::sign_out_google()
}

#[tauri::command]
pub async fn openrouter_oauth_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let app_clone = app.clone();
    oauth::start_openrouter_oauth_flow(
        &state.http_client,
        &state.active_oauth_servers,
        move |url| {
            app_clone
                .opener()
                .open_url(url, None::<&str>)
                .map_err(|e| format!("Failed to open system browser: {e}"))
        },
    )
    .await
}

// ============================================================================
// CORS-Free Streaming AI HTTP Proxy
// ============================================================================

#[tauri::command]
pub async fn ai_proxy_request(
    state: State<'_, AppState>,
    req: ProxyRequest,
) -> Result<ProxySimpleResponse, String> {
    ai_proxy::execute_simple_request(&state, req).await
}

#[tauri::command]
pub async fn ai_proxy_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    req: ProxyRequest,
) -> Result<(), String> {
    ai_proxy::execute_streaming_request(app, &state, req).await
}

/// Runs quick platform checks and writes each result to the (redacted) diagnostics log, so a
/// tester only has to press "Export Diagnostics". `full` adds the checks that touch the user
/// (screen-recording prompt, clipboard). Returns the same lines for display.
#[tauri::command]
pub async fn run_platform_selftest(app: AppHandle, full: bool) -> Result<Vec<String>, String> {
    let mut lines: Vec<String> = Vec::new();
    let mut note = |ok: bool, name: &str, detail: String| {
        let line = format!("{} {name}: {detail}", if ok { "PASS" } else { "FAIL" });
        diagnostics::record(if ok { "info" } else { "warn" }, "selftest", &line);
        lines.push(line);
    };

    #[cfg(target_os = "macos")]
    note(true, "system", crate::mac_utils::system_summary());
    #[cfg(not(target_os = "macos"))]
    note(true, "system", format!("{} {}", std::env::consts::OS, std::env::consts::ARCH));
    note(true, "app", format!("SunSync {}", env!("CARGO_PKG_VERSION")));

    // Secret storage round trip (Keychain / Credential Manager)
    let secret_check = (|| -> Result<(), String> {
        secrets::set_secret("selftest_probe", "ok")?;
        let back = secrets::get_secret("selftest_probe")?;
        secrets::set_secret("selftest_probe", "")?;
        if back.as_deref() == Some("ok") {
            Ok(())
        } else {
            Err("value did not round-trip (storage is not persistent)".to_string())
        }
    })();
    note(secret_check.is_ok(), "secret-storage", secret_check.err().unwrap_or_else(|| "round trip ok".into()));

    let kb = tokio::task::spawn_blocking(window_utils::get_active_keyboard_language)
        .await
        .ok();
    #[cfg(not(target_os = "macos"))]
    if let Some(kb) = kb {
        note(true, "keyboard-layout", format!("{} ({})", kb.code, kb.label));
    }
    #[cfg(target_os = "macos")]
    {
        let _ = kb; // TIS must run on the main thread
        let (tx, rx) = tokio::sync::oneshot::channel();
        let _ = app.run_on_main_thread(move || {
            let _ = tx.send(window_utils::get_active_keyboard_language());
        });
        match rx.await {
            Ok(kb) => note(true, "keyboard-layout", format!("{} ({})", kb.code, kb.label)),
            Err(_) => note(false, "keyboard-layout", "main-thread read failed".into()),
        }
    }

    for label in ["main", "overlay"] {
        let state = app
            .get_webview_window(label)
            .map(|w| format!("exists, visible={:?}", w.is_visible().ok()))
            .unwrap_or_else(|| "missing".to_string());
        note(app.get_webview_window(label).is_some(), &format!("window-{label}"), state);
    }

    if full {
        match tokio::task::spawn_blocking(capture::capture_virtual_screen).await {
            Ok(Ok(shot)) => {
                let mons: Vec<String> = shot
                    .monitors
                    .iter()
                    .map(|m| format!("{}x{}@{},{} scale {}", m.width, m.height, m.x, m.y, m.scale_factor))
                    .collect();
                note(
                    true,
                    "screen-capture",
                    format!(
                        "canvas {}x{}, layout {}x{}, monitors [{}]",
                        shot.image.width(),
                        shot.image.height(),
                        shot.bounds.width,
                        shot.bounds.height,
                        mons.join("; ")
                    ),
                );
            }
            Ok(Err(e)) => note(false, "screen-capture", format!("{e} (is Screen Recording permission granted?)")),
            Err(e) => note(false, "screen-capture", format!("thread error: {e}")),
        }
        let clip = tokio::task::spawn_blocking(|| {
            let img = image::RgbaImage::from_pixel(8, 8, image::Rgba([255, 0, 0, 255]));
            capture::copy_rgba_to_windows_clipboard(&img)
        })
        .await;
        match clip {
            Ok(Ok(())) => note(true, "clipboard-image", "copied (paste somewhere to confirm a red square)".into()),
            Ok(Err(e)) => note(false, "clipboard-image", e),
            Err(e) => note(false, "clipboard-image", e.to_string()),
        }
    }
    Ok(lines)
}

#[tauri::command]
pub async fn cli_detect(cli: String) -> Result<crate::cli_proxy::CliStatus, String> {
    crate::cli_proxy::detect(cli).await
}

#[tauri::command]
pub async fn cli_logout(cli: String) -> Result<(), String> {
    crate::cli_proxy::logout(cli).await
}

#[tauri::command]
pub async fn cli_list_models(cli: String) -> Result<Vec<crate::cli_proxy::CliModel>, String> {
    crate::cli_proxy::list_models(cli).await
}

#[tauri::command]
pub async fn cli_chat_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    req: crate::cli_proxy::CliChatRequest,
) -> Result<(), String> {
    crate::cli_proxy::stream_chat(app, &state, req).await
}

#[tauri::command]
pub fn ai_proxy_cancel(state: State<'_, AppState>, request_id: String) {
    ai_proxy::cancel_stream(&state, &request_id);
}

// ============================================================================
// SQLite Conversations, Messages & Settings (with Live Companion Broadcast)
// ============================================================================

#[tauri::command]
pub fn db_get_setting(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    state.db.get_setting(&key)
}

#[tauri::command]
pub fn db_set_setting(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    if state.db.would_reset_completed_settings(&key, &value) {
        diagnostics::record("warn", "settings", "refused to overwrite configured settings with defaults");
        return Err("Refusing to overwrite your saved settings with first-run defaults".to_string());
    }
    state.db.set_setting(&key, &value)
}

#[tauri::command]
pub fn db_list_conversations(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<ConversationRecord>, String> {
    state.db.list_conversations(limit.unwrap_or(100))
}

#[tauri::command]
pub fn db_create_conversation(
    state: State<'_, AppState>,
    title: String,
    topic: String,
    summary: String,
) -> Result<ConversationRecord, String> {
    let rec = state.db.create_conversation(&title, &topic, &summary)?;
    let _ = state
        .companion
        .broadcast_tx
        .send(CompanionBroadcastEvent::ConversationsUpdated);
    Ok(rec)
}

#[tauri::command]
pub fn db_update_conversation(
    state: State<'_, AppState>,
    id: String,
    title: Option<String>,
    topic: Option<String>,
    summary: Option<String>,
) -> Result<(), String> {
    state.db.update_conversation(
        &id,
        title.as_deref(),
        topic.as_deref(),
        summary.as_deref(),
    )?;
    let _ = state
        .companion
        .broadcast_tx
        .send(CompanionBroadcastEvent::ConversationsUpdated);
    Ok(())
}

#[tauri::command]
pub fn db_delete_conversation(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_conversation(&id)?;
    let _ = state
        .companion
        .broadcast_tx
        .send(CompanionBroadcastEvent::ConversationsUpdated);
    Ok(())
}

#[tauri::command]
pub fn db_get_messages(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<Vec<MessageRecord>, String> {
    state.db.get_messages(&conversation_id)
}

#[tauri::command]
pub fn db_add_message(
    state: State<'_, AppState>,
    conversation_id: String,
    role: String,
    content: String,
    model_used: Option<String>,
    provider_used: Option<String>,
    attachments: Vec<AttachmentRecord>,
) -> Result<MessageRecord, String> {
    let msg = state.db.add_message(
        &conversation_id,
        &role,
        &content,
        model_used.as_deref(),
        provider_used.as_deref(),
        &attachments,
    )?;
    let _ = state
        .companion
        .broadcast_tx
        .send(CompanionBroadcastEvent::MessageAdded {
            conversation_id: conversation_id.clone(),
            message: msg.clone(),
        });
    let _ = state
        .companion
        .broadcast_tx
        .send(CompanionBroadcastEvent::ConversationsUpdated);
    Ok(msg)
}

#[tauri::command]
pub fn db_update_message_content(
    state: State<'_, AppState>,
    message_id: String,
    content: String,
) -> Result<(), String> {
    state.db.update_message_content(&message_id, &content)
}

#[tauri::command]
pub fn db_move_messages_to_new_chat(
    state: State<'_, AppState>,
    message_ids: Vec<String>,
    new_title: String,
    new_topic: String,
) -> Result<ConversationRecord, String> {
    let conv = state
        .db
        .move_messages_to_new_conversation(&message_ids, &new_title, &new_topic)?;
    let _ = state
        .companion
        .broadcast_tx
        .send(CompanionBroadcastEvent::ConversationsUpdated);
    Ok(conv)
}

// ============================================================================
// Companion LAN Server Commands & Live Streaming Broadcast
// ============================================================================

#[tauri::command]
pub fn companion_get_status(state: State<'_, AppState>) -> CompanionStatus {
    companion_server::get_status(&state.companion, Some(&state.db))
}

#[tauri::command]
pub async fn companion_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: u16,
    pin: Option<String>,
) -> Result<CompanionStatus, String> {
    companion_server::start_server(
        app,
        state.db.clone(),
        state.companion.clone(),
        state.companion_dist_dir.clone(),
        port,
        pin,
    )
    .await
}

#[tauri::command]
pub async fn companion_stop(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CompanionStatus, String> {
    companion_server::stop_server(&state.companion, &app, Some(&state.db)).await;
    Ok(companion_server::get_status(&state.companion, Some(&state.db)))
}

#[tauri::command]
pub async fn companion_refresh_network(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CompanionStatus, String> {
    companion_server::refresh_network_and_qr(
        app,
        state.db.clone(),
        state.companion.clone(),
        state.companion_dist_dir.clone(),
    )
    .await
}

#[tauri::command]
pub fn companion_list_sessions(
    state: State<'_, AppState>,
) -> Result<Vec<CompanionSessionRecord>, String> {
    companion_server::list_sessions(&state.db)
}

#[tauri::command]
pub fn companion_revoke_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<bool, String> {
    companion_server::revoke_session(&state.db, &state.companion, &app, &session_id)
}

#[tauri::command]
pub fn companion_revoke_all_sessions(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    companion_server::revoke_all_sessions(&state.db, &state.companion, &app)
}

#[tauri::command]
pub fn diagnostics_export(state: State<'_, AppState>) -> DiagnosticExport {
    let schema_ok = state.db.schema_version().unwrap_or(0) >= crate::constants::DB_SCHEMA_VERSION;
    let db_ok = state.db.check_integrity().unwrap_or(false) && schema_ok;
    diagnostics::build_export(state.is_portable, db_ok)
}

#[tauri::command]
pub fn db_export_conversations(state: State<'_, AppState>) -> Result<String, String> {
    state.db.export_conversations_json()
}

#[tauri::command]
pub fn db_import_conversations(
    state: State<'_, AppState>,
    json: String,
) -> Result<crate::db::ImportSummary, String> {
    if json.len() > 100 * 1024 * 1024 {
        return Err("The file is too large.".to_string());
    }
    state.db.import_conversations_json(&json)
}

#[tauri::command]
pub fn db_check_integrity(state: State<'_, AppState>) -> Result<bool, String> {
    state.db.check_integrity()
}

#[tauri::command]
pub fn companion_broadcast_stream(
    state: State<'_, AppState>,
    event: CompanionBroadcastEvent,
) -> Result<(), String> {
    let _ = state.companion.broadcast_tx.send(event);
    Ok(())
}

// ============================================================================
// System Integration: Auto-Start & Global Hotkey
// ============================================================================

#[tauri::command]
pub fn get_autostart_enabled(app: AppHandle) -> Result<bool, String> {
    app.autolaunch()
        .is_enabled()
        .map_err(|e| format!("Failed checking autostart: {e}"))
}

#[tauri::command]
pub fn set_autostart_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    if enabled {
        app.autolaunch()
            .enable()
            .map_err(|e| format!("Failed enabling autostart: {e}"))
    } else {
        app.autolaunch()
            .disable()
            .map_err(|e| format!("Failed disabling autostart: {e}"))
    }
}

#[tauri::command]
pub fn register_capture_hotkey(
    app: AppHandle,
    state: State<'_, AppState>,
    shortcut: String,
) -> Result<(), String> {
    let gs = app.global_shortcut();
    let prev_shortcut = state
        .db
        .get_setting("hotkey")
        .ok()
        .flatten()
        .unwrap_or_default();
    if !prev_shortcut.trim().is_empty() {
        let _ = gs.unregister(prev_shortcut.trim());
    }
    let shortcut_str = shortcut.trim().to_string();
    if shortcut_str.is_empty() {
        return Ok(());
    }
    let _ = gs.unregister(shortcut_str.as_str());
    if let Err(e) = gs.on_shortcut(shortcut_str.as_str(), move |app_handle, _sc, event| {
        if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
            let _ = app_handle.emit("hotkey-capture-triggered", ());
        }
    }) {
        // Restore previously working shortcut so an invalid shortcut never leaves the user without one
        if !prev_shortcut.trim().is_empty() && prev_shortcut != shortcut_str {
            let _ = gs.on_shortcut(prev_shortcut.as_str(), move |app_handle, _sc, event| {
                if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                    let _ = app_handle.emit("hotkey-capture-triggered", ());
                }
            });
        }
        return Err(format!("Failed to register global shortcut '{shortcut_str}': {e}"));
    }
    Ok(())
}

#[tauri::command]
pub fn register_toggle_hotkey(
    app: AppHandle,
    state: State<'_, AppState>,
    shortcut: String,
) -> Result<(), String> {
    let gs = app.global_shortcut();
    let prev_shortcut = state
        .db
        .get_setting("toggle_hotkey")
        .ok()
        .flatten()
        .unwrap_or_else(|| "CommandOrControl+Shift+Tab".to_string());
    if !prev_shortcut.trim().is_empty() {
        let _ = gs.unregister(prev_shortcut.trim());
    }
    let shortcut_str = shortcut.trim().to_string();
    if shortcut_str.is_empty() {
        return Ok(());
    }
    let _ = gs.unregister(shortcut_str.as_str());
    if let Err(e) = gs.on_shortcut(shortcut_str.as_str(), move |app_handle, _sc, event| {
        if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
            let _ = toggle_main_panel(app_handle.clone());
        }
    }) {
        if !prev_shortcut.trim().is_empty() && prev_shortcut != shortcut_str {
            let _ = gs.on_shortcut(prev_shortcut.as_str(), move |app_handle, _sc, event| {
                if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                    let _ = toggle_main_panel(app_handle.clone());
                }
            });
        }
        return Err(format!("Failed to register toggle shortcut '{shortcut_str}': {e}"));
    }
    Ok(())
}

// ============================================================================
// Windows Pen & Stylus Detection + Shortcut Setup
// ============================================================================

#[tauri::command]
pub fn detect_pen_hardware(app: AppHandle) -> PenHardwareInfo {
    pen_utils::detect_pen_hardware(&app)
}

#[tauri::command]
pub async fn setup_windows_pen_capture(
    app: AppHandle,
    open_settings: bool,
) -> Result<PenSetupResult, String> {
    tokio::task::spawn_blocking(move || pen_utils::setup_windows_pen_capture_action(&app, open_settings))
        .await
        .map_err(|e| format!("Pen setup task failed: {e}"))?
}

#[tauri::command]
pub fn open_windows_pen_settings() -> Result<(), String> {
    pen_utils::open_windows_pen_settings_only()
}

#[tauri::command]
pub fn reveal_capture_helper(app: AppHandle) -> Result<(), String> {
    pen_utils::reveal_capture_helper_in_explorer(&app)
}
