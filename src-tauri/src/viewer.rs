//! Pinned image windows: any number (up to `MAX_VIEWERS`) floating beside the chat, each
//! remembering its own place for as long as it stays open.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use crate::window_utils::{self, SavedWindowBounds};
use crate::{diagnostics, export};

const MAX_VIEWERS: usize = 6;
const LABEL_PREFIX: &str = "viewer-";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewerImage {
    src: String,
    title: Option<String>,
    theme: String,
    /// Markdown of a document preview; `None` for a plain picture.
    document: Option<String>,
}

struct Pinned {
    label: String,
    image: ViewerImage,
    dock: String,
    /// Where the user left it, captured whenever it is hidden together with the chat.
    bounds: Option<SavedWindowBounds>,
    /// The page has loaded and the window was placed on screen at least once.
    ready: bool,
    /// The user last touched this window rather than the chat, so it stays over the chat.
    above_chat: bool,
}

#[derive(Default)]
pub struct Viewers {
    /// Ordered from least to most recently touched.
    pinned: Mutex<Vec<Pinned>>,
    next_id: AtomicU32,
    exclude_from_capture: AtomicBool,
}

fn labels(app: &AppHandle) -> Vec<String> {
    app.state::<Viewers>()
        .pinned
        .lock()
        .map(|list| list.iter().map(|p| p.label.clone()).collect())
        .unwrap_or_default()
}

fn windows(app: &AppHandle) -> Vec<WebviewWindow> {
    labels(app)
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .collect()
}

fn bring_forward(app: &AppHandle, label: &str) {
    if let Ok(mut list) = app.state::<Viewers>().pinned.lock() {
        if let Some(i) = list.iter().position(|p| p.label == label) {
            let mut entry = list.remove(i);
            entry.above_chat = true;
            list.push(entry);
        }
    }
    if let (Some(viewer), Some(main)) = (
        app.get_webview_window(label),
        app.get_webview_window("main"),
    ) {
        window_utils::set_pinned_layer(&viewer, &main, true);
    }
}

pub fn any_visible(app: &AppHandle) -> bool {
    windows(app).iter().any(|w| w.is_visible().unwrap_or(false))
}

/// Hides every pinned window, remembering where each one is. UI thread only.
pub fn hide_all(app: &AppHandle) {
    for window in windows(app) {
        if let Some(bounds) = window_utils::read_current_window_bounds(&window) {
            if let Ok(mut list) = app.state::<Viewers>().pinned.lock() {
                if let Some(p) = list.iter_mut().find(|p| p.label == window.label()) {
                    p.bounds = Some(bounds);
                }
            }
        }
        window_utils::hide_viewer_window(&window);
    }
}

/// Brings every pinned window back where it was, in the order it was last touched. UI thread only.
pub fn show_all(app: &AppHandle) {
    let entries: Vec<(String, Option<SavedWindowBounds>)> = app
        .state::<Viewers>()
        .pinned
        .lock()
        .map(|list| {
            list.iter()
                .filter(|p| p.ready)
                .map(|p| (p.label.clone(), p.bounds))
                .collect()
        })
        .unwrap_or_default();
    for (label, bounds) in entries {
        if let Some(window) = app.get_webview_window(&label) {
            if let Some(bounds) = bounds {
                let _ = window_utils::restore_saved_window_bounds(&window, bounds);
            }
            window_utils::show_viewer_window(&window);
        }
    }
}

/// Puts the windows that belong over the chat back over it. UI thread only.
fn restack(app: &AppHandle) {
    let above: Vec<String> = app
        .state::<Viewers>()
        .pinned
        .lock()
        .map(|list| {
            list.iter()
                .filter(|p| p.ready && p.above_chat)
                .map(|p| p.label.clone())
                .collect()
        })
        .unwrap_or_default();
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    for label in above {
        if let Some(viewer) = app.get_webview_window(&label) {
            window_utils::set_pinned_layer(&viewer, &main, true);
        }
    }
}

/// Over fullscreen video Windows reorders topmost windows shortly after the chat is re-raised,
/// ignoring ownership; so restore the order now and again once that has happened.
pub fn keep_order(app: &AppHandle) {
    restack(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for delay_ms in [120, 350] {
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            let inner = app.clone();
            let _ = app.run_on_main_thread(move || restack(&inner));
        }
    });
}

pub fn set_exclude_from_capture(app: &AppHandle, exclude: bool) {
    app.state::<Viewers>()
        .exclude_from_capture
        .store(exclude, Ordering::Release);
    for window in windows(app) {
        let _ = window_utils::set_exclude_from_capture(&window, exclude);
    }
}

fn remove(app: &AppHandle, label: &str) {
    // Never let a close request reach the chat or the capture overlay
    if !label.starts_with(LABEL_PREFIX) {
        return;
    }
    if let Ok(mut list) = app.state::<Viewers>().pinned.lock() {
        list.retain(|p| p.label != label);
    }
    if let Some(window) = app.get_webview_window(label) {
        window_utils::hide_viewer_window(&window);
        let _ = window.destroy();
    }
    diagnostics::record("info", "viewer", "closed");
}

