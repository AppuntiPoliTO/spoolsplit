pub mod anycubic_cloud;
pub mod kobra_lan;
pub mod mock;

use self::anycubic_cloud::AceSlotReading;
use anyhow::Result;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::pin::Pin;
use tokio::sync::watch;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrinterState {
    Disconnected,
    Idle,
    Printing,
    Paused,
    Completed,
    Cancelled,
}

impl PrinterState {
    pub fn is_active_job(self) -> bool {
        matches!(self, Self::Printing | Self::Paused)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrinterTelemetry {
    pub state: PrinterState,
    pub filename: Option<String>,
    #[serde(default)]
    pub cloud_project_id: Option<String>,
    pub current_layer: u32,
    pub total_layers: u32,
    pub progress_pct: f64,
    pub active_slot: u8,
    pub estimated_grams: f64,
    pub nozzle_temp_c: Option<f64>,
    pub bed_temp_c: Option<f64>,
    pub printer_name: String,
    #[serde(default)]
    pub printer_online: bool,
    #[serde(default)]
    pub ace_slots: Vec<AceSlotReading>,
    pub is_mock: bool,
    #[serde(default)]
    pub token_expired: bool,
    pub last_error: Option<String>,
    pub updated_at: DateTime<Utc>,
}

impl Default for PrinterTelemetry {
    fn default() -> Self {
        Self {
            state: PrinterState::Disconnected,
            filename: None,
            cloud_project_id: None,
            current_layer: 0,
            total_layers: 0,
            progress_pct: 0.0,
            active_slot: 0,
            estimated_grams: 0.0,
            nozzle_temp_c: None,
            bed_temp_c: None,
            printer_name: "Anycubic Kobra 3".to_string(),
            printer_online: false,
            ace_slots: Vec::new(),
            is_mock: false,
            token_expired: false,
            last_error: None,
            updated_at: Utc::now(),
        }
    }
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait PrinterClient: Send + Sync {
    fn name(&self) -> &str;
    fn run_monitor(
        &self,
        telemetry_tx: watch::Sender<PrinterTelemetry>,
        shutdown_rx: watch::Receiver<bool>,
    ) -> BoxFuture<'_, Result<()>>;
}
