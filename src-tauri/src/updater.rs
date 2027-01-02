use anyhow::{anyhow, Context, Result};
use reqwest::header::{ACCEPT, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const GITHUB_REPO: &str = "AppuntiPoliTO/spoolsplit";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_notes: String,
    pub download_url: Option<String>,
    pub html_url: String,
}

fn parse_semver(v: &str) -> (u64, u64, u64) {
    let clean = v.trim().trim_start_matches('v').trim_start_matches('V');
    let mut parts = clean.split('.').map(|p| {
        p.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u64>()
            .unwrap_or(0)
    });
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

pub async fn check_github_update() -> Result<UpdateInfo> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()?;

    let resp = client
        .get(&url)
        .header(USER_AGENT, "SpoolSplit-Updater/1.0")
        .header(ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .context("Impossibile contattare GitHub Releases")?;

    if resp.status().as_u16() == 404 {
        return Ok(UpdateInfo {
            current_version: current_version.clone(),
            latest_version: current_version,
            update_available: false,
            release_notes: "Nessuna release pubblicata su GitHub.".to_string(),
            download_url: None,
            html_url: format!("https://github.com/{GITHUB_REPO}/releases"),
        });
    }

    if !resp.status().is_success() {
        return Err(anyhow!("GitHub Releases HTTP {}", resp.status()));
    }

    let val: Value = resp
        .json()
        .await
        .context("Risposta GitHub Releases non valida")?;

    let latest_tag = val
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or(&current_version)
        .trim()
        .to_string();
    let latest_clean = latest_tag
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string();
    let update_available = parse_semver(&latest_clean) > parse_semver(&current_version);
    let release_notes = val
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(500)
        .collect();
    let html_url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let download_url = val
        .get("assets")
        .and_then(|a| a.as_array())
        .and_then(|assets| {
            let pick = |predicate: fn(&str) -> bool| {
                assets.iter().find(|a| {
                    a.get("name")
                        .and_then(|n| n.as_str())
                        .map(|n| predicate(&n.to_ascii_lowercase()))
                        .unwrap_or(false)
                })
            };
            pick(|n| n.ends_with("setup.exe"))
                .or_else(|| pick(|n| n.ends_with(".exe") && !n.contains("hook") && !n.contains("launcher")))
                .and_then(|a| a.get("browser_download_url"))
                .and_then(|u| u.as_str())
                .map(|s| s.to_string())
        });

    Ok(UpdateInfo {
        current_version,
        latest_version: latest_clean,
        update_available,
        release_notes,
        download_url,
        html_url,
    })
}

pub async fn download_and_launch_installer(download_url: &str) -> Result<()> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()?;
    let bytes = client
        .get(download_url)
        .header(USER_AGENT, "SpoolSplit-Updater/1.0")
        .send()
        .await
        .context("Download installer fallito")?
        .error_for_status()
        .context("Errore HTTP durante download installer")?
        .bytes()
        .await
        .context("Lettura installer fallita")?;

    if bytes.is_empty() {
        return Err(anyhow!("File installer vuoto"));
    }

    let target = std::env::temp_dir().join("SpoolSplit-Update-Setup.exe");
    std::fs::write(&target, &bytes).context("Salvataggio installer fallito")?;
    std::process::Command::new(&target)
        .spawn()
        .context("Avvio installer fallito")?;
    Ok(())
}
