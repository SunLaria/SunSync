mod ai_proxy;
mod capture;
mod cli_proxy;
mod commands;
mod companion_server;
mod constants;
mod db;
mod diagnostics;
mod export;
#[cfg(target_os = "macos")]
mod mac_utils;
mod oauth;
mod pen_utils;
mod secrets;
mod state;
mod updater;
mod viewer;
mod window_utils;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartExt};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::db::Database;
use crate::state::{AppState, CompanionRuntime};

fn resolve_companion_dist_dir(app: &tauri::App) -> PathBuf {
    // 1. Tauri bundled resource dir
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidate = res_dir.join("companion-dist");
        if candidate.exists() {
            return candidate;
        }
    }
    // 2. Portable layout next to executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("companion-dist");
            if candidate.exists() {
                return candidate;
            }
        }
    }
    // 3. Dev layout inside src-tauri/companion-dist
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("companion-dist")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    updater::wait_if_relaunched();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // Second launch detected — check if triggered by SunSyncCapture.exe, SunSyncOpen.exe (Pen), or normal app launch
            if args.iter().any(|a| a == "--capture") {
                let _ = app.emit("hotkey-capture-triggered", ());
            } else if args.iter().any(|a| a == "--capture-full") {
                let _ = app.emit("tray-capture-full", ());
            } else if args.iter().any(|a| a == "--toggle") {
                // SunSyncOpen.exe: toggle showing/hiding the floating Chat HUD without resetting active chat
                let _ = commands::toggle_main_panel(app.clone());
            } else if args.iter().any(|a| a == "--minimized") {
                // Ignore duplicate autostart/minimized launches
            } else {
                // App shortcut launched while already running: bring to screen & start a fresh New Chat
                let _ = commands::show_main_panel(app.clone(), Some(true));
                let _ = app.emit("app-shortcut-launched", ());
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::UpdateState::default())
        .setup(|app| {
            // Remove leftovers of a previous portable self-update (renamed *.old files)
            updater::cleanup_after_update();

            // macOS: menu-bar style app (no Dock icon / app switcher entry) so the floating panels
            // can sit above other apps' full-screen Spaces, like the Windows HUD does.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let default_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let (data_dir, is_portable) = db::resolve_data_dir(default_data_dir);
            diagnostics::init_log_file(&data_dir);
            std::panic::set_hook(Box::new(|info| {
                diagnostics::record("error", "panic", format!("Unhandled panic: {info}"));
            }));
            let database = Arc::new(
                Database::open(&data_dir).expect("Failed to initialize SunSync SQLite database"),
            );

            // Enable auto-start on first run (non-portable installs), unless user disabled it
            if !is_portable {
                let first_run_done = database
                    .get_setting("autostart_initialized")
                    .ok()
                    .flatten()
                    .is_some();
                if !first_run_done {
                    let _ = app.autolaunch().enable();
                    let _ = database.set_setting("autostart_initialized", "true");
                }
            }

            let companion_dist_dir = resolve_companion_dist_dir(app);
            let companion_runtime = Arc::new(CompanionRuntime::new());

            let http_client = reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(
                    constants::HTTP_CONNECT_TIMEOUT_SECS,
                ))
                .pool_idle_timeout(std::time::Duration::from_secs(
                    constants::HTTP_POOL_IDLE_TIMEOUT_SECS,
                ))
                // Never auto-follow redirects on credential-bearing AI proxy requests
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("Failed to build HTTP client");

            let app_state = AppState {
                db: database.clone(),
                data_dir,
                is_portable,
                companion_dist_dir: companion_dist_dir.clone(),
                http_client,
                pending_capture: Mutex::new(None),
                capture_in_progress: AtomicBool::new(false),
                oauth_refresh_lock: tokio::sync::Mutex::new(()),
                active_oauth_servers: Mutex::new(HashMap::new()),
                stream_cancels: Mutex::new(HashMap::new()),
                companion: companion_runtime.clone(),
            };

            diagnostics::record("info", "startup", "SunSync initialized cleanly");
            app.manage(app_state);
            app.manage(export::PdfState::default());
            app.manage(viewer::Viewers::default());

            // macOS: record a quick self-test in the diagnostics log shortly after launch
            #[cfg(target_os = "macos")]
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(6)).await;
                    let _ = commands::run_platform_selftest(handle, false).await;
                });
            }

            // Keep a rolling backup of chats & settings, off the startup path
            let db_backup = database.clone();
            tauri::async_runtime::spawn(async move {
                let mut delay = std::time::Duration::from_secs(8);
                loop {
                    tokio::time::sleep(delay).await;
                    delay = std::time::Duration::from_secs(constants::DB_BACKUP_INTERVAL_SECS);
                    let db = db_backup.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Err(e) = db.backup() {
                            diagnostics::record("warn", "database", e);
                        }
                    })
                    .await;
                }
            });

            // Position the main floating assistant panel: restore user's saved position/size if safely on-screen,
            // otherwise dock cleanly on the primary display
            let saved_dock = database
                .get_setting("panel_dock")
                .ok()
                .flatten()
                .unwrap_or_else(|| "left".to_string());
            let saved_bounds = database
                .get_setting("panel_bounds")
                .ok()
                .flatten()
                .and_then(|raw| serde_json::from_str::<window_utils::SavedWindowBounds>(&raw).ok());

            if let Some(main_win) = app.get_webview_window("main") {
                window_utils::install_fullscreen_overlay_subclass(&main_win, false);
                let restored = saved_bounds
                    .map(|b| window_utils::restore_saved_window_bounds(&main_win, b))
                    .unwrap_or(false);
                if !restored {
                    let _ = window_utils::position_main_panel_dock(&main_win, &saved_dock);
                }
                let _ = main_win.set_always_on_top(true);

                // If launched with --minimized (autostart) or --capture/--capture-full (pen button), keep main panel hidden initially
                let launched_minimized = std::env::args().any(|a| a == "--minimized");
                let launched_for_capture = std::env::args().any(|a| a == "--capture");
                let launched_for_full = std::env::args().any(|a| a == "--capture-full");
                if launched_minimized || launched_for_capture || launched_for_full {
                    let _ = main_win.hide();
                    if launched_for_capture || launched_for_full {
                        let handle = app.handle().clone();
                        let event_name = if launched_for_full {
                            "tray-capture-full"
                        } else {
                            "hotkey-capture-triggered"
                        };
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_millis(900)).await;
                            let _ = handle.emit(event_name, ());
                        });
                    }
                } else {
                    window_utils::force_show_above_fullscreen(&main_win, false);
                }

                // Debounce persisting custom position & size (400ms on background thread — zero UI drag stutter!)
                let win_clone = main_win.clone();
                let db_bounds = database.clone();
                let last_saved: Arc<Mutex<Option<window_utils::SavedWindowBounds>>> =
                    Arc::new(Mutex::new(saved_bounds));
                let bounds_seq = Arc::new(AtomicU64::new(0));
                main_win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = commands::hide_main_panel(win_clone.app_handle().clone());
                    }
                    WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                        window_utils::undo_maximize(&win_clone);
                        if let Some(bounds) = window_utils::read_current_window_bounds(&win_clone) {
                            let mut guard = last_saved.lock().unwrap_or_else(|e| e.into_inner());
                            if *guard != Some(bounds) {
                                *guard = Some(bounds);
                                drop(guard);
                                let seq = bounds_seq.fetch_add(1, Ordering::SeqCst) + 1;
                                let seq_ref = bounds_seq.clone();
                                let db_ref = db_bounds.clone();
                                tauri::async_runtime::spawn(async move {
                                    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                                    if seq_ref.load(Ordering::SeqCst) == seq {
                                        if let Ok(json) = serde_json::to_string(&bounds) {
                                            let _ = tokio::task::spawn_blocking(move || {
                                                let _ = db_ref.set_setting("panel_bounds", &json);
                                            })
                                            .await;
                                        }
                                    }
                                });
                            }
                        }
                    }
                    _ => {}
                });
            }

            // Ensure overlay window starts hidden with explicit transparent clear color
            if let Some(overlay) = app.get_webview_window("overlay") {
                window_utils::install_fullscreen_overlay_subclass(&overlay, true);
                let _ = overlay.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                let _ = overlay.hide();
            }

            for label in ["main", "overlay"] {
                if let Some(win) = app.get_webview_window(label) {
                    export::attach_webview_recovery(&win);
                }
            }

            // Register default global capture hotkey (Ctrl+Shift+` or saved hotkey)
            // Migrate old Ctrl+Shift+Space default automatically so it never conflicts with YouTube/video players
            let raw_saved_hotkey = database.get_setting("hotkey").ok().flatten();
            let saved_hotkey = match raw_saved_hotkey.as_deref() {
                None | Some("CommandOrControl+Shift+Space") => {
                    let _ = database.set_setting("hotkey", "CommandOrControl+Shift+Backquote");
                    "CommandOrControl+Shift+Backquote".to_string()
                }
                Some(s) => s.to_string(),
            };
            if !saved_hotkey.is_empty() {
                let _ = app.global_shortcut().on_shortcut(
                    saved_hotkey.as_str(),
                    move |app_handle, _sc, event| {
                        if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                            let _ = app_handle.emit("hotkey-capture-triggered", ());
                        }
                    },
                );
            }

            // Register global Open/Toggle Chat shortcut (default: Ctrl+Shift+Tab)
            let saved_toggle_hotkey = database
                .get_setting("toggle_hotkey")
                .ok()
                .flatten()
                .unwrap_or_else(|| {
                    // Cmd+Shift+Tab is reserved by macOS (app switcher)
                    if cfg!(target_os = "macos") {
                        "Control+Shift+Tab".to_string()
                    } else {
                        "CommandOrControl+Shift+Tab".to_string()
                    }
                });
            if !saved_toggle_hotkey.trim().is_empty() && saved_toggle_hotkey != saved_hotkey {
                let _ = app.global_shortcut().on_shortcut(
                    saved_toggle_hotkey.as_str(),
                    move |app_handle, _sc, event| {
                        if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                            let _ = commands::toggle_main_panel(app_handle.clone());
                        }
                    },
                );
            }

            // Secure-by-default: Companion LAN server is opt-in (false) on brand-new installations,
            // while preserving explicit user opt-in ("true") on existing setups.
            let companion_enabled = database
                .get_setting("companion_enabled")
                .ok()
                .flatten()
                .map(|v| v == "true")
                .unwrap_or(false);
            let companion_port = database
                .get_setting("companion_port")
                .ok()
                .flatten()
                .and_then(|v| v.parse::<u16>().ok())
                .unwrap_or(constants::COMPANION_DEFAULT_PORT);
            let companion_pin = database
                .get_setting("companion_pin")
                .ok()
                .flatten()
                .filter(|p| !p.trim().is_empty());

            // Always spawn lightweight Wi-Fi / LAN IP monitor (no-op when Companion is off)
            companion_server::spawn_network_watcher(
                app.handle().clone(),
                database.clone(),
                companion_runtime.clone(),
                companion_dist_dir.clone(),
            );

            if companion_enabled {
                let handle = app.handle().clone();
                let db_clone = database.clone();
                let rt_clone = companion_runtime.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = companion_server::start_server(
                        handle,
                        db_clone,
                        rt_clone,
                        companion_dist_dir,
                        companion_port,
                        companion_pin,
                    )
                    .await;
                });
            }

            // Build System Tray menu
            let item_open = MenuItem::with_id(app, "open", "Open SunSync", true, None::<&str>)?;
            let item_region =
                MenuItem::with_id(app, "capture_region", "Capture Region (Ctrl+Shift+`)", true, None::<&str>)?;
            let item_full =
                MenuItem::with_id(app, "capture_full", "Capture All Screens", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let item_reset = MenuItem::with_id(
                app,
                "reset_window",
                "Reset Window Position & Size",
                true,
                None::<&str>,
            )?;
            let item_settings =
                MenuItem::with_id(app, "settings", "Settings & Companion QR", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let item_quit = MenuItem::with_id(app, "quit", "Quit SunSync", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[
                    &item_open,
                    &item_region,
                    &item_full,
                    &sep1,
                    &item_reset,
                    &item_settings,
                    &sep2,
                    &item_quit,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .tooltip("SunSync — AI Study Assistant & Live Companion")
                .on_menu_event(|app_handle, event| match event.id.as_ref() {
                    "open" => {
                        let _ = commands::show_main_panel(app_handle.clone(), Some(true));
                    }
                    "capture_region" => {
                        let _ = app_handle.emit("hotkey-capture-triggered", ());
                    }
                    "capture_full" => {
                        let _ = app_handle.emit("tray-capture-full", ());
                    }
                    "reset_window" => {
                        let _ = commands::reset_main_panel_bounds(app_handle.clone());
                    }
                    "settings" => {
                        let _ = commands::show_main_panel(app_handle.clone(), Some(true));
                        let _ = app_handle.emit("open-settings", ());
                    }
                    "quit" => {
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let _ = commands::toggle_main_panel(tray.app_handle().clone());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_runtime_info,
            commands::show_main_panel,
            commands::hide_main_panel,
            commands::activate_main_panel_for_input,
            commands::return_to_fullscreen_hud,
            commands::get_keyboard_language,
            commands::cycle_keyboard_language,
            commands::run_platform_selftest,
            commands::cli_detect,
            updater::update_check,
            updater::update_install,
            commands::cli_logout,
            commands::cli_chat_stream,
            commands::cli_list_models,
            commands::start_windows_voice_typing,
            commands::minimize_main_panel,
            commands::toggle_main_panel,
            commands::set_exclude_from_capture,
            viewer::open_image_viewer,
            viewer::viewer_ready,
            viewer::close_image_viewer,
            viewer::start_resize_viewer,
            viewer::raise_panel,
            commands::set_panel_dock_position,
            commands::reset_main_panel_bounds,
            commands::start_resize_window,
            commands::begin_window_drag,
            commands::move_window_with_cursor,
            commands::move_window_to,
            commands::log_window_drag,
            commands::start_region_capture,
            commands::capture_full_virtual_screen,
            commands::complete_region_capture,
            commands::copy_region_to_clipboard,
            commands::save_region_to_file,
            commands::cancel_region_capture,
            commands::save_secret,
            commands::delete_secret,
            commands::has_secret,
            commands::google_oauth_sign_in,
            commands::google_oauth_status,
            commands::google_oauth_sign_out,
            commands::openrouter_oauth_sign_in,
            commands::ai_proxy_request,
            commands::ai_proxy_stream,
            commands::ai_proxy_cancel,
            commands::db_get_setting,
            commands::db_set_setting,
            commands::db_list_conversations,
            commands::db_create_conversation,
            commands::db_update_conversation,
            commands::db_delete_conversation,
            commands::db_get_messages,
            commands::db_add_message,
            commands::db_update_message_content,
            commands::db_move_messages_to_new_chat,
            commands::companion_get_status,
            commands::companion_start,
            commands::companion_stop,
            commands::companion_refresh_network,
            commands::companion_list_sessions,
            commands::companion_revoke_session,
            commands::companion_revoke_all_sessions,
            commands::companion_broadcast_stream,
            commands::diagnostics_export,
            commands::db_export_conversations,
            commands::db_import_conversations,
            commands::db_check_integrity,
            commands::get_autostart_enabled,
            commands::set_autostart_enabled,
            commands::register_capture_hotkey,
            commands::register_toggle_hotkey,
            commands::detect_pen_hardware,
            commands::setup_windows_pen_capture,
            commands::open_windows_pen_settings,
            commands::reveal_capture_helper,
            export::save_file_with_dialog,
            export::copy_image_to_clipboard,
            export::export_pdf,
            export::get_print_job,
            export::print_job_ready,
        ])
        .build(tauri::generate_context!())
        .expect("error while running SunSync");

    app.run(|handle, event| {
        // Fold the write-ahead log into the database file on a clean quit
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<AppState>() {
                if let Err(e) = state.db.backup() {
                    diagnostics::record("warn", "database", e);
                }
                state.db.checkpoint();
            }
        }
    });
}
