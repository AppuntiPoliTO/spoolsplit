use crate::core::gcode_parser::GcodeFilamentMap;
use anyhow::{Context, Result};
use rand::RngCore;
use std::path::PathBuf;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tracing::{info, warn};

pub const IPC_PORT: u16 = 18942;

pub fn data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("SpoolSplit")
}

pub fn token_file_path() -> PathBuf {
    data_dir().join("ipc.token")
}

pub fn incoming_dir_path() -> PathBuf {
    data_dir().join("incoming")
}

pub fn ensure_ipc_token() -> Result<String> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir)?;
    let path = token_file_path();
    if path.exists() {
        let existing = std::fs::read_to_string(&path)?.trim().to_string();
        if existing.len() >= 32 {
            return Ok(existing);
        }
    }
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    std::fs::write(&path, &token)?;
    Ok(token)
}

/// Reads any G-code filament maps dropped into `%LOCALAPPDATA%\SpoolSplit\incoming\` while SpoolSplit was closed.
pub fn drain_incoming_maps() -> Vec<GcodeFilamentMap> {
    let dir = incoming_dir_path();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) == Some("json") {
            let mtime = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            files.push((mtime, p));
        }
    }
    files.sort_by_key(|(t, _)| *t);

    let mut maps = Vec::new();
    for (_, path) in files {
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(map) = serde_json::from_str::<GcodeFilamentMap>(&content) {
                maps.push(map);
            }
        }
        let _ = std::fs::remove_file(path);
    }
    maps
}

pub async fn start_ipc_server<F>(token: String, on_map: F) -> Result<()>
where
    F: Fn(GcodeFilamentMap) + Send + Sync + 'static,
{
    let addr = format!("127.0.0.1:{IPC_PORT}");
    let listener = TcpListener::bind(&addr)
        .await
        .with_context(|| format!("Impossibile avviare server IPC locale su {addr}"))?;
    info!("Server IPC slicer-hook attivo su http://{addr}");

    let callback = std::sync::Arc::new(on_map);
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((mut socket, _)) => {
                    let tok = token.clone();
                    let cb = callback.clone();
                    tokio::spawn(async move {
                        let mut buf = Vec::with_capacity(64 * 1024);
                        let mut tmp = [0u8; 8192];
                        loop {
                            match socket.read(&mut tmp).await {
                                Ok(0) => break,
                                Ok(n) => {
                                    buf.extend_from_slice(&tmp[..n]);
                                    if buf.len() > 16 * 1024 * 1024 {
                                        let _ = socket
                                            .write_all(b"HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\n\r\n")
                                            .await;
                                        return;
                                    }
                                    if let Some(header_end) = find_header_end(&buf) {
                                        let headers_str =
                                            String::from_utf8_lossy(&buf[..header_end]);
                                        let content_len = parse_content_length(&headers_str);
                                        if buf.len() >= header_end + 4 + content_len {
                                            break;
                                        }
                                    }
                                }
                                Err(_) => return,
                            }
                        }

                        let Some(header_end) = find_header_end(&buf) else {
                            return;
                        };
                        let headers_str = String::from_utf8_lossy(&buf[..header_end]);
                        let mut lines = headers_str.lines();
                        let request_line = lines.next().unwrap_or("");
                        if !request_line.starts_with("POST /hook/gcode-map") {
                            let _ = socket
                                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
                                .await;
                            return;
                        }

                        let provided_token = headers_str
                            .lines()
                            .find_map(|l| {
                                let (k, v) = l.split_once(':')?;
                                if k.trim().eq_ignore_ascii_case("x-spoolsplit-token") {
                                    Some(v.trim().to_string())
                                } else {
                                    None
                                }
                            })
                            .unwrap_or_default();

                        if provided_token != tok {
                            let _ = socket
                                .write_all(
                                    b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n",
                                )
                                .await;
                            return;
                        }

                        let content_len = parse_content_length(&headers_str);
                        let body_start = header_end + 4;
                        let body_end = (body_start + content_len).min(buf.len());
                        let body = &buf[body_start..body_end];

                        match serde_json::from_slice::<GcodeFilamentMap>(body) {
                            Ok(map) => {
                                cb(map);
                                let _ = socket
                                    .write_all(
                                        b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}",
                                    )
                                    .await;
                            }
                            Err(err) => {
                                warn!("Payload GcodeFilamentMap non valido da hook: {err}");
                                let _ = socket
                                    .write_all(
                                        b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n",
                                    )
                                    .await;
                            }
                        }
                    });
                }
                Err(err) => {
                    warn!("Errore accept IPC server: {err}");
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
            }
        }
    });

    Ok(())
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_content_length(headers: &str) -> usize {
    headers
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            if k.trim().eq_ignore_ascii_case("content-length") {
                v.trim().parse::<usize>().ok()
            } else {
                None
            }
        })
        .unwrap_or(0)
}