/// Pins an image in its own window. The same image again just brings its window forward.
/// Async: creating a window from a synchronous command deadlocks WebView2 on Windows.
#[tauri::command]
pub async fn open_image_viewer(
    app: AppHandle,
    src: String,
    title: Option<String>,
    theme: Option<String>,
    dock: Option<String>,
    document: Option<String>,
) -> Result<(), String> {
    let viewers = app.state::<Viewers>();
    let (label, existing, oldest) = {
        let mut list = viewers.pinned.lock().map_err(|e| e.to_string())?;
        if let Some(p) = list
            .iter()
            .find(|p| p.image.src == src && p.image.document == document)
        {
            (p.label.clone(), true, None)
        } else {
            let oldest = (list.len() >= MAX_VIEWERS).then(|| list[0].label.clone());
            let label = format!(
                "{LABEL_PREFIX}{}",
                viewers.next_id.fetch_add(1, Ordering::Relaxed) + 1
            );
            list.push(Pinned {
                label: label.clone(),
                image: ViewerImage {
                    src,
                    title,
                    theme: theme.unwrap_or_else(|| "dark".to_string()),
                    document,
                },
                dock: dock.unwrap_or_else(|| "left".to_string()),
                bounds: None,
                ready: false,
                above_chat: true,
            });
            (label, false, oldest)
        }
    };

    if existing {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || bring_forward(&app_clone, &label));
        return Ok(());
    }
    if let Some(oldest) = oldest {
        remove(&app, &oldest);
    }

    let number = label.trim_start_matches(LABEL_PREFIX).to_string();
    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("viewer.html".into()))
        .title(format!("SunSync Image Viewer {number}"))
        .inner_size(440.0, 360.0)
        .min_inner_size(240.0, 200.0)
        .maximizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|e| {
            remove(&app, &label);
            format!("Failed opening the image window: {e}")
        })?;

    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    export::attach_webview_recovery(&window);
    let _ = window_utils::set_exclude_from_capture(
        &window,
        viewers.exclude_from_capture.load(Ordering::Acquire),
    );
    let app_events = app.clone();
    let label_events = label.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            remove(&app_events, &label_events);
        }
    });
    diagnostics::record("info", "viewer", "opened");
    Ok(())
}

/// Called by a freshly loaded image window: places it, shows it and hands over its image.
#[tauri::command]
pub async fn viewer_ready(app: AppHandle, window: WebviewWindow) -> Result<ViewerImage, String> {
    let label = window.label().to_string();
    let (image, dock, bounds, open_before) = {
        let viewers = app.state::<Viewers>();
        let mut list = viewers.pinned.lock().map_err(|e| e.to_string())?;
        let open_before = list.iter().filter(|p| p.ready).count();
        let entry = list
            .iter_mut()
            .find(|p| p.label == label)
            .ok_or_else(|| "This image window is no longer open".to_string())?;
        entry.ready = true;
        (entry.image.clone(), entry.dock.clone(), entry.bounds, open_before)
    };

    let is_document = image.document.is_some();
    let app_clone = app.clone();
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let _ = app.run_on_main_thread(move || {
        let restored = bounds
            .map(|b| window_utils::restore_saved_window_bounds(&window, b))
            .unwrap_or(false);
        if !restored {
            if let Some(main) = app_clone.get_webview_window("main") {
                // A page of text needs more room than a screenshot
                let size = if is_document { (520.0, 660.0) } else { (440.0, 380.0) };
                window_utils::position_viewer_beside_main(&window, &main, &dock, open_before, size);
            }
        }
        window_utils::show_viewer_window(&window);
        bring_forward(&app_clone, &label);
        let _ = tx.send(());
    });
    let _ = rx.await;
    Ok(image)
}

/// Closing a pinned window forgets its position.
#[tauri::command]
pub fn close_image_viewer(app: AppHandle, window: WebviewWindow) {
    let label = window.label().to_string();
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || remove(&app_clone, &label));
}

#[tauri::command]
pub fn start_resize_viewer(window: WebviewWindow, direction: String) -> Result<(), String> {
    window_utils::start_native_resize(&window, &direction)
}

/// The user touched the chat or a pinned window: bring that one to the front.
#[tauri::command]
pub fn raise_panel(app: AppHandle, window: WebviewWindow) {
    let label = window.label().to_string();
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if label.starts_with(LABEL_PREFIX) {
            bring_forward(&app_clone, &label);
        } else if let Some(main) = app_clone.get_webview_window("main") {
            if let Ok(mut list) = app_clone.state::<Viewers>().pinned.lock() {
                list.iter_mut().for_each(|p| p.above_chat = false);
            }
            for viewer in windows(&app_clone) {
                window_utils::set_pinned_layer(&viewer, &main, false);
            }
        }
    });
}
