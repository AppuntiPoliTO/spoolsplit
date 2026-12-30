use super::{BoxFuture, PrinterClient, PrinterState, PrinterTelemetry};
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use reqwest::Client;
use rumqttc::tokio_rustls::rustls;
use rumqttc::{AsyncClient, Event, MqttOptions, Packet, QoS, TlsConfiguration, Transport};
use serde::Deserialize;
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, RwLock};
use tracing::{debug, info, warn};

const HANDSHAKE_PORT: u16 = 18910;
const DEFAULT_MQTT_PORT: u16 = 9883;
const MAX_TRACE_ENTRIES: usize = 80;

#[derive(Debug, Clone)]
pub struct KobraLanClient {
    pub ip: String,
    pub allow_self_signed_tls: bool,
    pub trace_enabled: Arc<AtomicBool>,
    pub trace_buffer: Arc<RwLock<VecDeque<String>>>,
}

#[derive(Debug, Clone, Deserialize)]
struct HandshakeInfo {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub mqtt_port: Option<u16>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub token: Option<String>,
}

#[derive(Debug, Clone)]
struct BrokerCredentials {
    device_id: String,
    printer_name: String,
    mqtt_port: u16,
    username: String,
    password: String,
}

impl KobraLanClient {
    pub fn new(
        ip: String,
        allow_self_signed_tls: bool,
        trace_enabled: Arc<AtomicBool>,
        trace_buffer: Arc<RwLock<VecDeque<String>>>,
    ) -> Self {
        Self {
            ip,
            allow_self_signed_tls,
            trace_enabled,
            trace_buffer,
        }
    }

    pub async fn test_handshake(&self) -> Result<String> {
        let creds = self.perform_handshake().await?;
        Ok(format!(
            "Handshake OK con {} (device_id: {}, MQTT TLS :{:?})",
            creds.printer_name, creds.device_id, creds.mqtt_port
        ))
    }

    async fn perform_handshake(&self) -> Result<BrokerCredentials> {
        if self.ip.trim().is_empty() {
            return Err(anyhow!("Indirizzo IP della Kobra 3 non configurato"));
        }

        let http = Client::builder()
            .timeout(Duration::from_secs(4))
            .connect_timeout(Duration::from_secs(3))
            .build()
            .context("Errore inizializzazione client HTTP LAN")?;

        let info_url = format!("http://{}:{}/info", self.ip.trim(), HANDSHAKE_PORT);
        let ctrl_url = format!("http://{}:{}/ctrl", self.ip.trim(), HANDSHAKE_PORT);

        let info_res = http.get(&info_url).send().await;
        let mut parsed: Option<HandshakeInfo> = None;

        if let Ok(resp) = info_res {
            if resp.status().is_success() {
                if let Ok(text) = resp.text().await {
                    if let Ok(info) = serde_json::from_str::<HandshakeInfo>(&text) {
                        parsed = Some(info);
                    }
                }
            }
        }

        // Also query /ctrl to obtain/verify LAN MQTT broker token/credentials
        let ctrl_res = http
            .post(&ctrl_url)
            .json(&serde_json::json!({
                "type": "lan_connect",
                "action": "info"
            }))
            .send()
            .await;

        if let Ok(resp) = ctrl_res {
            if resp.status().is_success() {
                if let Ok(text) = resp.text().await {
                    if let Ok(ctrl_info) = serde_json::from_str::<HandshakeInfo>(&text) {
                        parsed = Some(merge_handshake(parsed, ctrl_info));
                    }
                }
            }
        }

        let info = parsed.ok_or_else(|| {
            anyhow!(
                "Stampante Kobra 3 non raggiungibile su {}:{} (verifica IP e LAN Mode attivo)",
                self.ip.trim(),
                HANDSHAKE_PORT
            )
        })?;

        let device_id = info
            .device_id
            .or(info.id)
            .unwrap_or_else(|| "kobra3-lan".to_string());
        let printer_name = info
            .name
            .or(info.model)
            .unwrap_or_else(|| "Anycubic Kobra 3".to_string());
        let mqtt_port = info.mqtt_port.unwrap_or(DEFAULT_MQTT_PORT);
        let username = info.username.unwrap_or_else(|| device_id.clone());
        let password = info.password.or(info.token).unwrap_or_default();

        Ok(BrokerCredentials {
            device_id,
            printer_name,
            mqtt_port,
            username,
            password,
        })
    }

