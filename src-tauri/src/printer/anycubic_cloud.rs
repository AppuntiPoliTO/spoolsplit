use super::{BoxFuture, PrinterClient, PrinterState, PrinterTelemetry};
use crate::core::crypto::AnycubicTokenSecret;
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use md5::{Digest, Md5};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, CONTENT_TYPE, ORIGIN, USER_AGENT};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, Mutex, RwLock};
use tracing::warn;

pub const ANYCUBIC_CLOUD_BASE_URL: &str = "https://cloud-universe.anycubic.com/p/p/workbench/api";
pub const DEFAULT_HISTORY_SINCE_TS: i64 = 1_796_922_045; // 2026-12-10T17:00:45Z (prima stampa PETG giallo)
const AC_APP_ID: &str = "f9b3528877c94d5c9c5af32245db46ef";
const AC_APP_SECRET: &str = "0cf75926606049a3937f56b0373b99fb";
const AC_VERSION_WEB: &str = "1.0.0";
const AC_ORIGIN: &str = "https://uc.makeronline.com";
const AC_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

const IDLE_POLL_SECS: u64 = 35;
const ACTIVE_POLL_SECS: u64 = 7;

pub type TokenRefreshCallback =
    Arc<dyn Fn(AnycubicTokenSecret) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AceSlotReading {
    /// 1-based ACE Pro slot index (`1..=4`).
    pub slot_index: u8,
    pub loaded: bool,
    pub material: String,
    pub color_hex: String,
    #[serde(default)]
    pub sku: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AnycubicPrinterSummary {
    pub id: String,
    pub name: String,
    pub model: String,
    pub online: bool,
    pub ace_slots: Vec<AceSlotReading>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CloudMaterialUsage {
    /// 1-based ACE Pro slot index (`1..=4`).
    pub slot: u8,
    pub material_type: String,
    pub color_hex: String,
    pub estimated_grams: f64,
    pub counted_grams: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudProjectRecord {
    pub project_id: String,
    pub filename: String,
    pub state: PrinterState,
    pub current_layer: u32,
    pub total_layers: u32,
    pub progress_pct: f64,
    pub estimated_grams: f64,
    pub used_grams: f64,
    pub created_at_ts: i64,
    pub materials: Vec<CloudMaterialUsage>,
    #[serde(default)]
    pub active_slot: Option<u8>,
    #[serde(default)]
    pub preview_url: Option<String>,
}

/// Downloads an Anycubic Cloud plate render image URL (e.g. presigned S3 PNG) and compresses
/// it into a permanent 128x128 JPEG data URL so it can be stored E2EE inside `PrintLogPayload`.
pub async fn fetch_thumbnail_data_url(url: &str) -> Option<String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return None;
    }
    let client = Client::builder()
        .timeout(Duration::from_millis(2500))
        .connect_timeout(Duration::from_millis(1500))
        .build()
        .ok()?;
    let resp = client.get(trimmed).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    crate::core::gcode_parser::encode_thumbnail_bytes(&bytes)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudDiagnosticReport {
    pub ok: bool,
    pub token_expired: bool,
    pub summary: String,
    pub printers: Vec<AnycubicPrinterSummary>,
    pub redacted_dump_json: String,
}

#[derive(Debug)]
struct ApiAuthError {
    pub expired: bool,
    pub message: String,
}

impl std::fmt::Display for ApiAuthError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for ApiAuthError {}

/// Computes Anycubic Cloud's MD5 `Xx-Signature` header.
pub fn compute_xx_signature(timestamp_ms: &str, nonce: &str) -> String {
    let raw = format!(
        "{AC_APP_ID}{timestamp_ms}{AC_VERSION_WEB}{AC_APP_SECRET}{nonce}{AC_APP_ID}"
    );
    let mut hasher = Md5::new();
    hasher.update(raw.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Normalizes user-pasted Anycubic tokens (`XX-Token` or `mo_access_token`), stripping
/// surrounding quotes, prefixes like `Bearer ` / `XX-Token:`, and whitespace/newlines.
pub fn sanitize_anycubic_token(raw: &str) -> String {
    let mut s = raw.trim();
    loop {
        let stripped = s
            .strip_prefix('"')
            .and_then(|v| v.strip_suffix('"'))
            .or_else(|| s.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')));
        match stripped {
            Some(inner) => s = inner.trim(),
            None => break,
        }
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("bearer ") {
        s = s[7..].trim();
    } else if lower.starts_with("xx-token:") {
        s = s[9..].trim();
    }
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

#[derive(Clone)]
pub struct AnycubicCloudClient {
    http: Client,
    base_url: String,
    token_secret: Arc<RwLock<Option<AnycubicTokenSecret>>>,
    selected_printer_id: Arc<RwLock<Option<String>>>,
    refresh_lock: Arc<Mutex<()>>,
    on_token_refreshed: Option<TokenRefreshCallback>,
}

impl AnycubicCloudClient {
    pub fn new(
        initial_secret: Option<AnycubicTokenSecret>,
        selected_printer_id: Option<String>,
        on_token_refreshed: Option<TokenRefreshCallback>,
    ) -> Result<Self> {
        let http = Client::builder()
            .http1_only()
            .tcp_keepalive(Duration::from_secs(20))
            .pool_idle_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(7))
            .connect_timeout(Duration::from_secs(4))
            .build()
            .context("Inizializzazione client HTTP Anycubic Cloud fallita")?;

        Ok(Self {
            http,
            base_url: ANYCUBIC_CLOUD_BASE_URL.to_string(),
            token_secret: Arc::new(RwLock::new(initial_secret)),
            selected_printer_id: Arc::new(RwLock::new(selected_printer_id)),
            refresh_lock: Arc::new(Mutex::new(())),
            on_token_refreshed,
        })
    }

    pub async fn set_token_and_printer(
        &self,
        secret: Option<AnycubicTokenSecret>,
        printer_id: Option<String>,
    ) {
        *self.token_secret.write().await = secret;
        *self.selected_printer_id.write().await = printer_id;
    }

    fn build_signed_headers(xx_token: Option<&str>) -> Result<HeaderMap> {
        let timestamp_ms = Utc::now().timestamp_millis().to_string();
        let nonce = uuid::Uuid::new_v4().to_string();
        let signature = compute_xx_signature(&timestamp_ms, &nonce);

        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(ORIGIN, HeaderValue::from_static(AC_ORIGIN));
        headers.insert(USER_AGENT, HeaderValue::from_static(AC_USER_AGENT));
        headers.insert("xx-device-type", HeaderValue::from_static("web"));
        headers.insert("xx-is-cn", HeaderValue::from_static("2"));
        headers.insert("xx-version", HeaderValue::from_static(AC_VERSION_WEB));
        headers.insert("xx-language", HeaderValue::from_static("US"));
        headers.insert(
            "xx-nonce",
            HeaderValue::from_str(&nonce).context("Header xx-nonce non valido")?,
        );
        headers.insert(
            "xx-timestamp",
            HeaderValue::from_str(&timestamp_ms).context("Header xx-timestamp non valido")?,
        );
        headers.insert(
            "xx-signature",
            HeaderValue::from_str(&signature).context("Header xx-signature non valido")?,
        );

        if let Some(tok) = xx_token {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                headers.insert(
                    "xx-token",
                    HeaderValue::from_str(trimmed).context("Header xx-token non valido")?,
                );
            }
        }
        Ok(headers)
    }

    async fn active_xx_token(&self) -> Result<String> {
        let guard = self.token_secret.read().await;
        let secret = guard
            .as_ref()
            .ok_or_else(|| anyhow!("Nessun token Anycubic Cloud configurato"))?;
        let candidate = secret
            .xx_token
            .as_deref()
            .map(sanitize_anycubic_token)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sanitize_anycubic_token(secret.raw_input_token.as_str()));
        if candidate.is_empty() {
            return Err(anyhow!("Token Anycubic Cloud vuoto"));
        }
        Ok(candidate)
    }

    async fn exchange_access_token(&self, failed_token: &str) -> Result<String> {
        let _refresh_guard = self.refresh_lock.lock().await;

        // Singleflight: if another concurrent request already refreshed the token, reuse it immediately
        if let Ok(current) = self.active_xx_token().await {
            if !current.is_empty() && current != failed_token {
                return Ok(current);
            }
        }

        let raw = {
            let guard = self.token_secret.read().await;
            let secret = guard
                .as_ref()
                .ok_or_else(|| anyhow!("Nessun token Anycubic configurato"))?;
            sanitize_anycubic_token(&secret.raw_input_token)
        };

        let url = format!("{}/v3/public/loginWithAccessToken", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(Self::build_signed_headers(None)?)
            .json(&serde_json::json!({
                "access_token": raw,
                "device_type": "web"
            }))
            .send()
            .await
            .context("Richiesta loginWithAccessToken fallita")?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if status.as_u16() == 401 {
            return Err(anyhow!(
                "Token Anycubic scaduto o non valido (HTTP 401)"
            ));
        }

        let json: Value = serde_json::from_str(&text)
            .with_context(|| format!("Risposta loginWithAccessToken non JSON ({status})"))?;
        let fresh_xx = parse_login_with_access_token(&json)?;

        let updated = {
            let mut guard = self.token_secret.write().await;
            if let Some(s) = guard.as_mut() {
                s.raw_input_token = raw;
                s.xx_token = Some(fresh_xx.clone());
                Some(s.clone())
            } else {
                None
            }
        };

        if let (Some(cb), Some(sec)) = (&self.on_token_refreshed, updated) {
            cb(sec).await;
        }

        Ok(fresh_xx)
    }

    async fn get_json_with_auto_refresh(&self, path: &str) -> Result<Value> {
        let url = format!("{}{}", self.base_url, path);
        let token = self.active_xx_token().await?;

        match self.execute_get(&url, &token).await {
            Ok(v) => Ok(v),
            Err(err) => {
                if let Some(auth_err) = err.downcast_ref::<ApiAuthError>() {
                    if auth_err.expired {
                        let fresh = self.exchange_access_token(&token).await.map_err(|refresh_err| {
                            anyhow::Error::new(ApiAuthError {
                                expired: true,
                                message: format!(
                                    "Token Anycubic scaduto ({refresh_err}). Aggiornalo nelle Impostazioni."
                                ),
                            })
                        })?;
                        return self.execute_get(&url, &fresh).await;
                    }
                }
                Err(err)
            }
        }
    }

    async fn execute_get(&self, url: &str, xx_token: &str) -> Result<Value> {
        let resp = self
            .http
            .get(url)
            .headers(Self::build_signed_headers(Some(xx_token))?)
            .send()
            .await
            .with_context(|| format!("Errore rete verso Anycubic Cloud ({url})"))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();

        if status.as_u16() == 401 {
            return Err(anyhow::Error::new(ApiAuthError {
                expired: true,
                message: "Token Anycubic scaduto (HTTP 401)".to_string(),
            }));
        }

        let val: Value = serde_json::from_str(&text)
            .with_context(|| format!("Risposta non JSON da Anycubic Cloud ({status})"))?;

        if is_anycubic_token_expired(&val) {
            return Err(anyhow::Error::new(ApiAuthError {
                expired: true,
                message: "Token Anycubic scaduto (codice 10001)".to_string(),
            }));
        }

        if let Some(err_msg) = extract_api_error_message(&val) {
            return Err(anyhow!("Errore Anycubic Cloud: {err_msg}"));
        }

        if !status.is_success() {
            return Err(anyhow!("Anycubic Cloud HTTP {status}"));
        }

        Ok(val)
    }

    pub async fn fetch_printers(&self) -> Result<(Vec<AnycubicPrinterSummary>, Value)> {
        let raw = self.get_json_with_auto_refresh("/work/printer/getPrinters").await?;
        let mut printers = parse_printers_list(&raw);

        // Enrich with /v2/printer/all when available to ensure ACE Pro slots are complete
        let all_res = tokio::time::timeout(
            Duration::from_secs(3),
            self.get_json_with_auto_refresh("/v2/printer/all"),
        )
        .await;
        if let Ok(Ok(all_raw)) = all_res {
            let extra = parse_printers_list(&all_raw);
            for p in &mut printers {
                if let Some(found) = extra.iter().find(|e| e.id == p.id) {
                    if !found.ace_slots.is_empty() {
                        p.ace_slots = found.ace_slots.clone();
                    }
                    p.online = found.online;
                }
            }
            if printers.is_empty() {
                printers = extra;
            }
        }

        Ok((printers, raw))
    }

    pub async fn poll_once(&self) -> Result<(PrinterTelemetry, Vec<AnycubicPrinterSummary>, Value)> {
        let mut telemetry = PrinterTelemetry {
            is_mock: false,
            token_expired: false,
            updated_at: Utc::now(),
            ..Default::default()
        };

        let (mut printers, printers_raw) = self.fetch_printers().await?;

        let selected_id = self.selected_printer_id.read().await.clone();
        let target_idx = selected_id
            .as_deref()
            .and_then(|id| printers.iter().position(|p| p.id == id))
            .or_else(|| {
                printers
                    .iter()
                    .position(|p| p.model.to_ascii_lowercase().contains("kobra 3"))
            })
            .or(if printers.is_empty() { None } else { Some(0) });

        let Some(idx) = target_idx else {
            telemetry.state = PrinterState::Disconnected;
            telemetry.printer_online = false;
            telemetry.last_error = Some("Nessuna stampante trovata su Anycubic Cloud".to_string());
            return Ok((telemetry, printers, printers_raw));
        };

        let printer_id = printers[idx].id.clone();
        telemetry.printer_name = printers[idx].name.clone();
        telemetry.printer_online = printers[idx].online;
        telemetry.state = if printers[idx].online {
            PrinterState::Idle
        } else {
            PrinterState::Disconnected
        };
        telemetry.ace_slots = printers[idx].ace_slots.clone();

        let mut combined_dump = serde_json::json!({
            "getPrinters": printers_raw,
        });

        let info_path = format!("/v2/printer/info?id={}", printer_id);
        let v2_path = format!("/v2/Printer/status?id={}", printer_id);
        let (statuses_res, info_res, v2_res) = tokio::join!(
            tokio::time::timeout(
                Duration::from_millis(3500),
                self.get_json_with_auto_refresh("/work/printer/printersStatus"),
            ),
            tokio::time::timeout(
                Duration::from_millis(3500),
                self.get_json_with_auto_refresh(&info_path),
            ),
            tokio::time::timeout(
                Duration::from_millis(3500),
                self.get_json_with_auto_refresh(&v2_path),
            ),
        );

        if let Ok(Ok(statuses_raw)) = statuses_res {
            apply_cloud_status_payload(&mut telemetry, &statuses_raw, Some(&printer_id));
            combined_dump["printersStatus"] = statuses_raw;
        }

        if let Ok(Ok(info_raw)) = info_res {
            apply_cloud_status_payload(&mut telemetry, &info_raw, Some(&printer_id));
            let info_slots = parse_ace_slots_from_record(info_raw.get("data").unwrap_or(&info_raw));
            if !info_slots.is_empty() {
                telemetry.ace_slots = info_slots.clone();
                printers[idx].ace_slots = info_slots;
            }
            combined_dump["printerInfo"] = info_raw;
        }

        if let Ok(Ok(v2_status)) = v2_res {
            apply_cloud_status_payload(&mut telemetry, &v2_status, Some(&printer_id));
            combined_dump["printerStatusV2"] = v2_status;
        }

        Ok((telemetry, printers, combined_dump))
    }

    pub async fn fetch_recent_projects(&self) -> Result<Vec<CloudProjectRecord>> {
        self.fetch_projects_since(DEFAULT_HISTORY_SINCE_TS, 3).await
    }

    pub async fn fetch_projects_since(
        &self,
        since_ts: i64,
        max_pages: u32,
    ) -> Result<Vec<CloudProjectRecord>> {
        let mut collected: Vec<CloudProjectRecord> = Vec::new();
        for page in 1..=max_pages.max(1) {
            let path = format!("/work/project/getProjects?page={page}&limit=20");
            let raw = self.get_json_with_auto_refresh(&path).await?;
            let page_items = parse_projects_list(&raw);
            if page_items.is_empty() {
                break;
            }
            let mut reached_older = false;
            for proj in page_items {
                if since_ts > 0 && proj.created_at_ts > 0 && proj.created_at_ts < since_ts {
                    reached_older = true;
                    continue;
                }
                collected.push(proj);
            }
            if reached_older {
                break;
            }
        }

        let mut enrich_set = tokio::task::JoinSet::new();
        for (idx, proj) in collected.iter().enumerate() {
            if !proj.materials.is_empty() || proj.used_grams > 0.01 {
                continue;
            }
            if enrich_set.len() >= 3 {
                break;
            }
            let client = self.clone();
            let pid = proj.project_id.clone();
            enrich_set.spawn(async move {
                let res = tokio::time::timeout(
                    Duration::from_secs(2),
                    client.get_json_with_auto_refresh(&format!("/v2/project/info?id={}", pid)),
                )
                .await;
                (idx, res)
            });
        }
        while let Some(joined) = enrich_set.join_next().await {
            if let Ok((idx, Ok(Ok(detail)))) = joined {
                if let Some(proj) = collected.get_mut(idx) {
                    enrich_project_detail(proj, &detail);
                }
            }
        }
        Ok(collected)
    }

    pub async fn test_connection(&self) -> CloudDiagnosticReport {
        match self.poll_once().await {
            Ok((telemetry, printers, raw_dump)) => {
                let redacted = redact_cloud_json(&raw_dump);
                let dump_str = serde_json::to_string_pretty(&redacted)
                    .unwrap_or_else(|_| "{}".to_string());
                let summary = if printers.is_empty() {
                    "Connessione riuscita, ma nessuna stampante collegata a questo account Anycubic.".to_string()
                } else {
                    let loaded_count = telemetry.ace_slots.iter().filter(|s| s.loaded).count();
                    format!(
                        "Connessione OK: {} ({} · {} slot ACE Pro rilevati).",
                        telemetry.printer_name,
                        if telemetry.printer_online { "Online" } else { "Offline" },
                        loaded_count
                    )
                };
                CloudDiagnosticReport {
                    ok: true,
                    token_expired: false,
                    summary,
                    printers,
                    redacted_dump_json: dump_str,
                }
            }
            Err(err) => {
                let expired = err
                    .downcast_ref::<ApiAuthError>()
                    .map(|e| e.expired)
                    .unwrap_or(false)
                    || err.to_string().contains("10001")
                    || err.to_string().contains("401");
                CloudDiagnosticReport {
                    ok: false,
                    token_expired: expired,
                    summary: err.to_string(),
                    printers: Vec::new(),
                    redacted_dump_json: "{}".to_string(),
                }
            }
        }
    }
}

impl PrinterClient for AnycubicCloudClient {
    fn name(&self) -> &str {
        "AnycubicCloudClient"
    }

    fn run_monitor(
        &self,
        telemetry_tx: watch::Sender<PrinterTelemetry>,
        mut shutdown_rx: watch::Receiver<bool>,
    ) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            loop {
                if *shutdown_rx.borrow() {
                    return Ok(());
                }

                let has_token = self.token_secret.read().await.is_some();
                let next_wait_secs = if !has_token {
                    let mut t = telemetry_tx.borrow().clone();
                    t.state = PrinterState::Disconnected;
                    t.printer_online = false;
                    t.is_mock = false;
                    t.token_expired = false;
                    t.last_error = Some(
                        "Inserisci il token Anycubic Cloud in Impostazioni (o sblocca il gruppo)."
                            .to_string(),
                    );
                    t.updated_at = Utc::now();
                    let _ = telemetry_tx.send(t);
                    IDLE_POLL_SECS
                } else {
                    match self.poll_once().await {
                        Ok((mut next, _, _)) => {
                            let prev = telemetry_tx.borrow().clone();
                            if matches!(
                                next.state,
                                PrinterState::Completed | PrinterState::Cancelled
                            ) && next.filename.is_none()
                            {
                                next.filename = prev.filename.clone();
                            }
                            if matches!(
                                next.state,
                                PrinterState::Completed | PrinterState::Cancelled
                            ) && next.cloud_project_id.is_none()
                            {
                                next.cloud_project_id = prev.cloud_project_id.clone();
                            }
                            let is_active = next.state.is_active_job();
                            let _ = telemetry_tx.send(next);
                            if is_active {
                                ACTIVE_POLL_SECS
                            } else {
                                IDLE_POLL_SECS
                            }
                        }
                        Err(err) => {
                            let expired = err
                                .downcast_ref::<ApiAuthError>()
                                .map(|e| e.expired)
                                .unwrap_or(false)
                                || err.to_string().contains("10001")
                                || err.to_string().contains("401");
                            warn!("Polling Anycubic Cloud fallito: {err}");
                            let mut t = telemetry_tx.borrow().clone();
                            t.is_mock = false;
                            t.token_expired = expired;
                            if expired {
                                t.state = PrinterState::Disconnected;
                                t.printer_online = false;
                            }
                            t.last_error = Some(err.to_string());
                            t.updated_at = Utc::now();
                            let _ = telemetry_tx.send(t);
                            IDLE_POLL_SECS
                        }
                    }
                };

                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(next_wait_secs)) => {}
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            return Ok(());
                        }
                    }
                }
            }
        })
    }
}

