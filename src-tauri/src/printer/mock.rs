use super::{BoxFuture, PrinterClient, PrinterState, PrinterTelemetry};
use crate::core::gcode_parser::GcodeFilamentMap;
use anyhow::Result;
use chrono::Utc;
use std::sync::Arc;
use tokio::sync::{watch, Mutex};
use tokio::time::Duration;

#[derive(Debug, Clone)]
pub struct MockController {
    inner: Arc<Mutex<MockInner>>,
    telemetry_tx: watch::Sender<PrinterTelemetry>,
}

#[derive(Debug)]
struct MockInner {
    auto_advance_ms: Option<u64>,
    active_map: Option<GcodeFilamentMap>,
}

impl MockController {
    pub fn new(telemetry_tx: watch::Sender<PrinterTelemetry>) -> Self {
        Self {
            inner: Arc::new(Mutex::new(MockInner {
                auto_advance_ms: None,
                active_map: None,
            })),
            telemetry_tx,
        }
    }

    pub async fn start_print(
        &self,
        filename: String,
        total_layers: u32,
        map: Option<GcodeFilamentMap>,
        auto_advance_ms: Option<u64>,
    ) {
        let mut guard = self.inner.lock().await;
        guard.active_map = map;
        guard.auto_advance_ms = auto_advance_ms;
        drop(guard);

        let mut t = self.telemetry_tx.borrow().clone();
        t.state = PrinterState::Printing;
        t.filename = Some(filename);
        t.current_layer = 1.min(total_layers);
        t.total_layers = total_layers.max(1);
        t.progress_pct = if total_layers > 0 {
            (t.current_layer as f64 / total_layers as f64) * 100.0
        } else {
            0.0
        };
        t.active_slot = 0;
        t.estimated_grams = self.grams_for_layer(t.current_layer).await;
        t.nozzle_temp_c = Some(215.0);
        t.bed_temp_c = Some(60.0);
        t.printer_name = "Anycubic Kobra 3 (Demo)".to_string();
        t.is_mock = true;
        t.token_expired = false;
        t.last_error = None;
        t.updated_at = Utc::now();
        let _ = self.telemetry_tx.send(t);
    }

    pub async fn set_layer(&self, layer: u32) {
        let mut t = self.telemetry_tx.borrow().clone();
        if !t.state.is_active_job() {
            return;
        }
        let clamped = layer.min(t.total_layers.max(1));
        t.current_layer = clamped;
        t.progress_pct = (clamped as f64 / t.total_layers.max(1) as f64) * 100.0;
        t.estimated_grams = self.grams_for_layer(clamped).await;
        t.updated_at = Utc::now();
        let _ = self.telemetry_tx.send(t);
    }

    pub async fn step_layers(&self, delta: u32) {
        let current = self.telemetry_tx.borrow().current_layer;
        let total = self.telemetry_tx.borrow().total_layers;
        let next = (current + delta).min(total);
        if next >= total && total > 0 {
            self.complete().await;
        } else {
            self.set_layer(next).await;
        }
    }

    pub async fn pause(&self) {
        let mut t = self.telemetry_tx.borrow().clone();
        if t.state == PrinterState::Printing {
            t.state = PrinterState::Paused;
            t.updated_at = Utc::now();
            let _ = self.telemetry_tx.send(t);
        }
    }

    pub async fn resume(&self) {
        let mut t = self.telemetry_tx.borrow().clone();
        if t.state == PrinterState::Paused {
            t.state = PrinterState::Printing;
            t.updated_at = Utc::now();
            let _ = self.telemetry_tx.send(t);
        }
    }

    pub async fn complete(&self) {
        let mut guard = self.inner.lock().await;
        guard.auto_advance_ms = None;
        drop(guard);

        let mut t = self.telemetry_tx.borrow().clone();
        t.state = PrinterState::Completed;
        t.current_layer = t.total_layers;
        t.progress_pct = 100.0;
        t.estimated_grams = self.grams_for_layer(t.total_layers).await;
        t.updated_at = Utc::now();
        let _ = self.telemetry_tx.send(t);
    }

    pub async fn cancel_at_current_layer(&self) {
        let mut guard = self.inner.lock().await;
        guard.auto_advance_ms = None;
        drop(guard);

        let mut t = self.telemetry_tx.borrow().clone();
        t.state = PrinterState::Cancelled;
        t.estimated_grams = self.grams_for_layer(t.current_layer).await;
        t.updated_at = Utc::now();
        let _ = self.telemetry_tx.send(t);
    }