    async fn push_trace(&self, topic: &str, payload: &Value) {
        if !self.trace_enabled.load(Ordering::Relaxed) {
            return;
        }
        let redacted = redact_secrets(payload);
        let line = format!(
            "[{}] {} -> {}",
            Utc::now().format("%H:%M:%S"),
            topic,
            redacted
        );
        let mut buf = self.trace_buffer.write().await;
        if buf.len() >= MAX_TRACE_ENTRIES {
            buf.pop_front();
        }
        buf.push_back(line);
    }
}

impl PrinterClient for KobraLanClient {
    fn name(&self) -> &str {
        "KobraLanClient"
    }

    fn run_monitor(
        &self,
        telemetry_tx: watch::Sender<PrinterTelemetry>,
        mut shutdown_rx: watch::Receiver<bool>,
    ) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            let mut backoff_secs = 2u64;

            loop {
                if *shutdown_rx.borrow() {
                    return Ok(());
                }

                match self.perform_handshake().await {
                    Ok(creds) => {
                        backoff_secs = 2;
                        info!(
                            "Connesso handshake Kobra 3 '{}' su {}:{}",
                            creds.printer_name, self.ip, creds.mqtt_port
                        );

                        let mut current = telemetry_tx.borrow().clone();
                        current.printer_name = creds.printer_name.clone();
                        current.is_mock = false;
                        current.last_error = None;
                        if current.state == PrinterState::Disconnected {
                            current.state = PrinterState::Idle;
                        }
                        current.updated_at = Utc::now();
                        let _ = telemetry_tx.send(current);

                        if let Err(err) = self
                            .run_mqtt_session(&creds, &telemetry_tx, &mut shutdown_rx)
                            .await
                        {
                            warn!("Sessione MQTT Kobra 3 interrotta: {err}");
                            let mut t = telemetry_tx.borrow().clone();
                            t.last_error = Some(err.to_string());
                            t.updated_at = Utc::now();
                            let _ = telemetry_tx.send(t);
                        }
                    }
                    Err(err) => {
                        debug!("Handshake Kobra 3 fallito: {err}");
                        let mut t = telemetry_tx.borrow().clone();
                        t.state = PrinterState::Disconnected;
                        t.is_mock = false;
                        t.last_error = Some(err.to_string());
                        t.updated_at = Utc::now();
                        let _ = telemetry_tx.send(t);
                    }
                }

                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            return Ok(());
                        }
                    }
                }
                backoff_secs = (backoff_secs * 2).min(20);
            }
        })
    }
}

impl KobraLanClient {
    async fn run_mqtt_session(
        &self,
        creds: &BrokerCredentials,
        telemetry_tx: &watch::Sender<PrinterTelemetry>,
        shutdown_rx: &mut watch::Receiver<bool>,
    ) -> Result<()> {
        let client_id = format!("spoolsplit-{}", uuid::Uuid::new_v4());
        let mut mqtt_opts = MqttOptions::new(client_id, self.ip.trim(), creds.mqtt_port);
        mqtt_opts.set_keep_alive(Duration::from_secs(15));
        if !creds.username.is_empty() || !creds.password.is_empty() {
            mqtt_opts.set_credentials(&creds.username, &creds.password);
        }

        let tls_config = build_tls_config(self.allow_self_signed_tls)?;
        mqtt_opts.set_transport(Transport::tls_with_config(TlsConfiguration::Rustls(
            Arc::new(tls_config),
        )));

        let (client, mut eventloop) = AsyncClient::new(mqtt_opts, 32);

        // Subscribe to Anycubic Kobra 3 LAN status/report topics
        let report_topic = "anycubic/printer/+/+/report".to_string();
        let wildcard_topic = "anycubic/printer/#".to_string();
        client
            .subscribe(report_topic, QoS::AtMostOnce)
            .await
            .context("Sottoscrizione MQTT report fallita")?;
        let _ = client.subscribe(wildcard_topic, QoS::AtMostOnce).await;

        // Request an initial status snapshot
        let query_topic = format!("anycubic/printer/kobra3/{}/status/get", creds.device_id);
        let _ = client
            .publish(
                query_topic,
                QoS::AtMostOnce,
                false,
                br#"{"type":"status","action":"query"}"#.to_vec(),
            )
            .await;

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        let _ = client.disconnect().await;
                        return Ok(());
                    }
                }
                event = eventloop.poll() => {
                    match event {
                        Ok(Event::Incoming(Packet::Publish(publish))) => {
                            if let Ok(json) = serde_json::from_slice::<Value>(&publish.payload) {
                                self.push_trace(&publish.topic, &json).await;
                                let mut next = telemetry_tx.borrow().clone();
                                if apply_kobra_telemetry(&mut next, &json) {
                                    next.updated_at = Utc::now();
                                    let _ = telemetry_tx.send(next);
                                }
                            }
                        }
                        Ok(_) => {}
                        Err(err) => {
                            return Err(anyhow!("Errore eventloop MQTT: {err}"));
                        }
                    }
                }
            }
        }
    }
}