pub fn is_anycubic_token_expired(val: &Value) -> bool {
    let code = val.get("code").and_then(|c| c.as_i64());
    matches!(code, Some(10001 | 401))
}

pub fn extract_api_error_message(val: &Value) -> Option<String> {
    let code = val.get("code").and_then(|c| c.as_i64())?;
    if code == 0 || code == 1 || code == 200 {
        return None;
    }
    let msg = val
        .get("msg")
        .or_else(|| val.get("message"))
        .and_then(|m| m.as_str())
        .unwrap_or("Errore sconosciuto");
    Some(format!("code {code}: {msg}"))
}

pub fn parse_login_with_access_token(val: &Value) -> Result<String> {
    if is_anycubic_token_expired(val) {
        return Err(anyhow!("Access token Anycubic scaduto (10001)"));
    }
    if let Some(err) = extract_api_error_message(val) {
        return Err(anyhow!("{err}"));
    }

    let data = val.get("data").unwrap_or(val);
    let token = data
        .get("token")
        .or_else(|| data.get("xx_token"))
        .or_else(|| data.get("XX-Token"))
        .or_else(|| data.get("access_token"))
        .or_else(|| val.get("token"))
        .or_else(|| val.get("xx_token"))
        .and_then(|v| v.as_str())
        .map(sanitize_anycubic_token)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            let keys = data
                .as_object()
                .map(|m| m.keys().cloned().collect::<Vec<_>>().join(", "))
                .unwrap_or_default();
            anyhow!("Campo token assente nella risposta loginWithAccessToken (keys: {keys})")
        })?;

    Ok(token)
}

