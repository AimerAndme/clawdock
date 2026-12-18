//! `pet-agent` — Desktop Agent Dock + Companion (Tauri v2 backend).
//!
//! Wiring: logging → config → SQLite → windows (macOS fullscreen-auxiliary
//! behaviour) → tray → global hotkey → cursor sensor → reminder scheduler →
//! local MCP → delayed update check. Exit path kills every agent process tree
//! (zero zombies).

pub mod agents;
pub mod bitmask;
pub mod commands;
pub mod config;
pub mod doctor;
pub mod guard;
pub mod logging;
pub mod mcp;
pub mod pathenv;
pub mod pets;
pub mod sensors;
pub mod tasks;
pub mod updater;
pub mod window;

use commands::AppState;
use std::sync::{Arc, Mutex};
use tauri::menu::{CheckMenuItem, MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};

pub fn run() {
    // CLI entry: `pet-agent mcp-notify "..." [port]`
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s.as_str()) == Some("mcp-notify") {
        let msg = args.get(2).cloned().unwrap_or_default();
        let port: u16 = args
            .get(3)
            .and_then(|s| s.parse().ok())
            .unwrap_or(7717);
        if msg.is_empty() {
            eprintln!("usage: pet-agent mcp-notify <message> [port]");
            std::process::exit(2);
        }
        match mcp::cli_notify(&msg, port) {
            Ok(()) => return,
            Err(err) => {
                eprintln!("mcp-notify failed: {err}");
                std::process::exit(1);
            }
        }
    }

    logging::init(&config::dirs().logs);
    let cfg = config::load_or_init();
    let db = Arc::new(tasks::db::Db::open(&config::dirs().db).expect("open SQLite db"));
    tracing::info!("pet-agent starting (db at {})", db.path().display());

    let app_state = Arc::new(AppState {
        config: Mutex::new(cfg),
        db: db.clone(),
        registry: agents::AgentRegistry::default(),
        reminder_tx: Default::default(),
        tray_sleep: Mutex::new(None),
    });

    let cfg_snap = app_state.config_snapshot();
    let hotkey_for_setup = cfg_snap.general.hotkey_toggle.clone();
    let eye_tracking_init = cfg_snap.general.eye_tracking;

    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(app_state.clone())
        .manage(sensors::SensorState::new(eye_tracking_init))
        .invoke_handler(tauri::generate_handler![
            commands::get_app_config,
            commands::update_settings,
            commands::set_provider_model,
            commands::open_config_file,
            commands::get_pets,
            commands::get_active_pet,
            commands::set_active_pet,
            commands::install_petpack,
            commands::get_provider_statuses,
            commands::refresh_provider_models,
            commands::feed_files,
            commands::send_prompt,
            commands::abort_session,
            commands::list_sessions,
            commands::list_todos,
            commands::add_todo,
            commands::toggle_todo,
            commands::delete_todo,
            commands::clear_done_todos,
            commands::list_reminders,
            commands::add_reminder,
            commands::dismiss_reminder,
            commands::snooze_reminder,
            commands::set_pet_bitmask,
            commands::set_sleep,
            commands::is_sleeping,
            commands::show_hud,
            commands::hide_hud,
            commands::toggle_hud_cmd,
            commands::start_pet_drag,
            commands::start_hud_drag,
            commands::set_pet_size,
            commands::get_pet_scale,
            commands::show_pet_context_menu,
            commands::run_doctor,
            commands::check_update,
            commands::install_update,
            commands::get_mcp_status,
            commands::copy_text,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();

            // -- windows -------------------------------------------------
            if let Some(pet) = handle.get_webview_window(window::PET) {
                window::apply_macos_behaviour(&pet);
                let _ = pet.set_ignore_cursor_events(true);
                // size tier first so the position clamp below sees the final size
                window::apply_pet_scale(&handle);
                window::restore_pet_position(&handle);
                // visible:false in config; show without stealing focus
                window::show_without_activation(&pet);
            }
            if let Some(hud) = handle.get_webview_window(window::HUD) {
                window::apply_macos_behaviour(&hud);
            }

            // -- tray ----------------------------------------------------
            build_tray(&handle)?;

            // -- global hotkey --------------------------------------------
            register_hotkey(&handle, &hotkey_for_setup);

            // -- sensor bus ----------------------------------------------
            sensors::spawn(handle.clone());

            // -- background model discovery (cold caches only) ------------
            // The HUD reads the disk cache with zero latency; any provider
            // without a cached entry is probed once in the background.
            let probe_state = app_state.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let cfg = probe_state.config_snapshot();
                let path_string = crate::pathenv::child_path_string(&cfg.path_extra);
                for id in ["cc", "codex", "antigravity", "workbuddy"] {
                    let Ok(spec) = crate::commands::provider_spec(&cfg, id) else { continue };
                    if crate::agents::models::cached_models(id).is_some() {
                        continue;
                    }
                    let found = crate::agents::models::detect_provider_models(&spec, &path_string);
                    if !found.is_empty() {
                        crate::agents::models::store_cache(id, &found);
                    }
                }
            });

            // -- reminder scheduler --------------------------------------
            let tx = tasks::reminders::spawn(db.clone(), handle.clone());
            let _ = app
                .state::<Arc<AppState>>()
                .reminder_tx
                .set(tx);

            // -- local MCP ------------------------------------------------
            if let Err(err) = mcp::spawn(handle.clone(), db.clone()) {
                tracing::warn!("MCP server unavailable: {err}");
            }

            // -- deferred update check -----------------------------------
            let handle_u = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(10));
                let _ = updater::check(&handle_u);
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(24 * 3600));
                    let _ = updater::check(&handle_u);
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == window::PET {
                if let WindowEvent::Moved(_) = event {
                    window::remember_pet_position(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building pet-agent")
        .run(|app, event| {
            match event {
                RunEvent::ExitRequested { .. } => {
                    app.state::<Arc<AppState>>().registry.abort_all();
                }
                RunEvent::Exit => {
                    app.state::<Arc<AppState>>().registry.abort_all();
                }
                _ => {}
            }
        });
}

/* ------------------------------------------------------------------ */
/* Tray                                                                */
/* ------------------------------------------------------------------ */

fn build_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::PredefinedMenuItem;

    let mut pet_items: Vec<tauri::menu::MenuItem<tauri::Wry>> = Vec::new();
    let ui = window::UiState::load();
    let cfg = app_state_config(app);
    let active = ui
        .active_pet
        .unwrap_or_else(|| cfg.general.active_pet.clone());
    for info in pets::builtin_info().iter().chain(pets::scan_user_pets().iter()) {
        if let Some(m) = &info.manifest {
            let mark = if m.id == active { "● " } else { "○ " };
            let item = MenuItem::with_id(
                app,
                &format!("switch:{}", m.id),
                &format!("{mark}{}", m.name),
                true,
                None::<&str>,
            )?;
            pet_items.push(item);
        }
    }

    let mut pet_submenu = SubmenuBuilder::new(app, "切换宠物");
    for item in &pet_items {
        pet_submenu = pet_submenu.item(item);
    }
    let pet_menu = pet_submenu.build()?;

    let hud_item = MenuItem::with_id(app, "hud", "唤出 HUD (Alt+Space)", true, None::<&str>)?;
    let show_pet_item = MenuItem::with_id(app, "show_pet", "显示桌宠", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let sleep_item = CheckMenuItem::with_id(app, "sleep", "免打扰 Sleep", true, false, None::<&str>)?;
    let update_item = MenuItem::with_id(app, "update", "检查更新", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let menu = MenuBuilder::new(app)
        .item(&pet_menu)
        .separator()
        .item(&hud_item)
        .item(&show_pet_item)
        .item(&settings_item)
        .item(&sleep_item)
        .separator()
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&update_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))
        .map_err(|e| format!("tray icon: {e}"))?;

    let mut builder = TrayIconBuilder::with_id("main")
        .icon(icon.clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("pet-agent")
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "hud" => commands::toggle_hud(app),
                "show_pet" => {
                    if let Some(pet) = app.get_webview_window(window::PET) {
                        window::show_without_activation(&pet);
                    }
                }
                "hide_pet" => {
                    // session-scoped hide: restart or the tray restores it
                    if let Some(pet) = app.get_webview_window(window::PET) {
                        let _ = pet.hide();
                    }
                }
                "settings" => {
                    use tauri::Emitter;
                    commands::show_hud(app.clone());
                    let _ = app.emit("hud://open-view", "settings");
                }
                "sleep" => {
                    let app_state = app.state::<Arc<AppState>>();
                    let now_on = {
                        let sensor = app.state::<sensors::SensorState>();
                        let cur = sensor.sleep.load(std::sync::atomic::Ordering::Relaxed);
                        !cur
                    };
                    sensor_set_sleep(app, now_on);
                    let lock_result = app_state.tray_sleep.lock();
                    if let Ok(guard) = lock_result {
                        if let Some(item) = guard.as_ref() {
                            let _ = item.set_checked(now_on);
                        }
                    }
                }
                "update" => {
                    let status = updater::check(app);
                    if status.state == updater::UpdateState::Available {
                        updater::install(app);
                    }
                }
                "quit" => {
                    app.state::<Arc<AppState>>().registry.abort_all();
                    app.exit(0);
                }
                other => {
                    if let Some(pet_id) = other.strip_prefix("switch:") {
                        let (manifest, origin) = match pets::find_manifest(pet_id) {
                            Some(v) => v,
                            None => return,
                        };
                        let mut ui = window::UiState::load();
                        ui.active_pet = Some(pet_id.to_string());
                        ui.save();
                        use tauri::Emitter;
                        let _ = app.emit(
                            "pet://set-pet",
                            serde_json::json!({ "manifest": manifest, "origin": origin, "dir": null }),
                        );
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                commands::toggle_hud(tray.app_handle());
            }
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_templated(icon);
    }

    let tray = builder.build(app)?;
    // keep the sleep checkbox handle for command-side syncing
    let app_state = app.state::<Arc<AppState>>();
    *app_state.tray_sleep.lock().unwrap() = Some(sleep_item);
    let _ = tray;
    Ok(())
}

pub(crate) fn sensor_set_sleep(app: &tauri::AppHandle, sleep: bool) {
    if let Some(sensor) = app.try_state::<sensors::SensorState>() {
        sensor.sleep.store(sleep, std::sync::atomic::Ordering::Relaxed);
    }
    use tauri::Emitter;
    let _ = app.emit(
        "pet://state",
        serde_json::json!({ "state": if sleep { "sleep" } else { "idle" } }),
    );
}

fn app_state_config(app: &tauri::AppHandle) -> config::Config {
    app.state::<Arc<AppState>>().config_snapshot()
}

/* ------------------------------------------------------------------ */
/* Global hotkey                                                       */
/* ------------------------------------------------------------------ */

fn register_hotkey(app: &tauri::AppHandle, preferred: &str) {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

    let candidates: Vec<String> = if preferred == "Alt+Space" {
        vec![preferred.to_string(), "CmdOrCtrl+Shift+Space".to_string()]
    } else {
        vec![preferred.to_string()]
    };
    for hotkey in candidates {
        let result = app.global_shortcut().on_shortcut(&*hotkey, |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                commands::toggle_hud(app);
            }
        });
        match result {
            Ok(()) => {
                tracing::info!("global hotkey registered: {hotkey}");
                return;
            }
            Err(err) => {
                tracing::warn!("hotkey {hotkey} unavailable: {err}");
            }
        }
    }
}
