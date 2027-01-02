use crate::lifecycle::tray::{hide_main_window, update_tray_tooltip};
use crate::printer::PrinterState;
use crate::state::AppState;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::Duration;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tracing::info;

pub fn discover_slicer_path() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = vec![
        PathBuf::from(r"C:\Program Files\AnycubicSlicerNext\AnycubicSlicerNext.exe"),
        PathBuf::from(r"C:\Program Files (x86)\AnycubicSlicerNext\AnycubicSlicerNext.exe"),
    ];
    if let Some(local_app_data) = dirs::data_local_dir() {
        candidates.push(
            local_app_data
                .join("Programs")
                .join("AnycubicSlicerNext")
                .join("AnycubicSlicerNext.exe"),
        );
    }
    candidates.into_iter().find(|p| p.is_file())
}

pub fn spawn_slicer_watcher(app: AppHandle) {
    tokio::spawn(async move {
        let mut sys = System::new();
        let mut seen_slicer_running = false;

        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;

            let state = app.state::<AppState>();
            let linked_pid = *state.linked_slicer_pid.read().await;
            let sync_enabled = {
                let settings = state.settings.read().await;
                linked_pid.is_some() || settings.sync_lifecycle_with_slicer
            };

            if !sync_enabled {
                seen_slicer_running = false;
                continue;
            }

            sys.refresh_processes_specifics(
                ProcessesToUpdate::All,
                true,
                ProcessRefreshKind::nothing(),
            );

            let any_slicer_running = sys.processes().values().any(|proc_info| {
                proc_info
                    .name()
                    .to_string_lossy()
                    .eq_ignore_ascii_case("AnycubicSlicerNext.exe")
            });
            let is_running = match linked_pid {
                Some(pid) => sys.process(Pid::from_u32(pid)).is_some() || any_slicer_running,
                None => any_slicer_running,
            };

            if is_running {
                if !seen_slicer_running {
                    info!("AnycubicSlicerNext.exe rilevato attivo");
                }
                seen_slicer_running = true;
                continue;
            }

            // Transition: slicer was running (or we were explicitly launched linked to a PID) and has exited
            if seen_slicer_running || linked_pid.is_some() {
                let telemetry = state.telemetry_rx.borrow().clone();
                if telemetry.state.is_active_job() {
                    if !state.pending_exit_after_print.swap(true, Ordering::SeqCst) {
                        info!("Slicer chiuso con stampa attiva: passaggio a System Tray");
                        hide_main_window(&app);
                        update_tray_tooltip(&app, &telemetry, true);
                        let _ = app.emit("lifecycle:pending-exit", true);
                        let _ = app
                            .notification()
                            .builder()
                            .title("SpoolSplit in background")
                            .body("Anycubic Slicer chiuso, ma la Kobra 3 sta stampando. Registro i grammi al termine e poi chiudo.")
                            .show();
                    }
                } else {
                    info!("Slicer chiuso e stampante Idle: sync finale e chiusura SpoolSplit");
                    let _ = tokio::time::timeout(
                        Duration::from_secs(5),
                        state.flush_offline_queue_once(),
                    )
                    .await;
                    app.exit(0);
                    return;
                }
            }
        }
    });
}

pub fn notify_smart_exit_ready(app: &AppHandle, state_label: PrinterState) {
    let msg = match state_label {
        PrinterState::Cancelled => {
            "Stampa annullata registrata con grammi esatti. SpoolSplit si chiude."
        }
        _ => "Stampa completata e sincronizzata. SpoolSplit si chiude.",
    };
    let _ = app
        .notification()
        .builder()
        .title("SpoolSplit")
        .body(msg)
        .show();
}