pub fn parse_printers_list(val: &Value) -> Vec<AnycubicPrinterSummary> {
    let data = val.get("data").unwrap_or(val);
    let arr = data
        .as_array()
        .or_else(|| data.get("list").and_then(|v| v.as_array()))
        .or_else(|| data.get("printers").and_then(|v| v.as_array()));

    let Some(items) = arr else {
        return Vec::new();
    };

    items
        .iter()
        .filter_map(|item| {
            let id = extract_string(item, &["id", "printer_id", "device_id"])?;
            let name = extract_string(item, &["name", "printer_name", "nick_name"])
                .unwrap_or_else(|| "Anycubic Kobra 3".to_string());
            let model = extract_string(item, &["machine_name", "machine_type", "model"])
                .unwrap_or_else(|| "Kobra 3".to_string());
            let online = item
                .get("device_status")
                .or_else(|| item.get("online"))
                .or_else(|| item.get("is_online"))
                .map(|v| match v {
                    Value::Bool(b) => *b,
                    Value::Number(n) => n.as_i64().unwrap_or(0) == 1,
                    Value::String(s) => s == "1" || s.eq_ignore_ascii_case("online"),
                    _ => false,
                })
                .unwrap_or(true);

            let ace_slots = parse_ace_slots_from_record(item);

            Some(AnycubicPrinterSummary {
                id,
                name,
                model,
                online,
                ace_slots,
            })
        })
        .collect()
}

