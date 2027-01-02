use crate::printer::{PrinterState, PrinterTelemetry};
use crate::state::AppState;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

pub const TRAY_ID: &str = "spoolsplit-tray";

pub struct TrayStatusMenuItem(pub MenuItem<tauri::Wry>);

pub fn setup_tray(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let show_item = MenuItem::with_id(app, "show", "Apri SpoolSplit", true, None::<&str>)?;
    let hide_item = MenuItem::with_id(app, "hide", "Nascondi in Tray", true, None::<&str>)?;
    let status_item = MenuItem::with_id(
        app,
        "status",
        "Stato: In attesa...",
        false,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, "quit", "Esci", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &hide_item, &status_item, &quit_item])?;
    app.manage(TrayStatusMenuItem(status_item));

    let icon = Image::from_bytes(include_bytes!("../../icons/tray.png"))?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .tooltip("SpoolSplit · In esecuzione in background (clicca per aprire)")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "hide" => hide_main_window(app),
            "quit" => {
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let state = handle.state::<AppState>();
                    let _ = tokio::time::timeout(
                        std::time::Duration::from_secs(4),
                        state.flush_offline_queue_once(),
                    )
                    .await;
                    handle.exit(0);
                });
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
                show_main_window(tray.app_handle());
            }
        })
        .build(app)
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn hide_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

pub fn update_tray_tooltip(app: &AppHandle, telemetry: &PrinterTelemetry, pending_exit: bool) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };

    let text = match telemetry.state {
        PrinterState::Printing => {
            let suffix = if pending_exit { " · Chiusura al termine" } else { "" };
            format!(
                "SpoolSplit · Stampa layer {}/{} ({:.0}%) · {:.1}g{}",
                telemetry.current_layer,
                telemetry.total_layers,
                telemetry.progress_pct,
                telemetry.estimated_grams,
                suffix
            )
        }
        PrinterState::Paused => {
            format!(
                "SpoolSplit · In pausa al layer {}/{} ({:.0}%)",
                telemetry.current_layer, telemetry.total_layers, telemetry.progress_pct
            )
        }
        PrinterState::Completed => "SpoolSplit · Stampa completata".to_string(),
        PrinterState::Cancelled => "SpoolSplit · Stampa annullata".to_string(),
        PrinterState::Idle => "SpoolSplit · Kobra 3 pronta".to_string(),
        PrinterState::Disconnected => "SpoolSplit · Stampante disconnessa".to_string(),
    };

    let _ = tray.set_tooltip(Some(&text));
    if let Some(status_item) = app.try_state::<TrayStatusMenuItem>() {
        let _ = status_item.0.set_text(&text);
    }
}
