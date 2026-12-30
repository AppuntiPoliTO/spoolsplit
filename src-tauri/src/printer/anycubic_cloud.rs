use super::{BoxFuture, PrinterClient, PrinterState, PrinterTelemetry};
use crate::core::crypto::AnycubicTokenSecret;
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, CONTENT_TYPE};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, RwLock};
use tracing::warn;

pub const ANYCUBIC_CLOUD_BASE_URL: &str = "https://cloud-universe.anycubic.com/p/p/workbench/api";
const IDLE_POLL_SECS: u64 = 35;
const ACTIVE_POLL_SECS: u64 = 7;

pub type TokenRefreshCallback =
    Arc<dyn Fn(AnycubicTokenSecret) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AnycubicPrinterSummary {
    pub id: String,
    pub name: String,
    pub model: String,
    pub online: bool,
    pub ace_slots: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudProjectRecord {
    pub project_id: String,
    pub filename: String,
    pub state: PrinterState,
    pub current_layer: u32,
    pub total_layers: u32,
    pub used_grams: f64,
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

#[derive(Clone)]
pub struct AnycubicCloudClient {
    http: Client,
    base_url: String,
    token_secret: Arc<RwLock<Option<AnycubicTokenSecret>>>,
    selected_printer_id: Arc<RwLock<Option<String>>>,
    on_token_refreshed: Option<TokenRefreshCallback>,
}

impl AnycubicCloudClient {
    pub fn new(
        initial_secret: Option<AnycubicTokenSecret>,
        selected_printer_id: Option<String>,
        on_token_refreshed: Option<TokenRefreshCallback>,
    ) -> Result<Self> {
        let http = Client::builder()
            .timeout(Duration::from_secs(12))
            .connect_timeout(Duration::from_secs(6))
            .build()
            .context("Inizializzazione client HTTP Anycubic Cloud fallita")?;

        Ok(Self {
            http,
            base_url: ANYCUBIC_CLOUD_BASE_URL.to_string(),
            token_secret: Arc::new(RwLock::new(initial_secret)),
            selected_printer_id: Arc::new(RwLock::new(selected_printer_id)),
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

    fn build_headers(xx_token: &str) -> Result<HeaderMap> {
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert("XX-Device-Type", HeaderValue::from_static("web"));
        headers.insert("XX-IS-CN", HeaderValue::from_static("2"));
        headers.insert(
            "XX-Token",
            HeaderValue::from_str(xx_token.trim()).context("Header XX-Token non valido")?,
        );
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
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(secret.raw_input_token.as_str())
            .trim()
            .to_string();
        if candidate.is_empty() {
            return Err(anyhow!("Token Anycubic Cloud vuoto"));
        }
        Ok(candidate)
    }

    async fn exchange_access_token(&self) -> Result<String> {
        let raw = {
            let guard = self.token_secret.read().await;
            let secret = guard
                .as_ref()
                .ok_or_else(|| anyhow!("Nessun token Anycubic configurato"))?;
            secret.raw_input_token.trim().to_string()
        };

        let url = format!("{}/v3/public/loginWithAccessToken", self.base_url);
        let resp = self
            .http
            .post(&url)
            .header(ACCEPT, "application/json")
            .header("XX-Device-Type", "web")
            .header("XX-IS-CN", "2")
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
                        // Try exchanging raw_input_token (e.g. mo_access_token) via /v3/public/loginWithAccessToken
                        let fresh = self.exchange_access_token().await.map_err(|refresh_err| {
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
            .headers(Self::build_headers(xx_token)?)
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

        if !status.is_success() {
            return Err(anyhow!("Anycubic Cloud HTTP {status}"));
        }

        Ok(val)
    }

    pub async fn fetch_printers(&self) -> Result<(Vec<AnycubicPrinterSummary>, Value)> {
        let raw = self
            .get_json_with_auto_refresh("/work/printer/getPrinters")
            .await?;
        let printers = parse_printers_list(&raw);
        Ok((printers, raw))
    }

    pub async fn poll_once(&self) -> Result<(PrinterTelemetry, Value)> {
        let mut telemetry = PrinterTelemetry {
            is_mock: false,
            token_expired: false,
            updated_at: Utc::now(),
            ..Default::default()
        };

        let printers_raw = self
            .get_json_with_auto_refresh("/work/printer/getPrinters")
            .await?;
        let printers = parse_printers_list(&printers_raw);

        let selected_id = self.selected_printer_id.read().await.clone();
        let target_printer = selected_id
            .as_deref()
            .and_then(|id| printers.iter().find(|p| p.id == id))
            .or_else(|| {
                printers
                    .iter()
                    .find(|p| p.model.to_ascii_lowercase().contains("kobra 3"))
            })
            .or_else(|| printers.first());

        let Some(printer) = target_printer else {
            telemetry.state = PrinterState::Disconnected;
            telemetry.last_error = Some("Nessuna stampante trovata su Anycubic Cloud".to_string());
            return Ok((telemetry, printers_raw));
        };

        telemetry.printer_name = printer.name.clone();
        telemetry.state = if printer.online {
            PrinterState::Idle
        } else {
            PrinterState::Disconnected
        };

        let mut combined_dump = serde_json::json!({
            "getPrinters": printers_raw,
        });

        if let Ok(statuses_raw) = self
            .get_json_with_auto_refresh("/work/printer/printersStatus")
            .await
        {
            apply_cloud_status_payload(&mut telemetry, &statuses_raw, Some(&printer.id));
            combined_dump["printersStatus"] = statuses_raw;
        }

        if let Ok(info_raw) = self
            .get_json_with_auto_refresh(&format!("/v2/printer/info?id={}", printer.id))
            .await
        {
            apply_cloud_status_payload(&mut telemetry, &info_raw, Some(&printer.id));
            combined_dump["printerInfo"] = info_raw;
        }

        if let Ok(v2_status) = self
            .get_json_with_auto_refresh(&format!("/v2/Printer/status?id={}", printer.id))
            .await
        {
            apply_cloud_status_payload(&mut telemetry, &v2_status, Some(&printer.id));
            combined_dump["printerStatusV2"] = v2_status;
        }

        Ok((telemetry, combined_dump))
    }

    pub async fn fetch_recent_projects(&self) -> Result<Vec<CloudProjectRecord>> {
        let raw = self
            .get_json_with_auto_refresh("/work/project/getProjects?page=1&limit=10")
            .await?;
        let mut projects = parse_projects_list(&raw);

        // Best-effort enrichment for top 3 recent projects via /v2/project/info
        for proj in projects.iter_mut().take(3) {
            if let Ok(detail) = self
                .get_json_with_auto_refresh(&format!("/v2/project/info?id={}", proj.project_id))
                .await
            {
                enrich_project_detail(proj, &detail);
            }
        }
        Ok(projects)
    }

    pub async fn test_connection(&self) -> CloudDiagnosticReport {
        match self.poll_once().await {
            Ok((telemetry, raw_dump)) => {
                let printers = parse_printers_list(
                    raw_dump.get("getPrinters").unwrap_or(&Value::Null),
                );
                let redacted = redact_cloud_json(&raw_dump);
                let dump_str = serde_json::to_string_pretty(&redacted)
                    .unwrap_or_else(|_| "{}".to_string());
                let summary = if printers.is_empty() {
                    "Connessione riuscita, ma nessuna stampante trovata sull'account.".to_string()
                } else {
                    format!(
                        "Connessione Anycubic Cloud OK: {} stampante/i ({}, stato: {:?}).",
                        printers.len(),
                        telemetry.printer_name,
                        telemetry.state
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
                        Ok((mut next, _)) => {
                            let prev = telemetry_tx.borrow().clone();
                            // Preserve active filename/project_id briefly across transition if endpoint omits it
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

pub fn parse_login_with_access_token(val: &Value) -> Result<String> {
    if is_anycubic_token_expired(val) {
        return Err(anyhow!("Access token Anycubic scaduto (10001)"));
    }
    let code = val.get("code").and_then(|c| c.as_i64()).unwrap_or(1);
    if code != 1 && code != 0 && code != 200 {
        let msg = val
            .get("msg")
            .or_else(|| val.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("Errore autenticazione Anycubic");
        return Err(anyhow!("{msg} (code {code})"));
    }

    let data = val.get("data").unwrap_or(val);
    let token = data
        .get("token")
        .or_else(|| data.get("xx_token"))
        .or_else(|| data.get("XX-Token"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Campo token assente nella risposta loginWithAccessToken"))?;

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

            let mut ace_slots = Vec::new();
            if let Some(multi) = item
                .get("multi_color_box")
                .or_else(|| item.get("ace_slots"))
                .and_then(|v| v.as_array())
            {
                for box_item in multi {
                    if let Some(slots) = box_item.get("slots").and_then(|s| s.as_array()) {
                        for (idx, sl) in slots.iter().enumerate() {
                            let mat = extract_string(sl, &["material", "filament_type"])
                                .unwrap_or_else(|| "Filamento".to_string());
                            ace_slots.push(format!("Slot {}: {}", idx + 1, mat));
                        }
                    }
                }
            }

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

pub fn apply_cloud_status_payload(
    t: &mut PrinterTelemetry,
    val: &Value,
    target_printer_id: Option<&str>,
) -> bool {
    let data = val.get("data").unwrap_or(val);

    // If response is an array (e.g. /work/printer/printersStatus), find matching printer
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

    let project_obj = record
        .get("project")
        .or_else(|| record.get("current_print"))
        .unwrap_or(record);

    let mut changed = false;

    if let Some(status_val) = project_obj
        .get("print_status")
        .or_else(|| record.get("print_status"))
        .or_else(|| record.get("status"))
        .or_else(|| record.get("state"))
    {
        if let Some(mapped) = map_cloud_state(status_val) {
            if mapped != t.state {
                t.state = mapped;
                changed = true;
            }
        }
    }

    if let Some(fname) = extract_string(
        project_obj,
        &["filename", "gcode_name", "task_name", "name", "file_name"],
    ) {
        if t.filename.as_deref() != Some(fname.as_str()) {
            t.filename = Some(fname);
            changed = true;
        }
    }

    if let Some(pid) = extract_string(
        project_obj,
        &["task_id", "project_id", "print_id", "id"],
    ) {
        // Avoid setting printer id as project id if we fell back to record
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

    if let Some(grams) = extract_f64(
        project_obj,
        &["used_grams", "filament_used_g", "material_used", "supplies_usage"],
    ) {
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
            let used_grams =
                extract_f64(item, &["used_grams", "filament_used_g", "supplies_usage"]).unwrap_or(0.0);

            Some(CloudProjectRecord {
                project_id,
                filename,
                state,
                current_layer,
                total_layers,
                used_grams,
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
    if let Some(g) = extract_f64(data, &["used_grams", "filament_used_g", "supplies_usage"]) {
        proj.used_grams = g;
    }
    if let Some(st) = data
        .get("print_status")
        .or_else(|| data.get("status"))
        .and_then(map_cloud_state)
    {
        proj.state = st;
    }
}

fn map_cloud_state(v: &Value) -> Option<PrinterState> {
    match v {
        Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "printing" | "running" | "heating" | "busy" | "1" => Some(PrinterState::Printing),
            "paused" | "pause" | "pausing" | "2" => Some(PrinterState::Paused),
            "finished" | "completed" | "done" | "complete" | "3" => Some(PrinterState::Completed),
            "cancelled" | "canceled" | "stopped" | "stop" | "aborted" | "4" => {
                Some(PrinterState::Cancelled)
            }
            "idle" | "free" | "ready" | "standby" | "0" => Some(PrinterState::Idle),
            _ => None,
        },
        Value::Number(n) => match n.as_i64()? {
            1 => Some(PrinterState::Printing),
            2 => Some(PrinterState::Paused),
            3 => Some(PrinterState::Completed),
            4 => Some(PrinterState::Cancelled),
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
    fn parses_get_printers_and_ace_slots() {
        let json = serde_json::json!({
            "code": 1,
            "data": [
                {
                    "id": "k3-9988",
                    "name": "Kobra 3 Casa",
                    "machine_name": "Anycubic Kobra 3",
                    "device_status": 1,
                    "multi_color_box": [
                        {
                            "slots": [
                                {"material": "PLA+"},
                                {"material": "PETG"}
                            ]
                        }
                    ]
                }
            ]
        });

        let printers = parse_printers_list(&json);
        assert_eq!(printers.len(), 1);
        assert_eq!(printers[0].id, "k3-9988");
        assert_eq!(printers[0].name, "Kobra 3 Casa");
        assert!(printers[0].online);
        assert_eq!(printers[0].ace_slots.len(), 2);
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
                    "supplies_usage": 14.2
                }
            }
        });
        assert!(apply_cloud_status_payload(&mut t, &printing, Some("k3-9988")));
        assert_eq!(t.state, PrinterState::Printing);
        assert_eq!(t.cloud_project_id.as_deref(), Some("proj-555"));
        assert_eq!(t.current_layer, 37);
        assert_eq!(t.total_layers, 100);
        assert_eq!(t.filename.as_deref(), Some("supporto_ace.gcode"));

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
}
