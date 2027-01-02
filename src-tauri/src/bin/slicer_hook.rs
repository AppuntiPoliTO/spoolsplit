#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use anyhow::{anyhow, Context, Result};
use spoolsplit_lib::core::gcode_parser::parse_gcode_file;
use spoolsplit_lib::lifecycle::ipc_server::{incoming_dir_path, token_file_path, IPC_PORT};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::time::Duration;
use uuid::Uuid;

fn main() {
    if let Err(err) = run() {
        eprintln!("[spoolsplit-hook] Errore: {err:#}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let gcode_arg = std::env::args()
        .nth(1)
        .ok_or_else(|| anyhow!("Uso: spoolsplit-hook.exe <percorso_file.gcode>"))?;

    let gcode_path = PathBuf::from(&gcode_arg);
    let map = parse_gcode_file(&gcode_path)
        .with_context(|| format!("Parsing G-code fallito per {}", gcode_path.display()))?;
    let payload = serde_json::to_vec(&map)?;

    // Try delivering directly over localhost IPC if SpoolSplit is running
    if send_over_ipc(&payload).is_ok() {
        return Ok(());
    }

    // Fallback: drop JSON in %LOCALAPPDATA%\SpoolSplit\incoming\ for SpoolSplit startup pickup
    let dir = incoming_dir_path();
    std::fs::create_dir_all(&dir)?;
    let out_file = dir.join(format!("{}.json", Uuid::new_v4()));
    std::fs::write(&out_file, &payload)?;
    Ok(())
}

fn send_over_ipc(payload: &[u8]) -> Result<()> {
    let token = std::fs::read_to_string(token_file_path())?
        .trim()
        .to_string();
    let addr: SocketAddr = format!("127.0.0.1:{IPC_PORT}").parse()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(600))?;
    stream.set_read_timeout(Some(Duration::from_millis(1200)))?;
    stream.set_write_timeout(Some(Duration::from_millis(1200)))?;

    let header = format!(
        "POST /hook/gcode-map HTTP/1.1\r\nHost: 127.0.0.1:{IPC_PORT}\r\nContent-Type: application/json\r\nX-SpoolSplit-Token: {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(payload)?;
    stream.flush()?;

    let mut resp = String::new();
    stream.read_to_string(&mut resp)?;
    if resp.starts_with("HTTP/1.1 200") {
        Ok(())
    } else {
        Err(anyhow!("IPC server rifiutato: {resp}"))
    }
}