pub fn parse_ace_slots_from_record(record: &Value) -> Vec<AceSlotReading> {
    let mut out = Vec::new();
    let Some(mcb) = record
        .get("multi_color_box")
        .or_else(|| record.get("ace_slots"))
    else {
        return out;
    };

    let boxes: Vec<&Value> = match mcb {
        Value::Array(arr) => arr.iter().collect(),
        Value::Object(_) => vec![mcb],
        _ => Vec::new(),
    };

    for box_item in boxes {
        let slots_arr = box_item
            .get("slots")
            .and_then(|s| s.as_array())
            .or_else(|| box_item.as_array());
        let Some(slots) = slots_arr else {
            continue;
        };

        for (pos, sl) in slots.iter().enumerate() {
            let raw_idx = sl.get("index").and_then(|v| v.as_u64()).unwrap_or(pos as u64);
            let slot_index = ((raw_idx as u8) + 1).clamp(1, 4);

            let material = extract_string(sl, &["type", "material_type", "material"])
                .unwrap_or_default();
            let color_hex = parse_slot_color_hex(sl.get("color"));
            let sku = extract_string(sl, &["sku", "rfid", "spool_id"]);

            // Status codes in Anycubic ACE Pro: 0 = empty/unloaded, 1/2/etc = loaded (or non-empty material)
            let status_loaded = sl
                .get("status")
                .or_else(|| sl.get("loaded"))
                .map(|v| match v {
                    Value::Bool(b) => *b,
                    Value::Number(n) => n.as_i64().unwrap_or(0) > 0,
                    Value::String(s) => s != "0" && !s.eq_ignore_ascii_case("empty"),
                    _ => false,
                })
                .unwrap_or(!material.is_empty());

            let loaded = status_loaded && !material.is_empty();
            let normalized_material = if material.is_empty() {
                "PLA".to_string()
            } else {
                material
            };

            if !out.iter().any(|existing: &AceSlotReading| existing.slot_index == slot_index) {
                out.push(AceSlotReading {
                    slot_index,
                    loaded,
                    material: normalized_material,
                    color_hex,
                    sku,
                });
            }
        }
    }

    out.sort_by_key(|s| s.slot_index);
    out
}

fn parse_slot_color_hex(val: Option<&Value>) -> String {
    let Some(v) = val else {
        return "#F97316".to_string();
    };
    match v {
        Value::Array(arr) if arr.len() >= 3 => {
            let r = arr[0].as_u64().unwrap_or(249).min(255) as u8;
            let g = arr[1].as_u64().unwrap_or(115).min(255) as u8;
            let b = arr[2].as_u64().unwrap_or(22).min(255) as u8;
            format!("#{r:02X}{g:02X}{b:02X}")
        }
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('#') && trimmed.len() == 7 {
                trimmed.to_ascii_uppercase()
            } else if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
                format!("#{}", trimmed.to_ascii_uppercase())
            } else {
                "#F97316".to_string()
            }
        }
        _ => "#F97316".to_string(),
    }
}