    pub async fn reset_idle(&self) {
        let mut guard = self.inner.lock().await;
        guard.auto_advance_ms = None;
        drop(guard);

        let t = PrinterTelemetry {
            state: PrinterState::Idle,
            printer_name: "Anycubic Kobra 3 (Demo)".to_string(),
            is_mock: true,
            nozzle_temp_c: Some(26.0),
            bed_temp_c: Some(24.0),
            updated_at: Utc::now(),
            ..Default::default()
        };
        let _ = self.telemetry_tx.send(t);
    }

    async fn grams_for_layer(&self, layer: u32) -> f64 {
        let guard = self.inner.lock().await;
        if let Some(map) = &guard.active_map {
            map.grams_at_layer(layer).values().sum()
        } else {
            (layer as f64) * 0.45
        }
    }
}

pub struct MockPrinterClient {
    controller: MockController,
}

impl MockPrinterClient {
    pub fn new(controller: MockController) -> Self {
        Self { controller }
    }
}

impl PrinterClient for MockPrinterClient {
    fn name(&self) -> &str {
        "MockPrinterClient"
    }

    fn run_monitor(
        &self,
        telemetry_tx: watch::Sender<PrinterTelemetry>,
        mut shutdown_rx: watch::Receiver<bool>,
    ) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            // Initialize Idle mock state if disconnected
            if telemetry_tx.borrow().state == PrinterState::Disconnected {
                self.controller.reset_idle().await;
            }

            loop {
                let tick_ms = {
                    let guard = self.controller.inner.lock().await;
                    guard.auto_advance_ms
                };

                let sleep_ms = tick_ms.unwrap_or(1000);
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(sleep_ms)) => {
                        if tick_ms.is_some() && telemetry_tx.borrow().state == PrinterState::Printing {
                            self.controller.step_layers(1).await;
                        }
                    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::gcode_parser::parse_gcode_reader;
    use crate::core::spool_engine::{
        compute_usage_deductions, PrintAssignment, PrintLogStatus, Spool, SpoolQuota,
    };
    use std::io::Cursor;
    use uuid::Uuid;

    #[tokio::test]
    async fn mock_cancel_at_layer_produces_exact_non_percentage_grams() {
        let gcode = r#"
; total layer number: 4
; filament used [g] = 40.0
M83
T0
;LAYER_CHANGE
G1 E100.0
;LAYER_CHANGE
G1 E100.0
;LAYER_CHANGE
G1 E100.0
;LAYER_CHANGE
G1 E700.0
"#;
        let map = parse_gcode_reader(Cursor::new(gcode), "asym.gcode".to_string()).unwrap();

        let (tx, _rx) = watch::channel(PrinterTelemetry::default());
        let controller = MockController::new(tx.clone());
        controller
            .start_print("asym.gcode".to_string(), 4, Some(map.clone()), None)
            .await;
        controller.set_layer(2).await;
        controller.cancel_at_current_layer().await;

        let snap = tx.borrow().clone();
        assert_eq!(snap.state, PrinterState::Cancelled);
        assert_eq!(snap.current_layer, 2);
        // Layer 2 extruded 200/1000 = 20% of 40g = 8.0g (even though layer progress is 50%!)
        assert!((snap.estimated_grams - 8.0).abs() < 1e-3);

        let user_a = Uuid::new_v4();
        let spool_id = Uuid::new_v4();
        let spool = Spool {
            id: spool_id,
            group_id: Uuid::new_v4(),
            name: "PETG Rosso".to_string(),
            material: "PETG".to_string(),
            color_hex: "#EF4444".to_string(),
            initial_total_grams: 1000.0,
            ace_slot: Some(1),
            last_ace_slot: Some(1),
            ace_sku: None,
            source: "manual".to_string(),
            low_threshold_grams: 50.0,
            archived: false,
            needs_setup: false,
            partner_reserved_remaining: Some(0.0),
            cost_eur: None,
            updated_at: Utc::now(),
            quotas: vec![SpoolQuota {
                id: Uuid::new_v4(),
                spool_id,
                user_id: user_a,
                display_name: "Marco".to_string(),
                initial_grams: 500.0,
                remaining_grams: 500.0,
                updated_at: Utc::now(),
            }],
        };

        let plans = compute_usage_deductions(
            Some(&map),
            &[spool],
            PrintLogStatus::Cancelled,
            Some(snap.current_layer),
            snap.estimated_grams,
            snap.active_slot,
            PrintAssignment::SelfUser,
            user_a,
            None,
        );
        assert_eq!(plans[0].actual_grams, 8.0);
        assert_eq!(plans[0].saved_grams, 32.0);
    }
}
