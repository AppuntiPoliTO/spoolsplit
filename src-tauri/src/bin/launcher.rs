#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use anyhow::{anyhow, Context, Result};
use spoolsplit_lib::lifecycle::slicer_watcher::discover_slicer_path;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    if let Err(err) = run() {
        eprintln!("[spoolsplit-launcher] Errore: {err:#}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let slicer_path = resolve_slicer_path().ok_or_else(|| {
        anyhow!("AnycubicSlicerNext.exe non trovato. Configura il percorso in SpoolSplit.")
    })?;

    let forward_args: Vec<String> = std::env::args().skip(1).collect();
    let slicer_child = Command::new(&slicer_path)
        .args(&forward_args)
        .spawn()
        .with_context(|| format!("Avvio slicer fallito: {}", slicer_path.display()))?;

    let slicer_pid = slicer_child.id();

    let current_exe = std::env::current_exe()?;
    let sibling_dir = current_exe
        .parent()
        .ok_or_else(|| anyhow!("Impossibile determinare directory eseguibile"))?;
    let gui_exe = sibling_dir.join("spoolsplit.exe");

    if gui_exe.is_file() {
        Command::new(&gui_exe)
            .arg("--linked-slicer-pid")
            .arg(slicer_pid.to_string())
            .spawn()
            .with_context(|| format!("Avvio SpoolSplit fallito: {}", gui_exe.display()))?;
    } else {
        return Err(anyhow!(
            "Eseguibile principale non trovato in {}",
            gui_exe.display()
        ));
    }

    Ok(())
}

fn resolve_slicer_path() -> Option<PathBuf> {
    if let Some(local_data) = dirs::data_local_dir() {
        let settings_file = local_data.join("SpoolSplit").join("settings.json");
        if let Ok(raw) = std::fs::read_to_string(settings_file) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(p) = v.get("slicer_path").and_then(|s| s.as_str()) {
                    let pb = PathBuf::from(p);
                    if pb.is_file() {
                        return Some(pb);
                    }
                }
            }
        }
    }
    discover_slicer_path()
}