pub fn apply_cloud_status_payload(
    t: &mut PrinterTelemetry,
    val: &Value,
    target_printer_id: Option<&str>,
) -> bool {
    let data = val.get("data").unwrap_or(val);

    let record = if let Some(arr) = data.as_array() {
        target_printer_id
            .and_then(|pid| {
                arr.iter().find(|item| {
                    extract_string(item, &["id", "printer_id", "device_id"]).as_deref() == Some(pid)
                })
            })
            .or_else(|| arr.first())
            .unwrap_or(data)
    } else if let Some(list) = data.get("list").and_then(|v| v.as_array()) {
        target_printer_id
            .and_then(|pid| {
                list.iter().find(|item| {
                    extract_string(item, &["id", "printer_id", "device_id"]).as_deref() == Some(pid)
                })
            })
            .or_else(|| list.first())
            .unwrap_or(data)
    } else {
        data
    };

    let nested_project = record.get("project").or_else(|| record.get("current_print"));
    let has_nested_project = nested_project.is_some();
    let project_obj = nested_project.unwrap_or(record);

    let mut changed = false;

    let looks_like_printer = record.get("device_status").is_some()
        || record.get("machine_name").is_some()
        || record.get("printer_name").is_some();
    let fallback_status = if has_nested_project {
        project_obj
            .get("status")
            .or_else(|| project_obj.get("state"))
    } else {
        project_obj
            .get("status")
            .or_else(|| project_obj.get("state"))
            .filter(|v| {
                !looks_like_printer
                    || matches!(v, Value::String(s) if s.trim().parse::<i64>().is_err())
            })
    };

    if let Some(status_val) = project_obj
        .get("print_status")
        .or_else(|| record.get("print_status"))
        .or(fallback_status)
    {
        if let Some(mapped) = map_cloud_state(status_val) {
            if mapped != t.state {
                t.state = mapped;
                changed = true;
            }
        }
    }

    let fname_keys: &[&str] = if has_nested_project {
        &["filename", "gcode_name", "task_name", "name", "file_name"]
    } else {
        &["filename", "gcode_name", "task_name", "file_name"]
    };
    if let Some(fname) = extract_string(project_obj, fname_keys) {
        if t.filename.as_deref() != Some(fname.as_str()) {
            t.filename = Some(fname);
            changed = true;
        }
    }

    if let Some(pid) = extract_string(project_obj, &["task_id", "project_id", "print_id", "id"]) {
        let is_printer_id = target_printer_id == Some(pid.as_str());
        if !is_printer_id && t.cloud_project_id.as_deref() != Some(pid.as_str()) {
            t.cloud_project_id = Some(pid);
            changed = true;
        }
    }

    if let Some(layer) = extract_u32(
        project_obj,
        &["curr_layer", "current_layer", "slice_curr_layer", "layer"],
    ) {
        if layer != t.current_layer {
            t.current_layer = layer;
            changed = true;
        }
    }

    if let Some(total) = extract_u32(
        project_obj,
        &["total_layers", "total_layer", "slice_total_layer"],
    ) {
        if total != t.total_layers {
            t.total_layers = total;
            changed = true;
        }
    }

    if let Some(pct) = extract_f64(project_obj, &["progress", "percent", "print_progress"]) {
        let clamped = pct.clamp(0.0, 100.0);
        if (clamped - t.progress_pct).abs() > 0.01 {
            t.progress_pct = clamped;
            changed = true;
        }
    }

    let primary_mat = extract_string(project_obj, &["material_type", "filament_type"])
        .unwrap_or_else(|| "PLA".to_string());
    if let Some(grams) = extract_used_grams(project_obj, &primary_mat) {
        if (grams - t.estimated_grams).abs() > 0.01 {
            t.estimated_grams = grams;
            changed = true;
        }
    }

    if let Some(nozzle) = extract_f64(record, &["curr_nozzle_temp", "nozzle_temp"]) {
        t.nozzle_temp_c = Some(nozzle);
        changed = true;
    }

    if let Some(bed) = extract_f64(record, &["curr_hotbed_temp", "hotbed_temp", "bed_temp"]) {
        t.bed_temp_c = Some(bed);
        changed = true;
    }

    changed
}

pub fn mm_to_grams(length_mm: f64, material_type: &str) -> f64 {
    let density = match material_type.trim().to_ascii_uppercase().as_str() {
        "PETG" => 1.27,
        "ABS" => 1.04,
        "ASA" => 1.07,
        "TPU" => 1.21,
        _ => 1.24,
    };
    let area_mm2 = std::f64::consts::PI * (1.75_f64 / 2.0_f64).powi(2);
    let volume_cm3 = (length_mm * area_mm2) / 1000.0;
    (volume_cm3 * density * 100.0).round() / 100.0
}

fn normalize_color_hex(val: Option<&Value>) -> String {
    let Some(v) = val else {
        return String::new();
    };
    if let Some(arr) = v.as_array() {
        if arr.len() >= 3 {
            let r = arr[0].as_u64().unwrap_or(0).min(255);
            let g = arr[1].as_u64().unwrap_or(0).min(255);
            let b = arr[2].as_u64().unwrap_or(0).min(255);
            return format!("#{r:02X}{g:02X}{b:02X}");
        }
    }
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') && trimmed.len() >= 6 {
            return format!("#{}", trimmed[..6].to_ascii_uppercase());
        }
        if trimmed.starts_with('#') {
            return trimmed.to_ascii_uppercase();
        }
        return trimmed.to_string();
    }
    String::new()
}

/// Extracts a field that Anycubic may return either as JSON object/array or as a stringified JSON string.
fn parse_nested_json(obj: &Value, key: &str) -> Option<Value> {
    let val = obj.get(key)?;
    if val.is_object() || val.is_array() {
        return Some(val.clone());
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                return Some(parsed);
            }
        }
    }
    None
}

fn extract_used_grams(obj: &Value, material_type: &str) -> Option<f64> {
    if let Some(g) = extract_f64(obj, &["used_grams", "filament_used_g", "material_used"]) {
        return Some((g * 100.0).round() / 100.0);
    }
    let supplies_mm = extract_f64(obj, &["supplies_usage"]).or_else(|| {
        parse_nested_json(obj, "settings")
            .and_then(|s| extract_f64(&s, &["supplies_usage"]))
    })?;
    if supplies_mm > 0.0 {
        Some(mm_to_grams(supplies_mm, material_type))
    } else {
        Some(0.0)
    }
}

