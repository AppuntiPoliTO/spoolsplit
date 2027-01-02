pub mod commands;
pub mod core;
pub mod lifecycle;
pub mod printer;
pub mod state;
pub mod supabase_sync;

use lifecycle::ipc_server::{drain_incoming_maps, ensure_ipc_token, start_ipc_server};
use lifecycle::slicer_watcher::spawn_slicer_watcher;
use lifecycle::tray::{setup_tray, show_main_window};
use state::AppState;
use tauri::{Emitter, Manager};
use tracing::warn;

fn parse_cli_flags() -> (Option<u32>, bool, bool) {
    let mut linked_pid = None;
    let mut show_on_start = false;
    let mut autostart = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--linked-slicer-pid" {
            if let Some(val) = args.next() {
                if let Ok(pid) = val.parse::<u32>() {
                    linked_pid = Some(pid);
                }
            }
        } else if arg == "--show" {
            show_on_start = true;
        } else if arg == "--autostart" {
            autostart = true;
        }
    }
    (linked_pid, show_on_start, autostart)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "spoolsplit=info,warn".into()),
        )
        .init();

    let (linked_pid, show_on_start, autostart) = parse_cli_flags();
    let app_state = AppState::init(linked_pid).expect("Inizializzazione AppState fallita");

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .manage(app_state)
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(move |app| {
            let _tray = setup_tray(app.handle())?;
            if (linked_pid.is_none() && !autostart) || show_on_start {
                show_main_window(app.handle());
            }

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = handle.state::<AppState>();
                state.restore_saved_session().await;
                let snap = state.snapshot().await;
                let _ = handle.emit("state:updated", &snap);
                state.spawn_background_loops(handle.clone());
                state.restart_printer_monitor(handle.clone()).await;

                // Drain any G-code maps queued by spoolsplit-hook while SpoolSplit was closed
                for map in drain_incoming_maps() {
                    state.ingest_gcode_map(&handle, map).await;
                }

                // Start localhost IPC server for live spoolsplit-hook delivery
                match ensure_ipc_token() {
                    Ok(token) => {
                        let cb_handle = handle.clone();
                        if let Err(err) = start_ipc_server(token, move |map| {
                            let h = cb_handle.clone();
                            tauri::async_runtime::spawn(async move {
                                let st = h.state::<AppState>();
                                st.ingest_gcode_map(&h, map).await;
                                let snap = st.snapshot().await;
                                let _ = h.emit("state:updated", &snap);
                            });
                        })
                        .await
                        {
                            warn!("Avvio server IPC fallito: {err}");
                        }
                    }
                    Err(err) => warn!("Creazione token IPC fallita: {err}"),
                }

                spawn_slicer_watcher(handle);
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap_state,
            commands::auth_sign_in,
            commands::auth_sign_up,
            commands::auth_sign_out,
            commands::create_group,
            commands::join_group,
            commands::unlock_group,
            commands::lock_group,
            commands::switch_group,
            commands::sync_now,
            commands::create_spool,
            commands::update_spool,
            commands::update_spool_details,
            commands::calibrate_spool,
            commands::settle_friend_balance,
            commands::adjust_spool_manual,
            commands::set_print_assignment,
            commands::save_anycubic_cloud_config,
            commands::fetch_cloud_printers,
            commands::test_anycubic_cloud_connection,
            commands::sync_ace_pro_now,
            commands::mount_spool_to_ace,
            commands::archive_spool,
            commands::load_gcode_file,
            commands::load_gcode_content,
            commands::clear_gcode_map,
            commands::save_settings,
            commands::set_autostart_enabled,
            commands::detect_slicer_path,
            commands::launch_slicer_now,
            commands::test_kobra_handshake,
            commands::set_mqtt_trace,
            commands::get_mqtt_trace,
            commands::mock_start_sample_print,
            commands::mock_step_layers,
            commands::mock_pause,
            commands::mock_resume,
            commands::mock_complete,
            commands::mock_cancel_now,
            commands::mock_reset_idle,
        ])
        .run(tauri::generate_context!())
        .expect("Errore avvio applicazione Tauri SpoolSplit");
}