fn merge_handshake(prev: Option<HandshakeInfo>, next: HandshakeInfo) -> HandshakeInfo {
    match prev {
        None => next,
        Some(p) => HandshakeInfo {
            id: next.id.or(p.id),
            device_id: next.device_id.or(p.device_id),
            name: next.name.or(p.name),
            model: next.model.or(p.model),
            mqtt_port: next.mqtt_port.or(p.mqtt_port),
            username: next.username.or(p.username),
            password: next.password.or(p.password),
            token: next.token.or(p.token),
        },
    }
}

fn build_tls_config(allow_self_signed: bool) -> Result<rustls::ClientConfig> {
    if allow_self_signed {
        let cfg = rustls::ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AcceptSelfSignedLanCert))
            .with_no_client_auth();
        Ok(cfg)
    } else {
        let root_store = rustls::RootCertStore::empty();
        let cfg = rustls::ClientConfig::builder()
            .with_root_certificates(root_store)
            .with_no_client_auth();
        Ok(cfg)
    }
}

#[derive(Debug)]
struct AcceptSelfSignedLanCert;

impl rustls::client::danger::ServerCertVerifier for AcceptSelfSignedLanCert {
    fn verify_server_cert(
        &self,
        _end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> std::result::Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &rustls::pki_types::CertificateDer<'_>,
        _dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        Ok(rustls::client::danger::HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        vec![
            rustls::SignatureScheme::RSA_PKCS1_SHA256,
            rustls::SignatureScheme::ECDSA_NISTP256_SHA256,
            rustls::SignatureScheme::RSA_PKCS1_SHA384,
            rustls::SignatureScheme::ECDSA_NISTP384_SHA384,
            rustls::SignatureScheme::RSA_PSS_SHA256,
            rustls::SignatureScheme::RSA_PSS_SHA384,
            rustls::SignatureScheme::RSA_PSS_SHA512,
            rustls::SignatureScheme::ED25519,
        ]
    }
}

/// Parses telemetry defensively across Anycubic Kobra 3 firmware JSON payload variations.
pub fn apply_kobra_telemetry(t: &mut PrinterTelemetry, payload: &Value) -> bool {
    let mut changed = false;
    let data = payload.get("data").unwrap_or(payload);

    if let Some(state_str) = data
        .get("state")
        .or_else(|| data.get("print_status"))
        .or_else(|| data.get("status"))
        .and_then(|v| v.as_str())
    {
        let mapped = match state_str.to_ascii_lowercase().as_str() {
            "printing" | "running" | "heating" | "busy" => PrinterState::Printing,
            "paused" | "pause" | "pausing" => PrinterState::Paused,
            "finished" | "completed" | "done" | "complete" => PrinterState::Completed,
            "cancelled" | "canceled" | "stopped" | "stop" | "aborted" => PrinterState::Cancelled,
            "idle" | "ready" | "free" | "standby" => PrinterState::Idle,
            _ => t.state,
        };
        if mapped != t.state {
            t.state = mapped;
            changed = true;
        }
    }

    if let Some(fname) = data
        .get("filename")
        .or_else(|| data.get("file"))
        .or_else(|| data.get("gcode_name"))
        .and_then(|v| v.as_str())
    {
        if !fname.is_empty() && t.filename.as_deref() != Some(fname) {
            t.filename = Some(fname.to_string());
            changed = true;
        }
    }

    if let Some(layer) = data
        .get("curr_layer")
        .or_else(|| data.get("current_layer"))
        .or_else(|| data.get("layer"))
        .and_then(|v| v.as_u64())
    {
        let l = layer as u32;
        if l != t.current_layer {
            t.current_layer = l;
            changed = true;
        }
    }

    if let Some(total) = data
        .get("total_layers")
        .or_else(|| data.get("total_layer"))
        .and_then(|v| v.as_u64())
    {
        let tot = total as u32;
        if tot != t.total_layers {
            t.total_layers = tot;
            changed = true;
        }
    }

    if let Some(pct) = data
        .get("progress")
        .or_else(|| data.get("percent"))
        .and_then(|v| v.as_f64())
    {
        let normalized = pct.clamp(0.0, 100.0);
        if (normalized - t.progress_pct).abs() > 0.01 {
            t.progress_pct = normalized;
            changed = true;
        }
    }

    if let Some(slot) = data
        .get("active_slot")
        .or_else(|| data.get("ams_slot"))
        .or_else(|| data.get("extruder"))
        .and_then(|v| v.as_u64())
    {
        let s = (slot as u8).min(3);
        if s != t.active_slot {
            t.active_slot = s;
            changed = true;
        }
    }

    if let Some(grams) = data
        .get("used_grams")
        .or_else(|| data.get("filament_used_g"))
        .and_then(|v| v.as_f64())
    {
        if (grams - t.estimated_grams).abs() > 0.01 {
            t.estimated_grams = grams;
            changed = true;
        }
    }

    if let Some(nozzle) = data
        .get("nozzle_temp")
        .or_else(|| data.get("curr_nozzle_temp"))
        .and_then(|v| v.as_f64())
    {
        t.nozzle_temp_c = Some(nozzle);
        changed = true;
    }

    if let Some(bed) = data
        .get("hotbed_temp")
        .or_else(|| data.get("curr_hotbed_temp"))
        .and_then(|v| v.as_f64())
    {
        t.bed_temp_c = Some(bed);
        changed = true;
    }

    changed
}

fn redact_secrets(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut clean = serde_json::Map::new();
            for (k, v) in map {
                let kl = k.to_ascii_lowercase();
                if kl.contains("password")
                    || kl.contains("pwd")
                    || kl.contains("secret")
                    || kl.contains("token")
                    || kl.contains("auth")
                    || kl == "key"
                {
                    clean.insert(k.clone(), Value::String("[REDACTED]".to_string()));
                } else {
                    clean.insert(k.clone(), redact_secrets(v));
                }
            }
            Value::Object(clean)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(redact_secrets).collect()),
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_credential_fields_in_trace_logs() {
        let raw = serde_json::json!({
            "type": "status",
            "token": "secret-tok",
            "nested": {
                "password": "123",
                "curr_layer": 12
            }
        });
        let clean = redact_secrets(&raw);
        assert_eq!(clean["token"], "[REDACTED]");
        assert_eq!(clean["nested"]["password"], "[REDACTED]");
        assert_eq!(clean["nested"]["curr_layer"], 12);
    }

    #[test]
    fn parses_kobra_cancelled_telemetry_payload() {
        let mut t = PrinterTelemetry::default();
        let payload = serde_json::json!({
            "data": {
                "print_status": "stopped",
                "filename": "staffa_ace.gcode",
                "curr_layer": 42,
                "total_layers": 100,
                "progress": 42.0,
                "active_slot": 1,
                "nozzle_temp": 215.0
            }
        });
        assert!(apply_kobra_telemetry(&mut t, &payload));
        assert_eq!(t.state, PrinterState::Cancelled);
        assert_eq!(t.current_layer, 42);
        assert_eq!(t.active_slot, 1);
        assert_eq!(t.filename.as_deref(), Some("staffa_ace.gcode"));
    }
}