fn parse_timestamp_secs(obj: &Value) -> i64 {
    for key in ["create_time", "created_at", "start_time"] {
        if let Some(v) = obj.get(key) {
            if let Some(n) = v.as_i64() {
                return if n > 1_000_000_000_000 { n / 1000 } else { n };
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<i64>() {
                    return if n > 1_000_000_000_000 { n / 1000 } else { n };
                }
                if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s.trim()) {
                    return dt.timestamp();
                }
            }
        }
    }
    0
}

fn parse_slice_materials(
    obj: &Value,
    used_grams: f64,
    progress_pct: f64,
    state: PrinterState,
) -> (f64, Vec<CloudMaterialUsage>) {
    let slice_param_val = parse_nested_json(obj, "slice_param");
    let paint_infos = slice_param_val
        .as_ref()
        .and_then(|sp| sp.get("paint_infos"))
        .and_then(|v| v.as_array())
        .or_else(|| obj.get("paint_infos").and_then(|v| v.as_array()));

    let Some(items) = paint_infos else {
        return (0.0, Vec::new());
    };

    let estimated_total: f64 = items
        .iter()
        .filter_map(|m| extract_f64(m, &["filament_used", "used_grams"]))
        .sum();
    let ratio = match state {
        PrinterState::Completed => 1.0,
        _ => (progress_pct / 100.0).clamp(0.0, 1.0),
    };

    let mut out = Vec::with_capacity(items.len());
    for (idx, m) in items.iter().enumerate() {
        let raw_slot = extract_u32(m, &["ams_index", "slot_index", "index", "tray_id"])
            .map(|s| if s < 4 { s + 1 } else { s })
            .unwrap_or((idx + 1) as u32);
        let slot = (raw_slot as u8).clamp(1, 4);
        let mat_type = extract_string(m, &["filament_type", "material_type"])
            .unwrap_or_else(|| "PLA".to_string());
        let color_hex = normalize_color_hex(m.get("color").or_else(|| m.get("paint_color")));
        let mat_est = extract_f64(m, &["filament_used", "used_grams"]).unwrap_or(0.0);
        let mat_counted = if estimated_total > 0.0 && used_grams > 0.0 {
            used_grams * (mat_est / estimated_total)
        } else {
            mat_est * ratio
        };
        out.push(CloudMaterialUsage {
            slot,
            material_type: mat_type,
            color_hex,
            estimated_grams: (mat_est * 100.0).round() / 100.0,
            counted_grams: (mat_counted * 100.0).round() / 100.0,
        });
    }
    ((estimated_total * 100.0).round() / 100.0, out)
}

pub fn parse_projects_list(val: &Value) -> Vec<CloudProjectRecord> {
    let data = val.get("data").unwrap_or(val);
    let arr = data
        .as_array()
        .or_else(|| data.get("list").and_then(|v| v.as_array()))
        .or_else(|| data.get("projects").and_then(|v| v.as_array()));

    let Some(items) = arr else {
        return Vec::new();
    };

    items
        .iter()
        .filter_map(|item| {
            let project_id = extract_string(item, &["id", "project_id", "task_id"])?;
            let filename = extract_string(item, &["gcode_name", "filename", "name"])
                .unwrap_or_else(|| format!("stampa_{project_id}.gcode"));
            let state = item
                .get("print_status")
                .or_else(|| item.get("status"))
                .and_then(map_cloud_state)
                .unwrap_or(PrinterState::Idle);
            let current_layer =
                extract_u32(item, &["curr_layer", "current_layer", "slice_curr_layer"]).unwrap_or(0);
            let total_layers =
                extract_u32(item, &["total_layers", "total_layer", "slice_total_layer"]).unwrap_or(0);
            let progress_pct = extract_f64(item, &["progress", "percent", "print_progress"])
                .unwrap_or(if state == PrinterState::Completed { 100.0 } else { 0.0 })
                .clamp(0.0, 100.0);

            let (_, preliminary_mats) = parse_slice_materials(item, 0.0, progress_pct, state);
            let primary_mat = preliminary_mats
                .first()
                .map(|m| m.material_type.as_str())
                .unwrap_or("PLA");

            let raw_used = extract_used_grams(item, primary_mat);
            let (estimated_grams, _) = parse_slice_materials(item, 0.0, progress_pct, state);
            let used_grams = match raw_used {
                Some(g) if g > 0.0 => g,
                _ => {
                    let ratio = if state == PrinterState::Completed {
                        1.0
                    } else {
                        (progress_pct / 100.0).clamp(0.0, 1.0)
                    };
                    ((estimated_grams * ratio) * 100.0).round() / 100.0
                }
            };
            let (estimated_grams, materials) =
                parse_slice_materials(item, used_grams, progress_pct, state);
            let created_at_ts = parse_timestamp_secs(item);
            let active_slot =
                extract_u32(item, &["active_slot", "ams_slot", "extruder", "slot_index"])
                    .map(|s| (s as u8).min(3))
                    .or_else(|| {
                        materials
                            .iter()
                            .max_by(|a, b| {
                                a.counted_grams
                                    .partial_cmp(&b.counted_grams)
                                    .unwrap_or(std::cmp::Ordering::Equal)
                            })
                            .map(|m| m.slot.saturating_sub(1))
                    });

            let preview_url = extract_string(item, &["img", "thumbnail", "pic", "cover"])
                .filter(|u| u.starts_with("https://") || u.starts_with("http://"));

            Some(CloudProjectRecord {
                project_id,
                filename,
                state,
                current_layer,
                total_layers,
                progress_pct,
                estimated_grams,
                used_grams,
                created_at_ts,
                materials,
                active_slot,
                preview_url,
            })
        })
        .collect()
}

fn enrich_project_detail(proj: &mut CloudProjectRecord, val: &Value) {
    let data = val.get("data").unwrap_or(val);
    if let Some(l) = extract_u32(data, &["curr_layer", "current_layer", "slice_curr_layer"]) {
        proj.current_layer = l;
    }
    if let Some(tot) = extract_u32(data, &["total_layers", "total_layer", "slice_total_layer"]) {
        proj.total_layers = tot;
    }
    if let Some(pct) = extract_f64(data, &["progress", "percent", "print_progress"]) {
        proj.progress_pct = pct.clamp(0.0, 100.0);
    }
    if let Some(st) = data
        .get("print_status")
        .or_else(|| data.get("status"))
        .and_then(map_cloud_state)
    {
        proj.state = st;
    }
    let primary_mat = proj
        .materials
        .first()
        .map(|m| m.material_type.as_str())
        .unwrap_or("PLA");
    if let Some(g) = extract_used_grams(data, primary_mat) {
        if g > 0.0 {
            proj.used_grams = g;
        }
    }
    let (est, mats) = parse_slice_materials(data, proj.used_grams, proj.progress_pct, proj.state);
    if !mats.is_empty() {
        proj.estimated_grams = est;
        proj.materials = mats;
    }
    if let Some(slot) = extract_u32(data, &["active_slot", "ams_slot", "extruder", "slot_index"]) {
        proj.active_slot = Some((slot as u8).min(3));
    }
    if proj.preview_url.is_none() {
        proj.preview_url = extract_string(data, &["img", "thumbnail", "pic", "cover"])
            .filter(|u| u.starts_with("https://") || u.starts_with("http://"));
    }
}

