use crate::core::crypto::{AnycubicTokenSecret, CredentialStore, GroupCipher};
use crate::core::gcode_parser::GcodeFilamentMap;
use crate::core::spool_engine::{
    check_low_quota_alerts, compute_usage_deductions, default_split_quotas, evaluate_pre_print,
    reconcile_ace_slots, AceSyncAction, LowQuotaAlert, PrePrintWarning, PrintAssignment,
    PrintLogPayload, PrintLogStatus, Spool, DEFAULT_ACE_SPOOL_GRAMS, DEFAULT_LOW_THRESHOLD_GRAMS,
};
use crate::lifecycle::ipc_server::data_dir;
use crate::lifecycle::slicer_watcher::{discover_slicer_path, notify_smart_exit_ready};
use crate::lifecycle::tray::update_tray_tooltip;
use crate::printer::anycubic_cloud::{
    AceSlotReading, AnycubicCloudClient, AnycubicPrinterSummary, TokenRefreshCallback,
};
use crate::printer::mock::{MockController, MockPrinterClient};
use crate::printer::{PrinterClient, PrinterState, PrinterTelemetry};
use crate::supabase_sync::client::{
    ActivePrintClaim, AuthSession, EncryptedLogRow, GroupMemberRecord, GroupRecord,
    RecordUsageRpcPayload, SupabaseClient, DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    DEFAULT_SUPABASE_URL,
};
use crate::supabase_sync::offline_queue::OfflineQueue;
use anyhow::{anyhow, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::{watch, Notify, RwLock};
use tracing::{error, info, warn};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub kobra_ip: String,
    pub allow_self_signed_tls: bool,
    pub use_mock_printer: bool,
    pub slicer_path: String,
    pub default_low_threshold_grams: f64,
    pub sync_lifecycle_with_slicer: bool,
    pub active_group_id: Option<Uuid>,
    pub supabase_url: String,
    pub supabase_publishable_key: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            kobra_ip: String::new(),
            allow_self_signed_tls: true,
            use_mock_printer: false,
            slicer_path: discover_slicer_path()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default(),
            default_low_threshold_grams: DEFAULT_LOW_THRESHOLD_GRAMS,
            sync_lifecycle_with_slicer: false,
            active_group_id: None,
            supabase_url: DEFAULT_SUPABASE_URL.to_string(),
            supabase_publishable_key: DEFAULT_SUPABASE_PUBLISHABLE_KEY.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecryptedLogEntry {
    pub id: Uuid,
    pub spool_id: Uuid,
    pub spool_name: String,
    pub user_id: Uuid,
    pub user_display_name: String,
    pub status: String,
    pub grams_deducted: f64,
    pub created_at: DateTime<Utc>,
    pub payload: Option<PrintLogPayload>,
    pub decrypt_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapSnapshot {
    pub settings: AppSettings,
    pub session_email: Option<String>,
    pub session_user_id: Option<Uuid>,
    pub groups: Vec<GroupRecord>,
    pub active_group: Option<GroupRecord>,
    pub group_members: Vec<GroupMemberRecord>,
    pub is_unlocked: bool,
    pub anycubic_token_configured: bool,
    pub anycubic_token_updated_at: Option<DateTime<Utc>>,
    pub anycubic_token_expired: bool,
    pub selected_printer_id: Option<String>,
    pub cloud_printers: Vec<AnycubicPrinterSummary>,
    pub active_print_claim: Option<ActivePrintClaim>,
    pub spools: Vec<Spool>,
    pub logs: Vec<DecryptedLogEntry>,
    pub telemetry: PrinterTelemetry,
    pub active_gcode_map: Option<GcodeFilamentMap>,
    pub print_assignment: PrintAssignment,
    pub pre_print_warnings: Vec<PrePrintWarning>,
    pub low_quota_alerts: Vec<LowQuotaAlert>,
    pub pending_sync_count: usize,
    pub pending_exit_after_print: bool,
    pub hook_command: String,
}

pub struct AppState {
    pub settings: RwLock<AppSettings>,
    pub session: RwLock<Option<AuthSession>>,
    pub groups: RwLock<Vec<GroupRecord>>,
    pub active_group: RwLock<Option<GroupRecord>>,
    pub group_members: RwLock<Vec<GroupMemberRecord>>,
    pub cipher: RwLock<Option<GroupCipher>>,
    pub anycubic_token: RwLock<Option<AnycubicTokenSecret>>,
    pub cloud_printers: RwLock<Vec<AnycubicPrinterSummary>>,
    pub active_print_claim: RwLock<Option<ActivePrintClaim>>,
    pub spools: RwLock<Vec<Spool>>,
    pub logs: RwLock<Vec<DecryptedLogEntry>>,
    pub active_gcode_map: RwLock<Option<GcodeFilamentMap>>,
    pub print_assignment: RwLock<PrintAssignment>,
    pub pre_print_warnings: RwLock<Vec<PrePrintWarning>>,
    pub telemetry_tx: watch::Sender<PrinterTelemetry>,
    pub telemetry_rx: watch::Receiver<PrinterTelemetry>,
    pub mock_controller: MockController,
    pub supabase: RwLock<SupabaseClient>,
    pub offline_queue: OfflineQueue,
    pub trace_enabled: Arc<AtomicBool>,
    pub trace_buffer: Arc<RwLock<VecDeque<String>>>,
    pub linked_slicer_pid: Option<u32>,
    pub printer_task_shutdown: RwLock<Option<watch::Sender<bool>>>,
    pub sync_notify: Arc<Notify>,
    pub pending_exit_after_print: AtomicBool,
    pub recorded_job_signature: RwLock<Option<String>>,
    pub app_handle_slot: RwLock<Option<AppHandle>>,
    pub last_live_telemetry_push: RwLock<Option<(std::time::Instant, PrinterState)>>,
    pub last_ace_snapshot: RwLock<Option<(String, bool, Vec<AceSlotReading>)>>,
}

impl AppState {
    pub fn init(linked_slicer_pid: Option<u32>) -> Result<Self> {
        let mut settings = load_settings_from_disk();
        if settings.slicer_path.trim().is_empty() {
            if let Some(p) = discover_slicer_path() {
                settings.slicer_path = p.to_string_lossy().to_string();
            }
        }

        let supabase = SupabaseClient::new(
            Some(settings.supabase_url.clone()),
            Some(settings.supabase_publishable_key.clone()),
        )?;
        let offline_queue = OfflineQueue::open_default()?;
        let (telemetry_tx, telemetry_rx) = watch::channel(PrinterTelemetry::default());
        let mock_controller = MockController::new(telemetry_tx.clone());
        let cached_anycubic = CredentialStore::load_anycubic_token_json()
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<AnycubicTokenSecret>(&raw).ok());

        Ok(Self {
            settings: RwLock::new(settings),
            session: RwLock::new(None),
            groups: RwLock::new(Vec::new()),
            active_group: RwLock::new(None),
            group_members: RwLock::new(Vec::new()),
            cipher: RwLock::new(None),
            anycubic_token: RwLock::new(cached_anycubic),
            cloud_printers: RwLock::new(Vec::new()),
            active_print_claim: RwLock::new(None),
            spools: RwLock::new(Vec::new()),
            logs: RwLock::new(Vec::new()),
            active_gcode_map: RwLock::new(None),
            print_assignment: RwLock::new(PrintAssignment::SelfUser),
            pre_print_warnings: RwLock::new(Vec::new()),
            telemetry_tx,
            telemetry_rx,
            mock_controller,
            supabase: RwLock::new(supabase),
            offline_queue,
            trace_enabled: Arc::new(AtomicBool::new(false)),
            trace_buffer: Arc::new(RwLock::new(VecDeque::with_capacity(80))),
            linked_slicer_pid,
            printer_task_shutdown: RwLock::new(None),
            sync_notify: Arc::new(Notify::new()),
            pending_exit_after_print: AtomicBool::new(false),
            recorded_job_signature: RwLock::new(None),
            app_handle_slot: RwLock::new(None),
            last_live_telemetry_push: RwLock::new(None),
            last_ace_snapshot: RwLock::new(None),
        })
    }

    pub async fn restore_saved_session(&self) {
        if let Ok(Some(json)) = CredentialStore::load_session_json() {
            if let Ok(sess) = serde_json::from_str::<AuthSession>(&json) {
                *self.session.write().await = Some(sess.clone());
                let supa = self.supabase.read().await.clone();
                supa.set_session(Some(sess)).await;
                if let Ok(valid) = supa.ensure_valid_jwt().await {
                    *self.session.write().await = Some(valid.clone());
                    if let Ok(serialized) = serde_json::to_string(&valid) {
                        let _ = CredentialStore::save_session_json(&serialized);
                    }
                    let _ = self.refresh_groups_and_cache().await;
                }
            }
        }
    }

    pub async fn persist_settings(&self) -> Result<()> {
        let settings = self.settings.read().await.clone();
        let dir = data_dir();
        std::fs::create_dir_all(&dir)?;
        let path = dir.join("settings.json");
        std::fs::write(path, serde_json::to_string_pretty(&settings)?)?;
        Ok(())
    }

    pub async fn build_cloud_client(&self) -> Result<AnycubicCloudClient> {
        let token_secret = self.anycubic_token.read().await.clone();
        let selected_printer_id = self
            .active_group
            .read()
            .await
            .as_ref()
            .and_then(|g| g.selected_printer_id.clone());
        let app_opt = self.app_handle_slot.read().await.clone();

        let callback: Option<TokenRefreshCallback> = app_opt.map(|app| {
            Arc::new(move |refreshed: AnycubicTokenSecret| {
                let h = app.clone();
                Box::pin(async move {
                    let st = h.state::<AppState>();
                    *st.anycubic_token.write().await = Some(refreshed.clone());
                    if let Ok(json) = serde_json::to_string(&refreshed) {
                        let _ = CredentialStore::save_anycubic_token_json(&json);
                    }
                    let group_opt = st.active_group.read().await.clone();
                    let cipher_opt = st.cipher.read().await.clone();
                    if let (Some(group), Some(cipher)) = (group_opt, cipher_opt) {
                        let aad = format!("{}:anycubic_token", group.id);
                        if let Ok(blob) = cipher.encrypt_json(&refreshed, aad.as_bytes()) {
                            let supa = st.supabase.read().await.clone();
                            if let Ok(updated_group) = supa
                                .upsert_group_anycubic_token(
                                    group.id,
                                    Some(&blob.ciphertext_b64),
                                    Some(&blob.nonce_b64),
                                    group.selected_printer_id.as_deref(),
                                )
                                .await
                            {
                                *st.active_group.write().await = Some(updated_group);
                            }
                        }
                    }
                }) as std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
            }) as TokenRefreshCallback
        });

        AnycubicCloudClient::new(token_secret, selected_printer_id, callback)
    }

    pub async fn restart_printer_monitor(&self, app: AppHandle) {
        *self.app_handle_slot.write().await = Some(app.clone());
        if let Some(old_tx) = self.printer_task_shutdown.write().await.take() {
            let _ = old_tx.send(true);
        }

        let settings = self.settings.read().await.clone();
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        *self.printer_task_shutdown.write().await = Some(shutdown_tx);

        let telemetry_tx = self.telemetry_tx.clone();
        let mock_ctrl = self.mock_controller.clone();
        let cloud_client_res = self.build_cloud_client().await;

        tokio::spawn(async move {
            let client: Box<dyn PrinterClient> = if settings.use_mock_printer {
                Box::new(MockPrinterClient::new(mock_ctrl))
            } else {
                match cloud_client_res {
                    Ok(c) => Box::new(c),
                    Err(err) => {
                        warn!("Impossibile inizializzare AnycubicCloudClient: {err}");
                        return;
                    }
                }
            };

            if let Err(err) = client.run_monitor(telemetry_tx, shutdown_rx).await {
                warn!("Printer monitor terminato con errore: {err}");
            }
            let _ = app;
        });
    }

    pub async fn refresh_groups_and_cache(&self) -> Result<()> {
        let supa = self.supabase.read().await.clone();
        let groups = supa.fetch_user_groups().await?;
        *self.groups.write().await = groups.clone();

        let preferred_id = self.settings.read().await.active_group_id;
        let selected = preferred_id
            .and_then(|id| groups.iter().find(|g| g.id == id).cloned())
            .or_else(|| groups.first().cloned());

        if let Some(group) = selected {
            *self.active_group.write().await = Some(group.clone());
            self.settings.write().await.active_group_id = Some(group.id);
            let _ = self.persist_settings().await;

            // Load cached data immediately for offline resilience
            if let Ok(cached_spools) = self.offline_queue.load_cached_spools(group.id) {
                if !cached_spools.is_empty() {
                    *self.spools.write().await = cached_spools;
                }
            }
            if let Ok(cached_logs) = self.offline_queue.load_cached_logs(group.id) {
                if !cached_logs.is_empty() {
                    self.rebuild_decrypted_logs(&cached_logs).await;
                }
            }
            let _ = self.sync_from_remote(group.id).await;
        }
        Ok(())
    }

    pub async fn sync_from_remote(&self, group_id: Uuid) -> Result<()> {
        let supa = self.supabase.read().await.clone();

        // Refresh group metadata (includes shared E2EE Anycubic token & selected printer)
        if let Ok(groups) = supa.fetch_user_groups().await {
            *self.groups.write().await = groups.clone();
            if let Some(updated_group) = groups.into_iter().find(|g| g.id == group_id) {
                *self.active_group.write().await = Some(updated_group.clone());
                self.try_decrypt_and_apply_group_token(&updated_group).await;
            }
        }

        let members = supa.fetch_group_members(group_id).await?;
        *self.group_members.write().await = members.clone();

        let mut spools = supa.fetch_spools_with_quotas(group_id, &members).await?;

        // Apply any still-pending offline deductions locally so UI never flickers stale totals
        if let Ok(pending) = self.offline_queue.list_pending() {
            for op in pending {
                for s in &mut spools {
                    if s.id == op.payload.p_spool_id {
                        for d in &op.payload.p_deductions {
                            if let Some(q) = s.quotas.iter_mut().find(|q| q.user_id == d.user_id) {
                                q.remaining_grams -= d.grams;
                            }
                        }
                    }
                }
            }
        }

        let _ = self.offline_queue.save_cached_spools(group_id, &spools);
        *self.spools.write().await = spools;

        let encrypted_logs = supa.fetch_encrypted_logs(group_id).await?;
        let _ = self
            .offline_queue
            .save_cached_logs(group_id, &encrypted_logs);
        self.rebuild_decrypted_logs(&encrypted_logs).await;

        // Sync active_print_claim from Supabase
        if let Ok(claim_opt) = supa.fetch_active_print_claim(group_id).await {
            self.apply_remote_claim(claim_opt).await;
        }

        // Best-effort reconciliation of completed/cancelled Cloud projects missed while PC was off
        self.reconcile_recent_cloud_projects(&encrypted_logs).await;

        Ok(())
    }

    pub async fn try_decrypt_and_apply_group_token(&self, group: &GroupRecord) {
        let (Some(enc), Some(nonce)) = (
            group.encrypted_anycubic_token.as_ref(),
            group.anycubic_token_nonce.as_ref(),
        ) else {
            return;
        };
        let Some(cipher) = self.cipher.read().await.clone() else {
            return;
        };
        let aad = format!("{}:anycubic_token", group.id);
        let blob = crate::core::crypto::EncryptedBlob {
            ciphertext_b64: enc.clone(),
            nonce_b64: nonce.clone(),
        };
        if let Ok(secret) = cipher.decrypt_json::<AnycubicTokenSecret>(&blob, aad.as_bytes()) {
            let changed = self.anycubic_token.read().await.as_ref() != Some(&secret);
            if changed {
                *self.anycubic_token.write().await = Some(secret.clone());
                if let Ok(json) = serde_json::to_string(&secret) {
                    let _ = CredentialStore::save_anycubic_token_json(&json);
                }
                if let Some(app) = self.app_handle_slot.read().await.clone() {
                    if !self.settings.read().await.use_mock_printer {
                        self.restart_printer_monitor(app).await;
                    }
                }
            }
        }
    }

    async fn apply_remote_claim(&self, claim_opt: Option<ActivePrintClaim>) {
        *self.active_print_claim.write().await = claim_opt.clone();
        if let (Some(claim), Some(sess)) = (claim_opt, self.session.read().await.clone()) {
            let mapped = if claim.split_mode == "shared_50_50" {
                PrintAssignment::Split5050
            } else if claim.claimed_by_user_id == sess.user_id {
                PrintAssignment::SelfUser
            } else {
                PrintAssignment::PartnerUser
            };
            *self.print_assignment.write().await = mapped;
            let _ = self.recompute_pre_print_warnings().await;
        }
    }

    async fn reconcile_recent_cloud_projects(&self, existing_logs: &[EncryptedLogRow]) {
        if self.settings.read().await.use_mock_printer {
            return;
        }
        if self.anycubic_token.read().await.is_none() {
            return;
        }
        let Ok(client) = self.build_cloud_client().await else {
            return;
        };
        let Ok(projects) = client.fetch_recent_projects().await else {
            return;
        };

        let Some(group) = self.active_group.read().await.clone() else {
            return;
        };
        let Some(sess) = self.session.read().await.clone() else {
            return;
        };
        let Some(cipher) = self.cipher.read().await.clone() else {
            return;
        };
        let spools = self.spools.read().await.clone();
        if spools.is_empty() {
            return;
        }

        // Only reconcile the most recent finished/cancelled project if not already logged
        for proj in projects
            .into_iter()
            .filter(|p| matches!(p.state, PrinterState::Completed | PrinterState::Cancelled))
            .take(1)
        {
            if proj.used_grams <= 0.05 {
                continue;
            }
            let already_logged = existing_logs
                .iter()
                .any(|l| l.cloud_project_id.as_deref() == Some(proj.project_id.as_str()));
            if already_logged {
                continue;
            }
            let status = if proj.state == PrinterState::Cancelled {
                PrintLogStatus::Cancelled
            } else {
                PrintLogStatus::Completed
            };
            let assignment = *self.print_assignment.read().await;
            let members = self.group_members.read().await.clone();
            let partner_uid = members
                .iter()
                .find(|m| m.user_id != sess.user_id)
                .map(|m| m.user_id);

            let plans = compute_usage_deductions(
                None,
                &spools,
                status,
                if status == PrintLogStatus::Cancelled {
                    Some(proj.current_layer)
                } else {
                    None
                },
                proj.used_grams,
                0,
                assignment,
                sess.user_id,
                partner_uid,
            );

            for plan in plans {
                let payload = PrintLogPayload {
                    filename: proj.filename.clone(),
                    total_layers: proj.total_layers,
                    stopped_at_layer: if status == PrintLogStatus::Cancelled {
                        Some(proj.current_layer)
                    } else {
                        None
                    },
                    slot_breakdown_grams: BTreeMap::new(),
                    expected_grams: plan.expected_grams,
                    actual_grams: plan.actual_grams,
                    saved_grams: plan.saved_grams,
                    assignment,
                    stop_reason: if status == PrintLogStatus::Cancelled {
                        format!("Riconciliata Cloud (stop layer {})", proj.current_layer)
                    } else {
                        "Riconciliata da storico Anycubic Cloud".to_string()
                    },
                    notes: "Sync Cloud".to_string(),
                };
                let aad = format!("{}:{}", group.id, plan.spool_id);
                if let Ok(blob) = cipher.encrypt_json(&payload, aad.as_bytes()) {
                    let rpc = RecordUsageRpcPayload {
                        p_log_id: Uuid::new_v4(),
                        p_group_id: group.id,
                        p_spool_id: plan.spool_id,
                        p_status: status.as_db_str().to_string(),
                        p_grams_deducted: plan.actual_grams,
                        p_encrypted_payload: blob.ciphertext_b64,
                        p_nonce: blob.nonce_b64,
                        p_deductions: plan.user_deductions,
                        p_cloud_project_id: Some(proj.project_id.clone()),
                    };
                    let _ = self.offline_queue.enqueue_usage(&rpc);
                    self.sync_notify.notify_one();
                }
            }
        }
    }

    pub async fn rebuild_decrypted_logs(&self, rows: &[EncryptedLogRow]) {
        let cipher_opt = self.cipher.read().await.clone();
        let members = self.group_members.read().await.clone();
        let spools = self.spools.read().await.clone();

        let mut entries = Vec::with_capacity(rows.len());
        for row in rows {
            let spool_name = spools
                .iter()
                .find(|s| s.id == row.spool_id)
                .map(|s| s.name.clone())
                .unwrap_or_else(|| "Bobina".to_string());
            let user_display_name = members
                .iter()
                .find(|m| m.user_id == row.user_id)
                .map(|m| m.display_name.clone())
                .unwrap_or_else(|| "Utente".to_string());

            let (payload, decrypt_error) = match &cipher_opt {
                Some(cipher) => {
                    let aad = format!("{}:{}", row.group_id, row.spool_id);
                    let blob = crate::core::crypto::EncryptedBlob {
                        ciphertext_b64: row.encrypted_payload.clone(),
                        nonce_b64: row.nonce.clone(),
                    };
                    match cipher.decrypt_json::<PrintLogPayload>(&blob, aad.as_bytes()) {
                        Ok(p) => (Some(p), None),
                        Err(e) => (None, Some(e.to_string())),
                    }
                }
                None => (
                    None,
                    Some("Inserisci la passphrase condivisa per decifrare".to_string()),
                ),
            };

            entries.push(DecryptedLogEntry {
                id: row.id,
                spool_id: row.spool_id,
                spool_name,
                user_id: row.user_id,
                user_display_name,
                status: row.status.clone(),
                grams_deducted: row.grams_deducted,
                created_at: row.created_at,
                payload,
                decrypt_error,
            });
        }
        *self.logs.write().await = entries;
    }

    pub async fn ingest_gcode_map(&self, app: &AppHandle, map: GcodeFilamentMap) {
        *self.active_gcode_map.write().await = Some(map.clone());
        let warnings = self.recompute_pre_print_warnings().await;

        // Auto-claim active print on Supabase so both PCs know who sliced/started it
        if let (Some(group), Some(sess)) = (
            self.active_group.read().await.clone(),
            self.session.read().await.clone(),
        ) {
            let assignment = *self.print_assignment.read().await;
            let split_mode = if assignment == PrintAssignment::Split5050 {
                "shared_50_50"
            } else {
                "owner"
            };
            let cloud_proj_id = self.telemetry_rx.borrow().cloud_project_id.clone();
            let supa = self.supabase.read().await.clone();
            if let Ok(claim) = supa
                .upsert_active_print_claim(
                    group.id,
                    cloud_proj_id.as_deref(),
                    Some(&map.filename),
                    sess.user_id,
                    split_mode,
                )
                .await
            {
                *self.active_print_claim.write().await = Some(claim);
            }
        }

        let _ = app.emit("gcode:loaded", &map);
        let _ = app.emit("print:pre-warning", &warnings);

        if let Some(first) = warnings.first() {
            let _ = app
                .notification()
                .builder()
                .title("Avviso Quota SpoolSplit")
                .body(&first.message)
                .show();
        }
    }

    pub async fn recompute_pre_print_warnings(&self) -> Vec<PrePrintWarning> {
        let map_opt = self.active_gcode_map.read().await.clone();
        let spools = self.spools.read().await.clone();
        let assignment = *self.print_assignment.read().await;
        let my_uid = self.session.read().await.as_ref().map(|s| s.user_id);
        let members = self.group_members.read().await.clone();

        let warnings = match (map_opt, my_uid) {
            (Some(map), Some(uid)) => {
                let partner_uid = members.iter().find(|m| m.user_id != uid).map(|m| m.user_id);
                evaluate_pre_print(&map, &spools, assignment, uid, partner_uid)
            }
            _ => Vec::new(),
        };

        *self.pre_print_warnings.write().await = warnings.clone();
        warnings
    }

    pub async fn flush_offline_queue_once(&self) -> Result<()> {
        let pending = self.offline_queue.list_pending()?;
        if pending.is_empty() {
            return Ok(());
        }
        let supa = self.supabase.read().await.clone();
        if supa.get_session().await.is_none() {
            return Ok(());
        }

        let mut synced_any = false;
        for op in pending {
            match supa.record_print_usage_rpc(&op.payload).await {
                Ok(()) => {
                    let _ = self.offline_queue.mark_synced(op.log_id);
                    synced_any = true;
                }
                Err(err) => {
                    warn!("Sync coda offline rimandato per {}: {err}", op.log_id);
                    let _ = self
                        .offline_queue
                        .mark_retry_error(op.log_id, &err.to_string());
                }
            }
        }

        if synced_any {
            if let Some(group) = self.active_group.read().await.clone() {
                let _ = self.sync_from_remote(group.id).await;
            }
        }
        Ok(())
    }

    pub async fn handle_telemetry_transition(
        &self,
        app: &AppHandle,
        prev: &PrinterTelemetry,
        curr: &PrinterTelemetry,
    ) {
        let pending_exit = self.pending_exit_after_print.load(Ordering::SeqCst);
        update_tray_tooltip(app, curr, pending_exit);
        let _ = app.emit("printer:telemetry", curr);

        self.maybe_push_live_telemetry_to_supabase(curr).await;
        self.maybe_reconcile_ace_from_telemetry(app, curr).await;

        if curr.state == PrinterState::Printing && !prev.state.is_active_job() {
            *self.recorded_job_signature.write().await = None;
        }

        let finished_job = matches!(curr.state, PrinterState::Completed | PrinterState::Cancelled)
            && prev.state.is_active_job();

        if !finished_job {
            return;
        }

        let fname = curr
            .filename
            .clone()
            .unwrap_or_else(|| "stampa.gcode".to_string());
        let sig = format!("{}:{}:{:?}", fname, curr.current_layer, curr.state);
        {
            let mut guard = self.recorded_job_signature.write().await;
            if guard.as_deref() == Some(sig.as_str()) {
                return;
            }
            *guard = Some(sig);
        }

        if let Err(err) = self.record_finished_print(app, curr).await {
            error!("Errore registrazione stampa terminata: {err}");
        }

        if self.pending_exit_after_print.load(Ordering::SeqCst) {
            info!("Stampa terminata in modalità chiusura intelligente: sync e uscita");
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(6),
                self.flush_offline_queue_once(),
            )
            .await;
            notify_smart_exit_ready(app, curr.state);
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            app.exit(0);
        }
    }

    async fn maybe_push_live_telemetry_to_supabase(&self, curr: &PrinterTelemetry) {
        let Some(group) = self.active_group.read().await.clone() else {
            return;
        };
        if self.session.read().await.is_none() {
            return;
        }

        let should_push = {
            let guard = self.last_live_telemetry_push.read().await;
            match *guard {
                None => curr.state.is_active_job(),
                Some((last_at, last_state)) => {
                    if last_state != curr.state {
                        true
                    } else if curr.state.is_active_job() {
                        last_at.elapsed() >= std::time::Duration::from_secs(15)
                    } else {
                        false
                    }
                }
            }
        };

        if !should_push {
            return;
        }

        let status_str = match curr.state {
            PrinterState::Printing => "printing",
            PrinterState::Paused => "paused",
            PrinterState::Completed => "completed",
            PrinterState::Cancelled => "cancelled",
            PrinterState::Idle | PrinterState::Disconnected => "idle",
        };

        let map_opt = self.active_gcode_map.read().await.clone();
        let (grams_used, est_total) = match &map_opt {
            Some(map) => {
                let used: f64 = map.grams_at_layer(curr.current_layer).values().sum();
                let used_or_est = if used > 0.0 { used } else { curr.estimated_grams };
                (used_or_est, map.total_grams())
            }
            None => (curr.estimated_grams, curr.estimated_grams),
        };

        let spools = self.spools.read().await.clone();
        let ace_slot_1based = curr.active_slot + 1;
        let spool_id = spools
            .iter()
            .find(|s| !s.archived && s.ace_slot == Some(ace_slot_1based))
            .or_else(|| spools.iter().find(|s| !s.archived))
            .map(|s| s.id);

        let supa = self.supabase.read().await.clone();
        if let Ok(claim) = supa
            .update_active_print_telemetry(
                group.id,
                curr.cloud_project_id.as_deref(),
                curr.filename.as_deref(),
                status_str,
                curr.progress_pct,
                curr.current_layer,
                curr.total_layers,
                grams_used,
                est_total,
                spool_id,
            )
            .await
        {
            *self.last_live_telemetry_push.write().await =
                Some((std::time::Instant::now(), curr.state));
            *self.active_print_claim.write().await = Some(claim);
        }
    }

    pub async fn maybe_reconcile_ace_from_telemetry(&self, app: &AppHandle, curr: &PrinterTelemetry) {
        if curr.is_mock || curr.token_expired {
            return;
        }
        let Some(group) = self.active_group.read().await.clone() else {
            return;
        };
        if self.session.read().await.is_none() {
            return;
        }
        let signature = (
            curr.printer_name.clone(),
            curr.printer_online,
            curr.ace_slots.clone(),
        );
        {
            let guard = self.last_ace_snapshot.read().await;
            if guard.as_ref() == Some(&signature) {
                return;
            }
        }
        *self.last_ace_snapshot.write().await = Some(signature);

        if let Err(err) = self
            .apply_ace_and_printer_sync(
                &group.id,
                &curr.printer_name,
                curr.printer_online,
                &curr.ace_slots,
            )
            .await
        {
            warn!("Sincronizzazione automatica ACE Pro rimandata: {err}");
        } else {
            let snap = self.snapshot().await;
            let _ = app.emit("state:updated", &snap);
        }
    }

    pub async fn apply_ace_and_printer_sync(
        &self,
        group_id: &Uuid,
        printer_name: &str,
        printer_online: bool,
        ace_slots: &[AceSlotReading],
    ) -> Result<()> {
        let supa = self.supabase.read().await.clone();
        if let Ok(updated_group) = supa
            .update_group_printer_status(*group_id, Some(printer_name), printer_online, ace_slots)
            .await
        {
            *self.active_group.write().await = Some(updated_group);
        }

        if ace_slots.is_empty() {
            return Ok(());
        }

        let Some(sess) = self.session.read().await.clone() else {
            return Ok(());
        };
        let members = self.group_members.read().await.clone();
        let existing_spools = self.spools.read().await.clone();
        let low_thr = self.settings.read().await.default_low_threshold_grams;

        let actions = reconcile_ace_slots(ace_slots, &existing_spools);
        if actions.is_empty() {
            return Ok(());
        }

        for action in actions {
            match action {
                AceSyncAction::MoveToShelf { spool_id } => {
                    supa.move_spool_slot(spool_id, None).await?;
                }
                AceSyncAction::MountFromShelf {
                    spool_id,
                    slot_index,
                } => {
                    supa.move_spool_slot(spool_id, Some(slot_index)).await?;
                }
                AceSyncAction::CreateNewOnSlot {
                    slot_index,
                    name,
                    material,
                    color_hex,
                    sku,
                } => {
                    let quotas = default_quotas_for_group(
                        DEFAULT_ACE_SPOOL_GRAMS,
                        sess.user_id,
                        &members,
                    );
                    supa.create_spool_with_quotas(
                        *group_id,
                        &name,
                        &material,
                        &color_hex,
                        DEFAULT_ACE_SPOOL_GRAMS,
                        Some(slot_index),
                        low_thr,
                        quotas,
                        sku.as_deref(),
                        "ace_auto",
                    )
                    .await?;
                }
            }
        }

        self.sync_from_remote(*group_id).await?;
        let _ = self.recompute_pre_print_warnings().await;
        Ok(())
    }

    async fn record_finished_print(&self, app: &AppHandle, curr: &PrinterTelemetry) -> Result<()> {
        let group = self
            .active_group
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow!("Nessun gruppo attivo per registrare la stampa"))?;
        let sess = self
            .session
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow!("Nessuna sessione attiva"))?;
        let cipher = self
            .cipher
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow!("App bloccata: inserisci la passphrase condivisa per cifrare il log"))?;

        // Pull latest active_print_claim before attributing usage so 2-PC claim is authoritative
        let supa = self.supabase.read().await.clone();
        if let Ok(Ok(claim)) = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            supa.fetch_active_print_claim(group.id),
        )
        .await
        {
            self.apply_remote_claim(claim).await;
        }

        let status = match curr.state {
            PrinterState::Cancelled => PrintLogStatus::Cancelled,
            _ => PrintLogStatus::Completed,
        };

        let map = self.active_gcode_map.read().await.clone();
        let spools = self.spools.read().await.clone();
        let assignment = *self.print_assignment.read().await;
        let members = self.group_members.read().await.clone();
        let partner_uid = members
            .iter()
            .find(|m| m.user_id != sess.user_id)
            .map(|m| m.user_id);

        let stopped_at_layer = if status == PrintLogStatus::Cancelled {
            Some(curr.current_layer)
        } else {
            None
        };

        let plans = compute_usage_deductions(
            map.as_ref(),
            &spools,
            status,
            stopped_at_layer,
            curr.estimated_grams,
            curr.active_slot,
            assignment,
            sess.user_id,
            partner_uid,
        );

        if plans.is_empty() {
            return Ok(());
        }

        let total_actual: f64 = plans.iter().map(|p| p.actual_grams).sum();
        let total_saved: f64 = plans.iter().map(|p| p.saved_grams).sum();

        for plan in &plans {
            let mut slot_breakdown = BTreeMap::new();
            if let Some(slot_1based) = plan.ace_slot {
                slot_breakdown.insert(slot_1based.saturating_sub(1), plan.actual_grams);
            }

            let payload = PrintLogPayload {
                filename: curr
                    .filename
                    .clone()
                    .or_else(|| map.as_ref().map(|m| m.filename.clone()))
                    .unwrap_or_else(|| "stampa.gcode".to_string()),
                total_layers: curr
                    .total_layers
                    .max(map.as_ref().map(|m| m.total_layers).unwrap_or(0)),
                stopped_at_layer,
                slot_breakdown_grams: slot_breakdown,
                expected_grams: plan.expected_grams,
                actual_grams: plan.actual_grams,
                saved_grams: plan.saved_grams,
                assignment,
                stop_reason: if status == PrintLogStatus::Cancelled {
                    format!("Annullata al layer {}", curr.current_layer)
                } else {
                    "Completata".to_string()
                },
                notes: if curr.is_mock {
                    "Simulazione Demo".to_string()
                } else {
                    String::new()
                },
            };

            let aad = format!("{}:{}", group.id, plan.spool_id);
            let blob = cipher.encrypt_json(&payload, aad.as_bytes())?;
            let rpc_payload = RecordUsageRpcPayload {
                p_log_id: Uuid::new_v4(),
                p_group_id: group.id,
                p_spool_id: plan.spool_id,
                p_status: status.as_db_str().to_string(),
                p_grams_deducted: plan.actual_grams,
                p_encrypted_payload: blob.ciphertext_b64,
                p_nonce: blob.nonce_b64,
                p_deductions: plan.user_deductions.clone(),
                p_cloud_project_id: curr.cloud_project_id.clone(),
            };

            self.offline_queue.enqueue_usage(&rpc_payload)?;

            // Optimistic local deduction
            let mut spools_guard = self.spools.write().await;
            if let Some(s) = spools_guard.iter_mut().find(|s| s.id == plan.spool_id) {
                for d in &plan.user_deductions {
                    if let Some(q) = s.quotas.iter_mut().find(|q| q.user_id == d.user_id) {
                        q.remaining_grams -= d.grams;
                    }
                }
            }
        }

        // Low-threshold notification check
        let updated_spools = self.spools.read().await.clone();
        let low_alerts = check_low_quota_alerts(&updated_spools, sess.user_id);
        for alert in &low_alerts {
            let _ = app
                .notification()
                .builder()
                .title("Bobina quasi finita")
                .body(&alert.message)
                .show();
        }
        if !low_alerts.is_empty() {
            let _ = app.emit("spools:low-quota", &low_alerts);
        }

        // Summary Windows notification
        let summary_msg = if status == PrintLogStatus::Cancelled {
            format!(
                "Stampa annullata al layer {}: scalati {:.1}g reali (risparmiati {:.1}g!).",
                curr.current_layer, total_actual, total_saved
            )
        } else {
            format!("Stampa completata: scalati {:.1}g.", total_actual)
        };
        let _ = app
            .notification()
            .builder()
            .title("SpoolSplit · Log salvato")
            .body(&summary_msg)
            .show();

        self.sync_notify.notify_one();
        let _ = app.emit("print:finalized", &summary_msg);
        Ok(())
    }

    pub async fn snapshot(&self) -> BootstrapSnapshot {
        let settings = self.settings.read().await.clone();
        let session = self.session.read().await.clone();
        let groups = self.groups.read().await.clone();
        let active_group = self.active_group.read().await.clone();
        let group_members = self.group_members.read().await.clone();
        let is_unlocked = self.cipher.read().await.is_some();
        let anycubic_token_configured = self.anycubic_token.read().await.is_some();
        let anycubic_token_updated_at = active_group
            .as_ref()
            .and_then(|g| g.anycubic_token_updated_at);
        let selected_printer_id = active_group
            .as_ref()
            .and_then(|g| g.selected_printer_id.clone());
        let cloud_printers = self.cloud_printers.read().await.clone();
        let active_print_claim = self.active_print_claim.read().await.clone();
        let spools = self.spools.read().await.clone();
        let logs = self.logs.read().await.clone();
        let telemetry = self.telemetry_rx.borrow().clone();
        let anycubic_token_expired = telemetry.token_expired;
        let active_gcode_map = self.active_gcode_map.read().await.clone();
        let print_assignment = *self.print_assignment.read().await;
        let pre_print_warnings = self.pre_print_warnings.read().await.clone();
        let low_quota_alerts = session
            .as_ref()
            .map(|s| check_low_quota_alerts(&spools, s.user_id))
            .unwrap_or_default();
        let pending_sync_count = self.offline_queue.pending_count().unwrap_or(0);
        let pending_exit_after_print = self.pending_exit_after_print.load(Ordering::SeqCst);

        let hook_exe = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("spoolsplit-hook.exe")))
            .unwrap_or_else(|| PathBuf::from("spoolsplit-hook.exe"));

        BootstrapSnapshot {
            settings,
            session_email: session.as_ref().map(|s| s.email.clone()),
            session_user_id: session.as_ref().map(|s| s.user_id),
            groups,
            active_group,
            group_members,
            is_unlocked,
            anycubic_token_configured,
            anycubic_token_updated_at,
            anycubic_token_expired,
            selected_printer_id,
            cloud_printers,
            active_print_claim,
            spools,
            logs,
            telemetry,
            active_gcode_map,
            print_assignment,
            pre_print_warnings,
            low_quota_alerts,
            pending_sync_count,
            pending_exit_after_print,
            hook_command: format!("\"{}\"", hook_exe.display()),
        }
    }

    pub fn spawn_background_loops(&self, app: AppHandle) {
        // 1. Offline queue background sync loop
        let app_sync = app.clone();
        let notify = self.sync_notify.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(20));
            loop {
                tokio::select! {
                    _ = interval.tick() => {}
                    _ = notify.notified() => {}
                }
                let state = app_sync.state::<AppState>();
                if let Err(err) = state.flush_offline_queue_once().await {
                    warn!("Sync periodica offline queue fallita: {err}");
                }
                let snap = state.snapshot().await;
                let _ = app_sync.emit("state:updated", &snap);
            }
        });

        // 2. Printer telemetry transition monitor
        let app_tel = app;
        let mut rx = self.telemetry_rx.clone();
        tokio::spawn(async move {
            let mut prev = rx.borrow().clone();
            while rx.changed().await.is_ok() {
                let curr = rx.borrow().clone();
                let state = app_tel.state::<AppState>();
                state.handle_telemetry_transition(&app_tel, &prev, &curr).await;
                prev = curr;
            }
        });
    }
}

fn load_settings_from_disk() -> AppSettings {
    let path = data_dir().join("settings.json");
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(parsed) = serde_json::from_str::<AppSettings>(&raw) {
            return parsed;
        }
    }
    AppSettings::default()
}

pub fn default_quotas_for_group(
    total_grams: f64,
    my_uid: Uuid,
    members: &[GroupMemberRecord],
) -> Vec<(Uuid, f64)> {
    let partner_uid = members.iter().find(|m| m.user_id != my_uid).map(|m| m.user_id);
    default_split_quotas(total_grams, my_uid, partner_uid)
}