fn map_cloud_state(v: &Value) -> Option<PrinterState> {
    match v {
        Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "printing" | "running" | "heating" | "busy" | "1" | "4" | "5" | "6" | "7" | "9" => {
                Some(PrinterState::Printing)
            }
            "paused" | "pause" | "pausing" => Some(PrinterState::Paused),
            "finished" | "completed" | "done" | "complete" | "2" => Some(PrinterState::Completed),
            "cancelled" | "canceled" | "stopped" | "stop" | "aborted" | "3" => {
                Some(PrinterState::Cancelled)
            }
            "idle" | "free" | "ready" | "standby" | "0" => Some(PrinterState::Idle),
            _ => None,
        },
        Value::Number(n) => match n.as_i64()? {
            // AnycubicPrintStatus: 1=Printing, 2=Complete, 3=Cancelled, 4..9=Downloading/Preheating/Levelling
            1 | 4 | 5 | 6 | 7 | 9 => Some(PrinterState::Printing),
            2 => Some(PrinterState::Completed),
            3 => Some(PrinterState::Cancelled),
            0 => Some(PrinterState::Idle),
            _ => None,
        },
        _ => None,
    }
}

fn extract_string(obj: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(v) = obj.get(*k) {
            match v {
                Value::String(s) if !s.trim().is_empty() => return Some(s.trim().to_string()),
                Value::Number(n) => return Some(n.to_string()),
                _ => {}
            }
        }
    }
    None
}

fn extract_u32(obj: &Value, keys: &[&str]) -> Option<u32> {
    for k in keys {
        if let Some(v) = obj.get(*k) {
            if let Some(n) = v.as_u64() {
                return Some(n as u32);
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<u32>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn extract_f64(obj: &Value, keys: &[&str]) -> Option<f64> {
    for k in keys {
        if let Some(v) = obj.get(*k) {
            if let Some(n) = v.as_f64() {
                return Some(n);
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<f64>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

/// Recursively redacts any sensitive fields, JWT-like tokens, or emails from diagnostic dumps.
pub fn redact_cloud_json(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                let kl = k.to_ascii_lowercase();
                if kl.contains("token")
                    || kl.contains("pass")
                    || kl.contains("pwd")
                    || kl.contains("secret")
                    || kl.contains("email")
                    || kl.contains("phone")
                    || kl.contains("mobile")
                    || kl.contains("auth")
                    || kl.contains("cookie")
                    || kl == "key"
                {
                    out.insert(k.clone(), Value::String("[REDACTED]".to_string()));
                } else {
                    out.insert(k.clone(), redact_cloud_json(v));
                }
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(redact_cloud_json).collect()),
        Value::String(s) => {
            if s.starts_with("eyJ") || s.contains('@') {
                Value::String("[REDACTED]".to_string())
            } else {
                Value::String(s.clone())
            }
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_valid_md5_xx_signature() {
        let sig = compute_xx_signature("1700000000000", "nonce-123");
        assert_eq!(sig.len(), 32);
        assert!(sig.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        // Deterministic for identical inputs
        assert_eq!(sig, compute_xx_signature("1700000000000", "nonce-123"));
        assert_ne!(sig, compute_xx_signature("1700000000001", "nonce-123"));
    }

    #[test]
    fn detects_api_51000_error() {
        let err_51000 = serde_json::json!({
            "code": 51000,
            "data": null,
            "msg": "missing required public params"
        });
        assert!(extract_api_error_message(&err_51000).is_some());

        let ok = serde_json::json!({ "code": 1, "data": [] });
        assert!(extract_api_error_message(&ok).is_none());
    }

    #[test]
    fn parses_multi_color_box_array_and_object_with_rgb_colors() {
        let json = serde_json::json!({
            "code": 1,
            "data": [
                {
                    "id": "k3-9988",
                    "name": "Kobra 3 Casa",
                    "machine_name": "Anycubic Kobra 3",
                    "device_status": 1,
                    "multi_color_box": {
                        "slots": [
                            {"index": 0, "type": "PLA+", "color": [17, 24, 39], "status": 1, "sku": "SKU-BLK"},
                            {"index": 1, "type": "PETG", "color": [249, 115, 22], "status": 1},
                            {"index": 2, "type": "", "color": [0, 0, 0], "status": 0}
                        ]
                    }
                }
            ]
        });

        let printers = parse_printers_list(&json);
        assert_eq!(printers.len(), 1);
        assert_eq!(printers[0].id, "k3-9988");
        assert!(printers[0].online);
        assert_eq!(printers[0].ace_slots.len(), 3);
        assert_eq!(
            printers[0].ace_slots[0],
            AceSlotReading {
                slot_index: 1,
                loaded: true,
                material: "PLA+".to_string(),
                color_hex: "#111827".to_string(),
                sku: Some("SKU-BLK".to_string()),
            }
        );
        assert_eq!(printers[0].ace_slots[1].color_hex, "#F97316");
        assert!(!printers[0].ace_slots[2].loaded);
    }

    #[test]
    fn parses_cloud_printing_finished_and_cancelled_states() {
        let mut t = PrinterTelemetry::default();

        let printing = serde_json::json!({
            "code": 1,
            "data": {
                "id": "k3-9988",
                "curr_nozzle_temp": 215,
                "curr_hotbed_temp": 60,
                "project": {
                    "task_id": "proj-555",
                    "filename": "supporto_ace.gcode",
                    "print_status": "printing",
                    "curr_layer": 37,
                    "total_layers": 100,
                    "progress": 37.0,
                    "supplies_usage": 4760
                }
            }
        });
        assert!(apply_cloud_status_payload(&mut t, &printing, Some("k3-9988")));
        assert_eq!(t.state, PrinterState::Printing);
        assert_eq!(t.cloud_project_id.as_deref(), Some("proj-555"));
        assert_eq!(t.current_layer, 37);
        assert_eq!(t.total_layers, 100);
        assert_eq!(t.filename.as_deref(), Some("supporto_ace.gcode"));
        assert!((t.estimated_grams - 14.2).abs() < 0.25);

        let cancelled = serde_json::json!({
            "code": 1,
            "data": {
                "id": "k3-9988",
                "project": {
                    "task_id": "proj-555",
                    "print_status": "cancelled",
                    "curr_layer": 37
                }
            }
        });
        assert!(apply_cloud_status_payload(&mut t, &cancelled, Some("k3-9988")));
        assert_eq!(t.state, PrinterState::Cancelled);
        assert_eq!(t.current_layer, 37);

        let finished = serde_json::json!({
            "code": 1,
            "data": {
                "id": "k3-9988",
                "project": {
                    "task_id": "proj-556",
                    "print_status": "finished",
                    "progress": 100
                }
            }
        });
        assert!(apply_cloud_status_payload(&mut t, &finished, Some("k3-9988")));
        assert_eq!(t.state, PrinterState::Completed);
    }

    #[test]
    fn detects_10001_expired_token_and_parses_login_with_access_token() {
        let expired = serde_json::json!({
            "code": 10001,
            "msg": "token expired"
        });
        assert!(is_anycubic_token_expired(&expired));
        assert!(parse_login_with_access_token(&expired).is_err());

        let ok_login = serde_json::json!({
            "code": 1,
            "data": {
                "token": "fresh-xx-token-abc"
            }
        });
        assert_eq!(
            parse_login_with_access_token(&ok_login).unwrap(),
            "fresh-xx-token-abc"
        );
    }

    #[test]
    fn redacts_tokens_jwts_and_emails_in_diagnostic_dump() {
        let raw = serde_json::json!({
            "user_email": "marco@example.com",
            "xx_token": "secret",
            "nested": {
                "note": "eyJheader.payload.sig",
                "printer_name": "Kobra 3",
                "curr_layer": 12
            }
        });
        let redacted = redact_cloud_json(&raw);
        assert_eq!(redacted["user_email"], "[REDACTED]");
        assert_eq!(redacted["xx_token"], "[REDACTED]");
        assert_eq!(redacted["nested"]["note"], "[REDACTED]");
        assert_eq!(redacted["nested"]["printer_name"], "Kobra 3");
        assert_eq!(redacted["nested"]["curr_layer"], 12);
    }

    #[test]
    fn ignores_top_level_online_status_and_printer_name_when_idle() {
        let mut t = PrinterTelemetry {
            state: PrinterState::Idle,
            printer_online: true,
            ..Default::default()
        };
        let idle_printer_record = serde_json::json!({
            "code": 1,
            "data": {
                "id": "k3-123",
                "name": "Anycubic Kobra 3 3",
                "machine_name": "Anycubic Kobra 3",
                "device_status": 1,
                "status": 1
            }
        });
        assert!(!apply_cloud_status_payload(
            &mut t,
            &idle_printer_record,
            Some("k3-123")
        ));
        assert_eq!(t.state, PrinterState::Idle);
        assert_eq!(t.filename, None);
    }

    #[test]
    fn builds_lowercase_signed_headers_without_panicking() {
        let headers = AnycubicCloudClient::build_signed_headers(Some("jwt-test-token")).unwrap();
        assert_eq!(headers.get("xx-token").unwrap(), "jwt-test-token");
        assert_eq!(headers.get("xx-device-type").unwrap(), "web");
        assert_eq!(
            headers
                .get("xx-signature")
                .unwrap()
                .to_str()
                .unwrap()
                .len(),
            32
        );
    }

    #[test]
    fn parses_real_anycubic_projects_with_stringified_settings_and_slice_param() {
        let raw = serde_json::json!({
            "code": 1,
            "data": [
                {
                    "id": 161832043,
                    "gcode_name": "1230-1556-Pompompurin_PETG.gcode",
                    "print_status": 2,
                    "progress": 100,
                    "create_time": 1798642634,
                    "settings": "{\"supplies_usage\": 18938}",
                    "slice_param": "{\"paint_infos\": [{\"filament_type\": \"PETG\", \"color\": [255, 236, 61], \"filament_used\": 50.05}]}"
                },
                {
                    "id": 161428182,
                    "gcode_name": "failed_star.gcode",
                    "print_status": 3,
                    "progress": 9,
                    "create_time": 1798567758,
                    "settings": "{\"supplies_usage\": 145}",
                    "slice_param": "{\"paint_infos\": [{\"filament_type\": \"PETG\", \"color\": [255, 236, 61], \"filament_used\": 1.1}]}"
                }
            ]
        });
        let list = parse_projects_list(&raw);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].state, PrinterState::Completed);
        assert!((list[0].used_grams - 57.85).abs() < 0.25);
        assert_eq!(list[0].materials.len(), 1);
        assert_eq!(list[0].materials[0].slot, 1);
        assert_eq!(list[0].materials[0].color_hex, "#FFEC3D");
        assert_eq!(list[1].state, PrinterState::Cancelled);
        assert!((list[1].used_grams - 0.44).abs() < 0.1);
    }

    #[test]
    fn sanitizes_pasted_anycubic_tokens_consistently() {
        assert_eq!(sanitize_anycubic_token("  \"Bearer abc.def\n\" "), "abc.def");
        assert_eq!(sanitize_anycubic_token("'XX-Token: tok-123'"), "tok-123");
        assert_eq!(
            sanitize_anycubic_token("eyJhbGciOi\nJSUzI1NiJ9"),
            "eyJhbGciOiJSUzI1NiJ9"
        );
    }

    #[test]
    fn parses_project_preview_url_from_img_field() {
        let raw = serde_json::json!({
            "code": 1,
            "data": [
                {
                    "id": 99123,
                    "gcode_name": "preview_test.gcode",
                    "print_status": 2,
                    "progress": 100,
                    "img": "https://example.com/plate_1.png?Signature=abc"
                }
            ]
        });
        let items = parse_projects_list(&raw);
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0].preview_url.as_deref(),
            Some("https://example.com/plate_1.png?Signature=abc")
        );
    }

    #[tokio::test]
    #[ignore = "Requires ANYCUBIC_TEST_TOKEN_PATH pointing to a valid token file"]
    async fn live_cloud_connection_smoke() {
        let path = std::env::var("ANYCUBIC_TEST_TOKEN_PATH").expect("ANYCUBIC_TEST_TOKEN_PATH");
        let raw = std::fs::read_to_string(path).expect("read token file");
        let token = sanitize_anycubic_token(&raw);
        let secret = AnycubicTokenSecret {
            raw_input_token: token,
            xx_token: None,
            updated_by: "smoke".to_string(),
        };
        let started = std::time::Instant::now();
        let client = AnycubicCloudClient::new(Some(secret), None, None).unwrap();
        let report = client.test_connection().await;
        println!(
            "ELAPSED_MS={} ok={} token_expired={} printers={} summary={}",
            started.elapsed().as_millis(),
            report.ok,
            report.token_expired,
            report.printers.len(),
            report.summary
        );
        for p in &report.printers {
            println!(
                "PRINTER id={} name={} online={} slots={}",
                p.id,
                p.name,
                p.online,
                p.ace_slots.len()
            );
        }
        assert!(report.ok, "Cloud connection failed: {}", report.summary);
        assert!(!report.printers.is_empty(), "No printers returned");
    }
}
