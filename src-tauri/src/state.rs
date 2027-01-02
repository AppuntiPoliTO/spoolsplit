use crate::core::crypto::{
    AnycubicTokenSecret, CredentialStore, GroupCipher, SavedSessionCompact,
};
use crate::core::gcode_parser::GcodeFilamentMap;
use crate::core::spool_engine::{
    build_partial_split_quotas, check_low_quota_alerts, compute_friend_balance,
    compute_usage_deductions, evaluate_pre_print, match_cloud_material_to_spool,
    reconcile_ace_slots, round2, split_user_deductions, AceSyncAction, FriendBalanceSummary,
    LowQuotaAlert, PrePrintWarning, PrintAssignment, PrintLogPayload, PrintLogStatus,
    QuotaInitSpec, SplitAllocationMode, Spool, SpoolDeductionPlan, SpoolSlotHistoryEntry,
    DEFAULT_ACE_SPOOL_GRAMS, DEFAULT_LOW_THRESHOLD_GRAMS,
};
use crate::lifecycle::ipc_server::data_dir;
use crate::lifecycle::slicer_config::{inspect_default_slicer_hook_status, SlicerHookStatus};
use crate::lifecycle::slicer_watcher::{discover_slicer_path, notify_smart_exit_ready};
use crate::lifecycle::tray::update_tray_tooltip;
use crate::printer::anycubic_cloud::{
    fetch_thumbnail_data_url, AceSlotReading, AnycubicCloudClient, AnycubicPrinterSummary,
    CloudProjectRecord, TokenRefreshCallback, DEFAULT_HISTORY_SINCE_TS,
};
use crate::printer::mock::{MockController, MockPrinterClient};
use crate::printer::{PrinterClient, PrinterState, PrinterTelemetry};
use crate::supabase_sync::client::{
    ActivePrintClaim, AuthSession, EncryptedLogRow, GroupMemberRecord, GroupRecord,
    InvalidRefreshTokenError, RecordUsageRpcPayload, SupabaseClient,
    DEFAULT_SUPABASE_PUBLISHABLE_KEY, DEFAULT_SUPABASE_URL,
};
use crate::supabase_sync::offline_queue::OfflineQueue;
use crate::telegram::{
    answer_callback, build_assignment_keyboard, edit_telegram_message, fetch_telegram_updates,
    format_cloud_project_message, send_telegram_message,
};
use crate::updater::{check_github_update, UpdateInfo};
use anyhow::{anyhow, Result};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::{watch, Notify, RwLock};
use tracing::{error, info, warn};
use uuid::Uuid;

fn default_true() -> bool {
    true
}

fn default_history_since_ts() -> i64 {
    DEFAULT_HISTORY_SINCE_TS
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub use_mock_printer: bool,
    pub slicer_path: String,
    pub default_low_threshold_grams: f64,
    pub sync_lifecycle_with_slicer: bool,
    pub active_group_id: Option<Uuid>,
    #[serde(default = "default_true")]
    pub remember_group_key: bool,
    pub supabase_url: String,
    pub supabase_publishable_key: String,
    #[serde(default = "default_history_since_ts")]
    pub history_since_ts: i64,
    #[serde(default)]
    pub telegram_bot_token: String,
    #[serde(default)]
    pub telegram_chat_id: Option<i64>,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_true")]
    pub auto_configure_slicer_hook: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            use_mock_printer: false,
            slicer_path: discover_slicer_path()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default(),
            default_low_threshold_grams: DEFAULT_LOW_THRESHOLD_GRAMS,
            sync_lifecycle_with_slicer: false,
            active_group_id: None,
            remember_group_key: true,
            supabase_url: DEFAULT_SUPABASE_URL.to_string(),
            supabase_publishable_key: DEFAULT_SUPABASE_PUBLISHABLE_KEY.to_string(),
            history_since_ts: DEFAULT_HISTORY_SINCE_TS,
            telegram_bot_token: String::new(),
            telegram_chat_id: None,
            auto_check_updates: true,
            auto_configure_slicer_hook: true,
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
    #[serde(default)]
    pub reverted_log_id: Option<Uuid>,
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
    pub pending_cloud_projects: Vec<CloudProjectRecord>,
    pub active_print_claim: Option<ActivePrintClaim>,
    pub spools: Vec<Spool>,
    pub slot_history: Vec<SpoolSlotHistoryEntry>,
    pub logs: Vec<DecryptedLogEntry>,
    pub telemetry: PrinterTelemetry,
    pub active_gcode_map: Option<GcodeFilamentMap>,
    pub print_assignment: PrintAssignment,
    pub pre_print_warnings: Vec<PrePrintWarning>,
    pub low_quota_alerts: Vec<LowQuotaAlert>,
    pub friend_balance: FriendBalanceSummary,
    pub last_auth_error: Option<String>,
    pub autostart_enabled: bool,
    pub pending_sync_count: usize,
    pub dead_letter_count: usize,
    pub last_sync_at: Option<DateTime<Utc>>,
    pub pending_exit_after_print: bool,
    pub hook_command: String,
    pub slicer_hook_status: SlicerHookStatus,
    pub available_update: Option<UpdateInfo>,
}

pub struct AppState {
    pub settings: RwLock<AppSettings>,
    pub session: Arc<RwLock<Option<AuthSession>>>,
    pub last_auth_error: RwLock<Option<String>>,
    pub groups: RwLock<Vec<GroupRecord>>,
    pub active_group: RwLock<Option<GroupRecord>>,
    pub group_members: RwLock<Vec<GroupMemberRecord>>,
    pub cipher: RwLock<Option<GroupCipher>>,
    pub anycubic_token: RwLock<Option<AnycubicTokenSecret>>,
    pub cloud_printers: RwLock<Vec<AnycubicPrinterSummary>>,
    pub pending_cloud_projects: RwLock<Vec<CloudProjectRecord>>,
    pub recently_handled_cloud_ids: RwLock<HashSet<String>>,
    pub telegram_notified_ids: RwLock<HashSet<String>>,
    pub active_print_claim: RwLock<Option<ActivePrintClaim>>,
    pub spools: RwLock<Vec<Spool>>,
    pub slot_history: RwLock<Vec<SpoolSlotHistoryEntry>>,
    pub logs: RwLock<Vec<DecryptedLogEntry>>,
    pub active_gcode_map: RwLock<Option<GcodeFilamentMap>>,
    pub print_assignment: RwLock<PrintAssignment>,
    pub pre_print_warnings: RwLock<Vec<PrePrintWarning>>,
    pub telemetry_tx: watch::Sender<PrinterTelemetry>,
    pub telemetry_rx: watch::Receiver<PrinterTelemetry>,
    pub mock_controller: MockController,
    pub supabase: RwLock<SupabaseClient>,
    pub offline_queue: OfflineQueue,
    pub linked_slicer_pid: RwLock<Option<u32>>,
    pub printer_task_shutdown: RwLock<Option<watch::Sender<bool>>>,
    pub sync_notify: Arc<Notify>,
    pub pending_exit_after_print: AtomicBool,
    pub recorded_job_signature: RwLock<Option<String>>,
    pub app_handle_slot: RwLock<Option<AppHandle>>,
    pub last_live_telemetry_push: RwLock<Option<(std::time::Instant, PrinterState)>>,
    pub last_ace_snapshot: RwLock<Option<(String, bool, Vec<AceSlotReading>)>>,
    pub ace_sync_lock: tokio::sync::Mutex<()>,
    pub flush_lock: tokio::sync::Mutex<()>,
    pub available_update: RwLock<Option<UpdateInfo>>,
    pub last_sync_at: RwLock<Option<DateTime<Utc>>>,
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
        let session_arc = Arc::new(RwLock::new(None));
        let session_cb_arc = session_arc.clone();
        supabase.set_session_updated_callback_sync(Arc::new(move |refreshed| {
            let s_arc = session_cb_arc.clone();
            Box::pin(async move {
                let compact = SavedSessionCompact {
                    refresh_token: refreshed.refresh_token.clone(),
                    user_id: refreshed.user_id,
                    email: refreshed.email.clone(),
                };
                if let Err(err) = CredentialStore::save_session_compact(&compact) {
                    error!("Impossibile salvare refresh token ruotato: {err}");
                }
                *s_arc.write().await = Some(refreshed);
            })
        }));

        let offline_queue = OfflineQueue::open_default()?;
        let (telemetry_tx, telemetry_rx) = watch::channel(PrinterTelemetry::default());
        let mock_controller = MockController::new(telemetry_tx.clone());
        let cached_anycubic = CredentialStore::load_anycubic_token_secret()
            .ok()
            .flatten();

        Ok(Self {
            settings: RwLock::new(settings),
            session: session_arc,
            last_auth_error: RwLock::new(None),
            groups: RwLock::new(Vec::new()),
            active_group: RwLock::new(None),
            group_members: RwLock::new(Vec::new()),
            cipher: RwLock::new(None),
            anycubic_token: RwLock::new(cached_anycubic),
            cloud_printers: RwLock::new(Vec::new()),
            pending_cloud_projects: RwLock::new(Vec::new()),
            recently_handled_cloud_ids: RwLock::new(HashSet::new()),
            telegram_notified_ids: RwLock::new(HashSet::new()),
            active_print_claim: RwLock::new(None),
            spools: RwLock::new(Vec::new()),
            slot_history: RwLock::new(Vec::new()),
            logs: RwLock::new(Vec::new()),
            active_gcode_map: RwLock::new(None),
            print_assignment: RwLock::new(PrintAssignment::SelfUser),
            pre_print_warnings: RwLock::new(Vec::new()),
            telemetry_tx,
            telemetry_rx,
            mock_controller,
            supabase: RwLock::new(supabase),
            offline_queue,
            linked_slicer_pid: RwLock::new(linked_slicer_pid),
            printer_task_shutdown: RwLock::new(None),
            sync_notify: Arc::new(Notify::new()),
            pending_exit_after_print: AtomicBool::new(false),
            recorded_job_signature: RwLock::new(None),
            app_handle_slot: RwLock::new(None),
            last_live_telemetry_push: RwLock::new(None),
            last_ace_snapshot: RwLock::new(None),
            ace_sync_lock: tokio::sync::Mutex::new(()),
            flush_lock: tokio::sync::Mutex::new(()),
            available_update: RwLock::new(None),
            last_sync_at: RwLock::new(None),
        })
    }

    pub async fn clear_authenticated_state(&self, clear_keyring_keys_for_user: Option<Uuid>) {
        let supa = self.supabase.read().await.clone();
        supa.set_session(None).await;
        let prev_groups = self.groups.read().await.clone();
        *self.session.write().await = None;
        *self.cipher.write().await = None;
        *self.anycubic_token.write().await = None;
        *self.cloud_printers.write().await = Vec::new();
        *self.pending_cloud_projects.write().await = Vec::new();
        self.recently_handled_cloud_ids.write().await.clear();
        *self.active_print_claim.write().await = None;
        *self.active_group.write().await = None;
        *self.groups.write().await = Vec::new();
        *self.group_members.write().await = Vec::new();
        *self.spools.write().await = Vec::new();
        *self.slot_history.write().await = Vec::new();
        *self.logs.write().await = Vec::new();
        if let Some(uid) = clear_keyring_keys_for_user {
            for g in &prev_groups {
                let _ = CredentialStore::clear_group_key(uid, g.id);
            }
            if let Ok(cached_groups) = self.offline_queue.load_cached_groups(uid) {
                for g in cached_groups {
                    let _ = CredentialStore::clear_group_key(uid, g.id);
                }
            }
        }
    }

    pub async fn restore_saved_session(&self) {
        let compact = match CredentialStore::load_session_compact() {
            Ok(Some(c)) => c,
            Ok(None) => return,
            Err(err) => {
                error!("Errore caricamento sessione salvata ({err}); pulizia credenziale corrotta");
                let _ = CredentialStore::clear_session();
                *self.last_auth_error.write().await = Some(
                    "Sessione salvata non valida o corrotta: effettua nuovamente l'accesso."
                        .to_string(),
                );
                return;
            }
        };

        let user_id = compact.user_id;
        let cached_groups = self.offline_queue.load_cached_groups(user_id).unwrap_or_default();
        self.restore_from_compact_session(compact, move || {
            if let Err(clear_err) = CredentialStore::clear_session() {
                error!("Pulizia sessione invalida fallita: {clear_err}");
            }
            let _ = CredentialStore::clear_anycubic_token();
            for g in cached_groups {
                let _ = CredentialStore::clear_group_key(user_id, g.id);
            }
        })
        .await;
    }

    pub async fn restore_from_compact_session<F>(
        &self,
        compact: SavedSessionCompact,
        clear_credentials: F,
    ) where
        F: FnOnce(),
    {
        let temp_sess = AuthSession {
            access_token: String::new(),
            refresh_token: compact.refresh_token.clone(),
            expires_at: Utc::now() - ChronoDuration::hours(1),
            user_id: compact.user_id,
            email: compact.email.clone(),
        };

        let supa = self.supabase.read().await.clone();
        supa.set_session(Some(temp_sess.clone())).await;

        match supa.ensure_valid_jwt().await {
            Ok(valid) => {
                *self.session.write().await = Some(valid);
                *self.last_auth_error.write().await = None;
                let _ = self.refresh_groups_and_cache().await;
                self.try_auto_unlock_active_group().await;
            }
            Err(err) => {
                if err.downcast_ref::<InvalidRefreshTokenError>().is_some() {
                    warn!("Sessione Supabase scaduta o revocata al riavvio: {err}");
                    self.clear_authenticated_state(None).await;
                    clear_credentials();
                    *self.last_auth_error.write().await = Some(
                        "Sessione scaduta o revocata: effettua nuovamente l'accesso.".to_string(),
                    );
                } else {
                    warn!("Rete non raggiungibile al riavvio ({err}); carico cache offline");
                    *self.session.write().await = Some(temp_sess);
                    *self.last_auth_error.write().await = None;
                    self.load_offline_cache_for_user(compact.user_id).await;
                    self.try_auto_unlock_active_group().await;
                }
            }
        }
    }

    pub async fn load_offline_cache_for_user(&self, user_id: Uuid) {
        if let Ok(groups) = self.offline_queue.load_cached_groups(user_id) {
            if !groups.is_empty() {
                *self.groups.write().await = groups.clone();
                let preferred_id = self.settings.read().await.active_group_id;
                let selected = preferred_id
                    .and_then(|id| groups.iter().find(|g| g.id == id).cloned())
                    .or_else(|| groups.first().cloned());

                if let Some(group) = selected {
                    *self.active_group.write().await = Some(group.clone());
                    if let Ok(members) = self.offline_queue.load_cached_group_members(group.id) {
                        *self.group_members.write().await = members;
                    }
                    if let Ok(mut spools) = self.offline_queue.load_cached_spools(group.id) {
                        self.apply_pending_deductions_locally(&mut spools);
                        *self.spools.write().await = spools;
                    }
                    if let Ok(logs) = self.offline_queue.load_cached_logs(group.id) {
                        self.rebuild_decrypted_logs(&logs).await;
                    }
                }
            }
        }
    }

    fn apply_pending_deductions_locally(&self, spools: &mut [Spool]) {
        if let Ok(pending) = self.offline_queue.list_pending() {
            for op in pending {
                for s in spools.iter_mut() {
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
    }

    pub async fn try_auto_unlock_active_group(&self) {
        if !self.settings.read().await.remember_group_key {
            return;
        }
        if self.cipher.read().await.is_some() {
            return;
        }
        let Some(sess) = self.session.read().await.clone() else {
            return;
        };
        let Some(group) = self.active_group.read().await.clone() else {
            return;
        };
        let Ok(Some(key_b64)) = CredentialStore::load_group_key(sess.user_id, group.id) else {
            return;
        };
        let Ok(cipher) = GroupCipher::from_key_b64(&key_b64) else {
            let _ = CredentialStore::clear_group_key(sess.user_id, group.id);
            return;
        };
        if let (Some(canary), Some(nonce)) =
            (group.key_canary.as_deref(), group.key_canary_nonce.as_deref())
        {
            if cipher.verify_canary(group.id, canary, nonce).is_err() {
                warn!("Chiave salvata non corrisponde al canary del gruppo: rimozione");
                let _ = CredentialStore::clear_group_key(sess.user_id, group.id);
                return;
            }
        }

        *self.cipher.write().await = Some(cipher);
        self.try_decrypt_and_apply_group_token(&group).await;
        if let Ok(cached_logs) = self.offline_queue.load_cached_logs(group.id) {
            if !cached_logs.is_empty() {
                self.rebuild_decrypted_logs(&cached_logs).await;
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
        let mut token_secret = self.anycubic_token.read().await.clone();
        if token_secret.is_none() {
            let group_opt = self.active_group.read().await.clone();
            if let Some(group) = group_opt {
                let has_cipher = self.cipher.read().await.is_some();
                if group.encrypted_anycubic_token.is_some() && has_cipher {
                    let _ = self.decrypt_group_token_without_restart(&group).await;
                    token_secret = self.anycubic_token.read().await.clone();
                }
            }
        }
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
                    if let Err(err) = CredentialStore::save_anycubic_token_secret(&refreshed) {
                        error!("Salvataggio token Anycubic aggiornato fallito: {err}");
                    }
                    let h_bg = h.clone();
                    tokio::spawn(async move {
                        let st_bg = h_bg.state::<AppState>();
                        let group_opt = st_bg.active_group.read().await.clone();
                        let cipher_opt = st_bg.cipher.read().await.clone();
                        if let (Some(group), Some(cipher)) = (group_opt, cipher_opt) {
                            let aad = format!("{}:anycubic_token", group.id);
                            if let Ok(blob) = cipher.encrypt_json(&refreshed, aad.as_bytes()) {
                                let supa = st_bg.supabase.read().await.clone();
                                if let Ok(updated_group) = supa
                                    .upsert_group_anycubic_token(
                                        group.id,
                                        Some(&blob.ciphertext_b64),
                                        Some(&blob.nonce_b64),
                                        group.selected_printer_id.as_deref(),
                                    )
                                    .await
                                {
                                    *st_bg.active_group.write().await = Some(updated_group);
                                }
                            }
                        }
                    });
                }) as std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
            }) as TokenRefreshCallback
        });

        AnycubicCloudClient::new(token_secret, selected_printer_id, callback)
    }

    pub async fn restart_printer_monitor(&self, app: AppHandle) {
        *self.app_handle_slot.write().await = Some(app.clone());
        let old_tx = self.printer_task_shutdown.write().await.take();
        if let Some(old_tx) = old_tx {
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
        let sess_opt = self.session.read().await.clone();
        if let Some(sess) = sess_opt {
            let _ = self.offline_queue.save_cached_groups(sess.user_id, &groups);
        }

        let preferred_id = self.settings.read().await.active_group_id;
        let selected = preferred_id
            .and_then(|id| groups.iter().find(|g| g.id == id).cloned())
            .or_else(|| groups.first().cloned());

        if let Some(group) = selected {
            *self.active_group.write().await = Some(group.clone());
            self.settings.write().await.active_group_id = Some(group.id);
            let _ = self.persist_settings().await;

            // Load cached data immediately for offline resilience
            if let Ok(cached_members) = self.offline_queue.load_cached_group_members(group.id) {
                if !cached_members.is_empty() {
                    *self.group_members.write().await = cached_members;
                }
            }
            if let Ok(mut cached_spools) = self.offline_queue.load_cached_spools(group.id) {
                if !cached_spools.is_empty() {
                    self.apply_pending_deductions_locally(&mut cached_spools);
                    *self.spools.write().await = cached_spools;
                }
            }
            if let Ok(cached_logs) = self.offline_queue.load_cached_logs(group.id) {
                if !cached_logs.is_empty() {
                    self.rebuild_decrypted_logs(&cached_logs).await;
                }
            }
            self.try_auto_unlock_active_group().await;
            let _ = self.sync_from_remote(group.id).await;
        } else {
            *self.active_group.write().await = None;
            *self.cipher.write().await = None;
            *self.anycubic_token.write().await = None;
            *self.group_members.write().await = Vec::new();
            *self.spools.write().await = Vec::new();
            *self.slot_history.write().await = Vec::new();
            *self.logs.write().await = Vec::new();
            *self.active_print_claim.write().await = None;
            *self.pending_cloud_projects.write().await = Vec::new();
            self.settings.write().await.active_group_id = None;
            let _ = self.persist_settings().await;
            let _ = CredentialStore::clear_anycubic_token();
        }
        Ok(())
    }

    pub async fn sync_from_remote(&self, group_id: Uuid) -> Result<()> {
        let supa = self.supabase.read().await.clone();

        // Refresh group metadata (includes shared E2EE Anycubic token & selected printer)
        if let Ok(groups) = supa.fetch_user_groups().await {
            *self.groups.write().await = groups.clone();
            let sess_opt = self.session.read().await.clone();
            if let Some(sess) = sess_opt {
                let _ = self.offline_queue.save_cached_groups(sess.user_id, &groups);
            }
            if let Some(mut updated_group) = groups.into_iter().find(|g| g.id == group_id) {
                if updated_group.encrypted_anycubic_token.is_none() {
                    let local_secret_opt = self.anycubic_token.read().await.clone();
                    let cipher_opt = self.cipher.read().await.clone();
                    if let (Some(local_secret), Some(cipher)) = (local_secret_opt, cipher_opt) {
                        let aad = format!("{}:anycubic_token", updated_group.id);
                        if let Ok(blob) = cipher.encrypt_json(&local_secret, aad.as_bytes()) {
                            if let Ok(synced) = supa
                                .upsert_group_anycubic_token(
                                    updated_group.id,
                                    Some(&blob.ciphertext_b64),
                                    Some(&blob.nonce_b64),
                                    updated_group.selected_printer_id.as_deref(),
                                )
                                .await
                            {
                                updated_group = synced;
                            }
                        }
                    }
                }
                *self.active_group.write().await = Some(updated_group.clone());
                self.try_decrypt_and_apply_group_token(&updated_group).await;
            }
        }

        let members = supa.fetch_group_members(group_id).await?;
        let _ = self
            .offline_queue
            .save_cached_group_members(group_id, &members);
        *self.group_members.write().await = members.clone();

        let mut spools = supa.fetch_spools_with_quotas(group_id, &members).await?;

        // Save raw remote spools BEFORE applying pending offline deductions so offline restarts never double-deduct
        let _ = self.offline_queue.save_cached_spools(group_id, &spools);
        self.apply_pending_deductions_locally(&mut spools);
        *self.spools.write().await = spools;

        if let Ok(history) = supa.fetch_spool_slot_history(group_id).await {
            *self.slot_history.write().await = history;
        }

        let encrypted_logs = supa.fetch_encrypted_logs(group_id).await?;
        let _ = self
            .offline_queue
            .save_cached_logs(group_id, &encrypted_logs);
        self.rebuild_decrypted_logs(&encrypted_logs).await;

        // Sync active_print_claim from Supabase
        if let Ok(claim_opt) = supa.fetch_active_print_claim(group_id).await {
            self.apply_remote_claim(claim_opt).await;
        }

        let _ = self.recompute_pre_print_warnings().await;
        *self.last_sync_at.write().await = Some(Utc::now());

        Ok(())
    }

    async fn decrypt_group_token_without_restart(&self, group: &GroupRecord) -> bool {
        let (Some(enc), Some(nonce)) = (
            group.encrypted_anycubic_token.as_ref(),
            group.anycubic_token_nonce.as_ref(),
        ) else {
            return false;
        };
        let Some(cipher) = self.cipher.read().await.clone() else {
            return false;
        };
        let aad = format!("{}:anycubic_token", group.id);
        let blob = crate::core::crypto::EncryptedBlob {
            ciphertext_b64: enc.clone(),
            nonce_b64: nonce.clone(),
        };
        match cipher.decrypt_json::<AnycubicTokenSecret>(&blob, aad.as_bytes()) {
            Ok(secret) => {
                let changed = self.anycubic_token.read().await.as_ref() != Some(&secret);
                if changed {
                    *self.anycubic_token.write().await = Some(secret.clone());
                    if let Err(err) = CredentialStore::save_anycubic_token_secret(&secret) {
                        error!("Salvataggio token Anycubic condiviso fallito: {err}");
                    }
                }
                changed
            }
            Err(err) => {
                warn!(
                    "Impossibile decifrare il token Anycubic condiviso del gruppo {}: {err}",
                    group.id
                );
                false
            }
        }
    }

    pub async fn try_decrypt_and_apply_group_token(&self, group: &GroupRecord) {
        if self.decrypt_group_token_without_restart(group).await {
            let app_opt = self.app_handle_slot.read().await.clone();
            if let Some(app) = app_opt {
                let use_mock = self.settings.read().await.use_mock_printer;
                if !use_mock {
                    self.restart_printer_monitor(app.clone()).await;
                }
                let snap = self.snapshot().await;
                let _ = app.emit("state:updated", &snap);
            }
        }
    }

    async fn apply_remote_claim(&self, claim_opt: Option<ActivePrintClaim>) {
        *self.active_print_claim.write().await = claim_opt.clone();
        let sess_opt = self.session.read().await.clone();
        if let (Some(claim), Some(sess)) = (claim_opt, sess_opt) {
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

    async fn collect_known_cloud_ids(&self, group_id: Uuid, fallback_logs: &[EncryptedLogRow]) -> HashSet<String> {
        let supa = self.supabase.read().await.clone();
        let mut known: HashSet<String> = match supa.fetch_logged_cloud_project_ids(group_id).await {
            Ok(ids) => ids.into_iter().collect(),
            Err(_) => fallback_logs
                .iter()
                .filter_map(|l| l.cloud_project_id.clone())
                .collect(),
        };
        if let Ok(pending) = self.offline_queue.list_pending() {
            for op in pending {
                if let Some(cid) = op.payload.p_cloud_project_id {
                    known.insert(cid);
                }
            }
        }
        known
    }

    async fn reconcile_recent_cloud_projects(&self, existing_logs: &[EncryptedLogRow]) {
        if self.settings.read().await.use_mock_printer {
            return;
        }
        if self.anycubic_token.read().await.is_none() {
            return;
        }
        let Some(group) = self.active_group.read().await.clone() else {
            return;
        };
        let Ok(client) = self.build_cloud_client().await else {
            return;
        };
        let settings = self.settings.read().await.clone();
        let since_ts = if group.history_since_ts > 0 {
            group.history_since_ts
        } else {
            settings.history_since_ts
        };
        let Ok(projects) = client.fetch_projects_since(since_ts, 2).await else {
            return;
        };

        let known_ids = self.collect_known_cloud_ids(group.id, existing_logs).await;
        let dismissed: HashSet<&str> = group.dismissed_cloud_ids.iter().map(|s| s.as_str()).collect();
        let recently_handled = self.recently_handled_cloud_ids.read().await.clone();

        let pending: Vec<CloudProjectRecord> = projects
            .into_iter()
            .filter(|p| matches!(p.state, PrinterState::Completed | PrinterState::Cancelled))
            .filter(|p| !known_ids.contains(&p.project_id))
            .filter(|p| !recently_handled.contains(&p.project_id))
            .filter(|p| !dismissed.contains(p.project_id.as_str()))
            .collect();

        *self.pending_cloud_projects.write().await = pending.clone();
        self.notify_telegram_pending(&pending).await;
    }

    pub async fn notify_telegram_pending(&self, pending: &[CloudProjectRecord]) {
        let settings = self.settings.read().await.clone();
        let token = settings.telegram_bot_token.trim().to_string();
        let Some(chat_id) = settings.telegram_chat_id else {
            return;
        };
        if token.is_empty() || pending.is_empty() {
            return;
        }
        let members = self.group_members.read().await.clone();
        let users: Vec<String> = members.iter().map(|m| m.display_name.clone()).collect();
        let http = reqwest::Client::new();
        let already_notified = self.telegram_notified_ids.read().await.clone();

        for proj in pending.iter().take(10) {
            if already_notified.contains(&proj.project_id) {
                continue;
            }
            let text = format_cloud_project_message(proj, &users);
            let kb = build_assignment_keyboard(&proj.project_id, &users);
            if send_telegram_message(&http, &token, chat_id, &text, Some(kb))
                .await
                .is_some()
            {
                self.telegram_notified_ids
                    .write()
                    .await
                    .insert(proj.project_id.clone());
            }
        }
    }

    pub async fn refresh_cloud_history(&self) -> Result<Vec<CloudProjectRecord>> {
        let client = self.build_cloud_client().await?;
        let group = self
            .active_group
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow!("Nessun gruppo attivo"))?;
        let settings = self.settings.read().await.clone();
        let since_ts = if group.history_since_ts > 0 {
            group.history_since_ts
        } else {
            settings.history_since_ts
        };
        let projects = client.fetch_projects_since(since_ts, 2).await?;
        let existing_logs = self
            .offline_queue
            .load_cached_logs(group.id)
            .unwrap_or_default();
        let known_ids = self.collect_known_cloud_ids(group.id, &existing_logs).await;
        let dismissed: HashSet<&str> = group.dismissed_cloud_ids.iter().map(|s| s.as_str()).collect();
        let recently_handled = self.recently_handled_cloud_ids.read().await.clone();

        let pending: Vec<CloudProjectRecord> = projects
            .into_iter()
            .filter(|p| matches!(p.state, PrinterState::Completed | PrinterState::Cancelled))
            .filter(|p| !known_ids.contains(&p.project_id))
            .filter(|p| !recently_handled.contains(&p.project_id))
            .filter(|p| !dismissed.contains(p.project_id.as_str()))
            .collect();

        *self.pending_cloud_projects.write().await = pending.clone();
        self.notify_telegram_pending(&pending).await;
        Ok(pending)
    }

    pub async fn import_cloud_project(
        &self,
        project_id: &str,
        assignment: PrintAssignment,
        override_spool_id: Option<Uuid>,
        slot_spool_overrides: Option<BTreeMap<u8, Uuid>>,
    ) -> Result<()> {
        let proj = {
            let guard = self.pending_cloud_projects.read().await;
            guard
                .iter()
                .find(|p| p.project_id == project_id)
                .cloned()
                .ok_or_else(|| anyhow!("Stampa Cloud non trovata o già assegnata"))?
        };
        let group = self
            .active_group
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow!("Nessun gruppo attivo"))?;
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
            .ok_or_else(|| anyhow!("Sblocca il gruppo prima di importare"))?;

        let spools = self.spools.read().await.clone();
        let slot_history = self.slot_history.read().await.clone();
        let active_spools: Vec<Spool> = spools.iter().filter(|s| !s.archived).cloned().collect();
        if active_spools.is_empty() {
            return Err(anyhow!("Nessuna bobina attiva su cui registrare i grammi"));
        }

        let members = self.group_members.read().await.clone();
        let partner_uid = members
            .iter()
            .find(|m| m.user_id != sess.user_id)
            .map(|m| m.user_id);
        let user_display_name = members
            .iter()
            .find(|m| m.user_id == sess.user_id)
            .map(|m| m.display_name.clone())
            .unwrap_or_else(|| sess.email.clone());

        let status = if proj.state == PrinterState::Cancelled {
            PrintLogStatus::Cancelled
        } else {
            PrintLogStatus::Completed
        };

        let mut plans: Vec<SpoolDeductionPlan> = if !proj.materials.is_empty() {
            // Smart material + color + slot_history matching with optional per-slot user overrides
            let mut by_spool: BTreeMap<Uuid, (Spool, f64, f64)> = BTreeMap::new();
            for mat in &proj.materials {
                if mat.counted_grams <= 0.01 && mat.estimated_grams <= 0.01 {
                    continue;
                }
                let matched = slot_spool_overrides
                    .as_ref()
                    .and_then(|map| map.get(&mat.slot))
                    .and_then(|sid| active_spools.iter().find(|s| s.id == *sid))
                    .or_else(|| {
                        override_spool_id
                            .and_then(|sid| active_spools.iter().find(|s| s.id == sid))
                    })
                    .or_else(|| {
                        match_cloud_material_to_spool(
                            mat.slot,
                            &mat.material_type,
                            &mat.color_hex,
                            proj.created_at_ts,
                            &active_spools,
                            &slot_history,
                        )
                        .and_then(|res| active_spools.iter().find(|s| s.id == res.spool_id))
                    })
                    .unwrap_or(&active_spools[0]);
                let entry = by_spool
                    .entry(matched.id)
                    .or_insert_with(|| (matched.clone(), 0.0, 0.0));
                entry.1 += mat.estimated_grams.max(mat.counted_grams);
                entry.2 += mat.counted_grams;
            }
            if by_spool.is_empty() && proj.used_grams > 0.01 {
                let first_slot = proj.materials.first().map(|m| m.slot).unwrap_or(1);
                let target = slot_spool_overrides
                    .as_ref()
                    .and_then(|map| map.get(&first_slot))
                    .and_then(|sid| active_spools.iter().find(|s| s.id == *sid))
                    .or_else(|| {
                        override_spool_id
                            .and_then(|sid| active_spools.iter().find(|s| s.id == sid))
                    })
                    .or_else(|| {
                        proj.materials.first().and_then(|m| {
                            match_cloud_material_to_spool(
                                m.slot,
                                &m.material_type,
                                &m.color_hex,
                                proj.created_at_ts,
                                &active_spools,
                                &slot_history,
                            )
                            .and_then(|res| active_spools.iter().find(|s| s.id == res.spool_id))
                        })
                    })
                    .unwrap_or(&active_spools[0]);
                by_spool.insert(
                    target.id,
                    (
                        target.clone(),
                        proj.estimated_grams.max(proj.used_grams),
                        proj.used_grams,
                    ),
                );
            }
            by_spool
                .into_values()
                .map(|(sp, exp_sum, act_sum)| {
                    let actual = round2(act_sum);
                    let expected = round2(exp_sum.max(actual));
                    SpoolDeductionPlan {
                        spool_id: sp.id,
                        spool_name: sp.name,
                        ace_slot: sp.ace_slot,
                        expected_grams: expected,
                        actual_grams: actual,
                        saved_grams: round2((expected - actual).max(0.0)),
                        user_deductions: split_user_deductions(
                            actual,
                            assignment,
                            sess.user_id,
                            partner_uid,
                        ),
                    }
                })
                .collect()
        } else if let Some(sid) = override_spool_id.or_else(|| {
            let slot_1based = proj.active_slot.unwrap_or(0) + 1;
            slot_spool_overrides
                .as_ref()
                .and_then(|map| map.get(&slot_1based).copied())
        }) {
            let target = active_spools
                .iter()
                .find(|s| s.id == sid)
                .cloned()
                .ok_or_else(|| anyhow!("Bobina selezionata non trovata"))?;
            let actual = round2(proj.used_grams.max(0.0));
            let expected = round2(proj.estimated_grams.max(actual));
            vec![SpoolDeductionPlan {
                spool_id: target.id,
                spool_name: target.name.clone(),
                ace_slot: target.ace_slot,
                expected_grams: expected,
                actual_grams: actual,
                saved_grams: round2((expected - actual).max(0.0)),
                user_deductions: split_user_deductions(
                    actual,
                    assignment,
                    sess.user_id,
                    partner_uid,
                ),
            }]
        } else {
            let slot_1based = proj.active_slot.unwrap_or(0) + 1;
            let matched = match_cloud_material_to_spool(
                slot_1based,
                "",
                "",
                proj.created_at_ts,
                &active_spools,
                &slot_history,
            )
            .and_then(|res| active_spools.iter().find(|s| s.id == res.spool_id))
            .unwrap_or(&active_spools[0]);
            if proj.used_grams > 0.0 {
                let actual = round2(proj.used_grams);
                let expected = round2(proj.estimated_grams.max(actual));
                vec![SpoolDeductionPlan {
                    spool_id: matched.id,
                    spool_name: matched.name.clone(),
                    ace_slot: matched.ace_slot,
                    expected_grams: expected,
                    actual_grams: actual,
                    saved_grams: round2((expected - actual).max(0.0)),
                    user_deductions: split_user_deductions(
                        actual,
                        assignment,
                        sess.user_id,
                        partner_uid,
                    ),
                }]
            } else {
                Vec::new()
            }
        };

        // Always emit at least one log plan even when used_grams == 0 (e.g. 0%-cancelled print)
        if plans.is_empty() {
            let slot_1based = proj
                .materials
                .first()
                .map(|m| m.slot)
                .unwrap_or_else(|| proj.active_slot.unwrap_or(0) + 1);
            let fallback_spool = slot_spool_overrides
                .as_ref()
                .and_then(|map| map.get(&slot_1based))
                .and_then(|sid| active_spools.iter().find(|s| s.id == *sid))
                .or_else(|| {
                    override_spool_id
                        .and_then(|sid| active_spools.iter().find(|s| s.id == sid))
                })
                .or_else(|| {
                    proj.materials.first().and_then(|mat| {
                        match_cloud_material_to_spool(
                            mat.slot,
                            &mat.material_type,
                            &mat.color_hex,
                            proj.created_at_ts,
                            &active_spools,
                            &slot_history,
                        )
                        .and_then(|res| active_spools.iter().find(|s| s.id == res.spool_id))
                    })
                })
                .or_else(|| {
                    match_cloud_material_to_spool(
                        slot_1based,
                        "",
                        "",
                        proj.created_at_ts,
                        &active_spools,
                        &slot_history,
                    )
                    .and_then(|res| active_spools.iter().find(|s| s.id == res.spool_id))
                })
                .unwrap_or(&active_spools[0]);
            let expected = round2(proj.estimated_grams.max(0.0));
            plans.push(SpoolDeductionPlan {
                spool_id: fallback_spool.id,
                spool_name: fallback_spool.name.clone(),
                ace_slot: fallback_spool.ace_slot,
                expected_grams: expected,
                actual_grams: 0.0,
                saved_grams: expected,
                user_deductions: Vec::new(),
            });
        }

        let thumbnail_data_url = match proj.preview_url.as_deref() {
            Some(url) => fetch_thumbnail_data_url(url).await,
            None => None,
        };

        let mut optimistic_entries: Vec<DecryptedLogEntry> = Vec::with_capacity(plans.len());
        for plan in &plans {
            let mut slot_breakdown = BTreeMap::new();
            if let Some(slot_1based) = plan.ace_slot {
                slot_breakdown.insert(slot_1based.saturating_sub(1), plan.actual_grams);
            }
            let payload = PrintLogPayload {
                filename: proj.filename.clone(),
                total_layers: proj.total_layers,
                stopped_at_layer: if status == PrintLogStatus::Cancelled {
                    Some(proj.current_layer)
                } else {
                    None
                },
                slot_breakdown_grams: slot_breakdown,
                expected_grams: plan.expected_grams,
                actual_grams: plan.actual_grams,
                saved_grams: plan.saved_grams,
                assignment,
                stop_reason: if status == PrintLogStatus::Cancelled {
                    format!("Storico Cloud (stop {:.0}%)", proj.progress_pct)
                } else {
                    "Importata da storico Anycubic Cloud".to_string()
                },
                notes: "Sync Cloud".to_string(),
                undo_deductions: Some(plan.user_deductions.clone()),
                thumbnail_data_url: thumbnail_data_url.clone(),
            };
            let aad = format!("{}:{}", group.id, plan.spool_id);
            let blob = cipher.encrypt_json(&payload, aad.as_bytes())?;
            let log_id = Uuid::new_v4();
            let rpc = RecordUsageRpcPayload {
                p_log_id: log_id,
                p_group_id: group.id,
                p_spool_id: plan.spool_id,
                p_status: status.as_db_str().to_string(),
                p_grams_deducted: plan.actual_grams,
                p_encrypted_payload: blob.ciphertext_b64,
                p_nonce: blob.nonce_b64,
                p_deductions: plan.user_deductions.clone(),
                p_cloud_project_id: Some(proj.project_id.clone()),
            };
            self.offline_queue.enqueue_usage(&rpc)?;

            let mut spools_guard = self.spools.write().await;
            if let Some(s) = spools_guard.iter_mut().find(|s| s.id == plan.spool_id) {
                for d in &plan.user_deductions {
                    if let Some(q) = s.quotas.iter_mut().find(|q| q.user_id == d.user_id) {
                        q.remaining_grams = round2(q.remaining_grams - d.grams);
                    }
                }
            }

            optimistic_entries.push(DecryptedLogEntry {
                id: log_id,
                spool_id: plan.spool_id,
                spool_name: plan.spool_name.clone(),
                user_id: sess.user_id,
                user_display_name: user_display_name.clone(),
                status: status.as_db_str().to_string(),
                grams_deducted: plan.actual_grams,
                reverted_log_id: None,
                created_at: Utc::now(),
                payload: Some(payload),
                decrypt_error: None,
            });
        }

        if !optimistic_entries.is_empty() {
            let mut logs_guard = self.logs.write().await;
            optimistic_entries.append(&mut *logs_guard);
            *logs_guard = optimistic_entries;
        }

        self.recently_handled_cloud_ids
            .write()
            .await
            .insert(project_id.to_string());
        self.pending_cloud_projects
            .write()
            .await
            .retain(|p| p.project_id != project_id);
        self.sync_notify.notify_one();
        Ok(())
    }

    pub async fn dismiss_cloud_project(&self, project_id: &str) -> Result<()> {
        self.recently_handled_cloud_ids
            .write()
            .await
            .insert(project_id.to_string());
        let group = self
            .active_group
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow!("Nessun gruppo attivo"))?;
        let supa = self.supabase.read().await.clone();
        let updated_group = supa
            .dismiss_cloud_project(group.id, project_id)
            .await?;
        *self.active_group.write().await = Some(updated_group.clone());
        {
            let mut groups = self.groups.write().await;
            if let Some(slot) = groups.iter_mut().find(|g| g.id == updated_group.id) {
                *slot = updated_group;
            }
        }
        self.pending_cloud_projects
            .write()
            .await
            .retain(|p| p.project_id != project_id);
        Ok(())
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
                reverted_log_id: row.reverted_log_id,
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
        let _flush_guard = self.flush_lock.lock().await;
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
                    let err_msg = err.to_string();
                    let is_permanent = err_msg.contains("(400")
                        || err_msg.contains("(403")
                        || err_msg.contains("(404")
                        || err_msg.contains("(422")
                        || op.retry_count >= 10;
                    if is_permanent {
                        warn!(
                            "Operazione offline {} spostata in dead-letter dopo {} tentativi: {err_msg}",
                            op.log_id, op.retry_count
                        );
                        let _ = self.offline_queue.mark_dead_letter(op.log_id, &err_msg);
                    } else {
                        warn!("Sync coda offline rimandato per {}: {err_msg}", op.log_id);
                        let _ = self.offline_queue.mark_retry_error(op.log_id, &err_msg);
                    }
                }
            }
        }

        if synced_any {
            let group_opt = self.active_group.read().await.clone();
            if let Some(group) = group_opt {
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
        if self.recorded_job_signature.read().await.as_deref() == Some(sig.as_str()) {
            return;
        }

        if self.cipher.read().await.is_none() {
            warn!("Stampa terminata a gruppo bloccato: lascio signature libera per recupero al prossimo sblocco");
            return;
        }

        match self.record_finished_print(app, curr).await {
            Ok(()) => {
                *self.recorded_job_signature.write().await = Some(sig);
            }
            Err(err) => {
                error!("Errore registrazione stampa terminata: {err}");
            }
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
        if curr.is_mock || curr.token_expired || curr.last_error.is_some() {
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
        let _ace_guard = self.ace_sync_lock.lock().await;
        *self.last_ace_snapshot.write().await = Some((
            printer_name.to_string(),
            printer_online,
            ace_slots.to_vec(),
        ));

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
        // Pull fresh remote spools first so concurrent restarts/PCs never reconcile against a stale or empty local cache
        let _ = self.sync_from_remote(*group_id).await;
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
                    let partner_uid = members
                        .iter()
                        .find(|m| m.user_id != sess.user_id)
                        .map(|m| m.user_id);
                    let (quotas, partner_reserved) = build_partial_split_quotas(
                        DEFAULT_ACE_SPOOL_GRAMS,
                        DEFAULT_ACE_SPOOL_GRAMS,
                        SplitAllocationMode::Split5050,
                        None,
                        sess.user_id,
                        partner_uid,
                    );
                    supa.create_spool_with_quotas(
                        *group_id,
                        &name,
                        &material,
                        &color_hex,
                        DEFAULT_ACE_SPOOL_GRAMS,
                        Some(slot_index),
                        low_thr,
                        &quotas,
                        sku.as_deref(),
                        "ace_auto",
                        true,
                        partner_reserved,
                        None,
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

        let raw_map = self.active_gcode_map.read().await.clone();
        let map = raw_map.filter(|m| gcode_filenames_match(curr.filename.as_deref(), &m.filename));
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
                undo_deductions: Some(plan.user_deductions.clone()),
                thumbnail_data_url: map.as_ref().and_then(|m| m.thumbnail_data_url.clone()),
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
        let anycubic_token_configured = self.anycubic_token.read().await.is_some()
            || active_group
                .as_ref()
                .and_then(|g| g.encrypted_anycubic_token.as_ref())
                .is_some();
        let anycubic_token_updated_at = active_group
            .as_ref()
            .and_then(|g| g.anycubic_token_updated_at);
        let selected_printer_id = active_group
            .as_ref()
            .and_then(|g| g.selected_printer_id.clone());
        let cloud_printers = self.cloud_printers.read().await.clone();
        let active_print_claim = self.active_print_claim.read().await.clone();
        let spools = self.spools.read().await.clone();
        let slot_history = self.slot_history.read().await.clone();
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
        let friend_balance = session
            .as_ref()
            .map(|s| {
                let partner_uid = group_members
                    .iter()
                    .find(|m| m.user_id != s.user_id)
                    .map(|m| m.user_id);
                compute_friend_balance(&spools, s.user_id, partner_uid)
            })
            .unwrap_or_default();
        let last_auth_error = self.last_auth_error.read().await.clone();
        let autostart_enabled = is_autostart_enabled();
        let pending_sync_count = self.offline_queue.pending_count().unwrap_or(0);
        let dead_letter_count = self.offline_queue.dead_letter_count().unwrap_or(0);
        let pending_exit_after_print = self.pending_exit_after_print.load(Ordering::SeqCst);
        let pending_cloud_projects = self.pending_cloud_projects.read().await.clone();
        let available_update = self.available_update.read().await.clone();
        let last_sync_at = *self.last_sync_at.read().await;

        let hook_exe = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("spoolsplit-hook.exe")))
            .unwrap_or_else(|| PathBuf::from("spoolsplit-hook.exe"));
        let slicer_hook_status = inspect_default_slicer_hook_status();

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
            pending_cloud_projects,
            active_print_claim,
            spools,
            slot_history,
            logs,
            telemetry,
            active_gcode_map,
            print_assignment,
            pre_print_warnings,
            low_quota_alerts,
            friend_balance,
            last_auth_error,
            autostart_enabled,
            pending_sync_count,
            dead_letter_count,
            last_sync_at,
            pending_exit_after_print,
            hook_command: format!("\"{}\"", hook_exe.display()),
            slicer_hook_status,
            available_update,
        }
    }

    pub fn spawn_background_loops(&self, app: AppHandle) {
        // 1. Offline queue sync + session recovery + periodic 45s remote pull loop
        let app_sync = app.clone();
        let notify = self.sync_notify.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(20));
            let mut last_remote_pull = std::time::Instant::now();
            let mut last_cloud_reconcile: Option<std::time::Instant> = None;
            loop {
                tokio::select! {
                    _ = interval.tick() => {}
                    _ = notify.notified() => {}
                }
                let state = app_sync.state::<AppState>();
                let mut should_emit = false;

                let sess_opt = state.session.read().await.clone();
                if let Some(sess_curr) = sess_opt {
                    let supa = state.supabase.read().await.clone();
                    let needs_jwt_refresh = supa
                        .get_session()
                        .await
                        .map(|s| s.expires_at <= Utc::now() + ChronoDuration::seconds(60))
                        .unwrap_or(false);
                    let missing_groups = state.groups.read().await.is_empty();

                    if needs_jwt_refresh || missing_groups {
                        match supa.ensure_valid_jwt().await {
                            Ok(_) => {
                                let _ = state.refresh_groups_and_cache().await;
                                state.try_auto_unlock_active_group().await;
                                should_emit = true;
                            }
                            Err(err) => {
                                if err.downcast_ref::<InvalidRefreshTokenError>().is_some() {
                                    state.clear_authenticated_state(Some(sess_curr.user_id)).await;
                                    let _ = CredentialStore::clear_session();
                                    let _ = CredentialStore::clear_anycubic_token();
                                    *state.last_auth_error.write().await = Some(
                                        "Sessione scaduta o revocata: effettua nuovamente l'accesso."
                                            .to_string(),
                                    );
                                    should_emit = true;
                                }
                            }
                        }
                    }
                }

                let pending_before = state.offline_queue.pending_count().unwrap_or(0);
                if pending_before > 0 {
                    if let Err(err) = state.flush_offline_queue_once().await {
                        warn!("Sync periodica offline queue fallita: {err}");
                    } else {
                        should_emit = true;
                    }
                }

                if last_remote_pull.elapsed() >= std::time::Duration::from_secs(45) {
                    last_remote_pull = std::time::Instant::now();
                    let is_signed_in = state.session.read().await.is_some();
                    let is_unlocked = state.cipher.read().await.is_some();
                    if is_signed_in && is_unlocked {
                        let group_opt = state.active_group.read().await.clone();
                        if let Some(group) = group_opt {
                            if state.sync_from_remote(group.id).await.is_ok() {
                                should_emit = true;
                            }
                            let should_reconcile = last_cloud_reconcile
                                .map(|t| t.elapsed() >= std::time::Duration::from_secs(120))
                                .unwrap_or(true);
                            if should_reconcile {
                                last_cloud_reconcile = Some(std::time::Instant::now());
                                if let Ok(cached_logs) = state.offline_queue.load_cached_logs(group.id) {
                                    let _ = tokio::time::timeout(
                                        std::time::Duration::from_secs(12),
                                        state.reconcile_recent_cloud_projects(&cached_logs),
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                }

                if should_emit {
                    let snap = state.snapshot().await;
                    let _ = app_sync.emit("state:updated", &snap);
                }
            }
        });

        // 2. Printer telemetry transition monitor
        let app_tel = app.clone();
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

        // 3. Telegram bot long-polling loop (if bot token configured)
        let app_tg = app.clone();
        tokio::spawn(async move {
            let http = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(25))
                .build()
                .unwrap_or_default();
            let mut offset: i64 = 0;
            loop {
                let state = app_tg.state::<AppState>();
                let settings = state.settings.read().await.clone();
                let token = settings.telegram_bot_token.trim().to_string();
                if token.is_empty() {
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    continue;
                }
                let updates = fetch_telegram_updates(&http, &token, offset).await;
                if updates.is_empty() {
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
                for upd in updates {
                    if let Some(uid) = upd.get("update_id").and_then(|v| v.as_i64()) {
                        offset = offset.max(uid + 1);
                    }
                    if let Some(cb) = upd.get("callback_query") {
                        let cb_id = cb.get("id").and_then(|v| v.as_str()).unwrap_or("");
                        let data = cb.get("data").and_then(|v| v.as_str()).unwrap_or("");
                        let msg_id = cb
                            .get("message")
                            .and_then(|m| m.get("message_id"))
                            .and_then(|v| v.as_i64());
                        let chat_id = cb
                            .get("message")
                            .and_then(|m| m.get("chat"))
                            .and_then(|c| c.get("id"))
                            .and_then(|v| v.as_i64());
                        let parts: Vec<&str> = data.split('|').collect();
                        if parts.len() == 3 && parts[0] == "sp" {
                            let action = parts[1];
                            let pid = parts[2];
                            let res = match action {
                                "self" => state
                                    .import_cloud_project(pid, PrintAssignment::SelfUser, None, None)
                                    .await
                                    .map(|_| "✅ Assegnata a te!"),
                                "partner" => state
                                    .import_cloud_project(
                                        pid,
                                        PrintAssignment::PartnerUser,
                                        None,
                                        None,
                                    )
                                    .await
                                    .map(|_| "✅ Assegnata al tuo amico!"),
                                "split5050" => state
                                    .import_cloud_project(
                                        pid,
                                        PrintAssignment::Split5050,
                                        None,
                                        None,
                                    )
                                    .await
                                    .map(|_| "✅ Divisa 50/50!"),
                                "dismiss" => state
                                    .dismiss_cloud_project(pid)
                                    .await
                                    .map(|_| "❌ Stampa esclusa."),
                                _ => Ok("Comando ignorato"),
                            };
                            let reply_txt = match res {
                                Ok(t) => t.to_string(),
                                Err(e) => format!("⚠️ {e}"),
                            };
                            answer_callback(&http, &token, cb_id, &reply_txt).await;
                            if let (Some(cid), Some(mid)) = (chat_id, msg_id) {
                                edit_telegram_message(&http, &token, cid, mid, &reply_txt).await;
                            }
                            let snap = state.snapshot().await;
                            let _ = app_tg.emit("state:updated", &snap);
                        }
                    } else if let Some(msg) = upd.get("message") {
                        let chat_id = msg
                            .get("chat")
                            .and_then(|c| c.get("id"))
                            .and_then(|v| v.as_i64());
                        let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
                        if let Some(cid) = chat_id {
                            if settings.telegram_chat_id.is_none() {
                                state.settings.write().await.telegram_chat_id = Some(cid);
                                let _ = state.persist_settings().await;
                            }
                            let cmd = text.split_whitespace().next().unwrap_or("");
                            if cmd == "/start" || cmd == "/help" {
                                let help = format!(
                                    "👋 <b>SpoolSplit Telegram attivo!</b>\nChat ID: <code>{cid}</code>\nComandi: /bobine, /da_assegnare"
                                );
                                send_telegram_message(&http, &token, cid, &help, None).await;
                            } else if cmd == "/bobine" {
                                let spools = state.spools.read().await.clone();
                                let mut lines = vec!["🧵 <b>Bobine Condivise</b>".to_string()];
                                for s in spools.iter().filter(|s| !s.archived) {
                                    let q_txt: Vec<String> = s
                                        .quotas
                                        .iter()
                                        .map(|q| format!("{}: {:.1}g", q.display_name, q.remaining_grams))
                                        .collect();
                                    lines.push(format!(
                                        "• <b>{}</b> ({}) — {}",
                                        s.name,
                                        s.material,
                                        q_txt.join(" | ")
                                    ));
                                }
                                send_telegram_message(&http, &token, cid, &lines.join("\n"), None)
                                    .await;
                            } else if cmd == "/da_assegnare" {
                                let _ = state.refresh_cloud_history().await;
                                let pending = state.pending_cloud_projects.read().await.clone();
                                if pending.is_empty() {
                                    send_telegram_message(
                                        &http,
                                        &token,
                                        cid,
                                        "✨ Nessuna stampa da assegnare!",
                                        None,
                                    )
                                    .await;
                                } else {
                                    let users: Vec<String> = state
                                        .group_members
                                        .read()
                                        .await
                                        .iter()
                                        .map(|m| m.display_name.clone())
                                        .collect();
                                    for p in pending.iter().take(10) {
                                        let msg_txt = format_cloud_project_message(p, &users);
                                        let kb = build_assignment_keyboard(&p.project_id, &users);
                                        send_telegram_message(
                                            &http,
                                            &token,
                                            cid,
                                            &msg_txt,
                                            Some(kb),
                                        )
                                        .await;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        // 4. GitHub Releases update check
        let app_upd = app;
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(6)).await;
            let state = app_upd.state::<AppState>();
            if !state.settings.read().await.auto_check_updates {
                return;
            }
            if let Ok(info) = check_github_update().await {
                let is_avail = info.update_available;
                let latest = info.latest_version.clone();
                *state.available_update.write().await = Some(info);
                if is_avail {
                    let _ = app_upd
                        .notification()
                        .builder()
                        .title("Aggiornamento SpoolSplit disponibile")
                        .body(format!("È disponibile la versione v{latest} su GitHub."))
                        .show();
                    let snap = state.snapshot().await;
                    let _ = app_upd.emit("state:updated", &snap);
                }
            }
        });
    }
}

fn gcode_filenames_match(curr_fname: Option<&str>, map_fname: &str) -> bool {
    let Some(curr) = curr_fname.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return true;
    };
    let normalize = |raw: &str| -> String {
        let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw).trim();
        base.strip_suffix(".gcode.3mf")
            .or_else(|| base.strip_suffix(".gcode"))
            .or_else(|| base.strip_suffix(".gco"))
            .unwrap_or(base)
            .to_ascii_lowercase()
    };
    let a = normalize(curr);
    let b = normalize(map_fname);
    if a.is_empty() || b.is_empty() {
        return true;
    }
    a == b || a.contains(&b) || b.contains(&a)
}

fn load_settings_from_disk() -> AppSettings {
    let path = data_dir().join("settings.json");
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(mut parsed) = serde_json::from_str::<AppSettings>(&raw) {
            if parsed.history_since_ts == 1_765_386_045 {
                parsed.history_since_ts = DEFAULT_HISTORY_SINCE_TS;
            }
            return parsed;
        }
    }
    AppSettings::default()
}

pub fn default_quotas_for_group(
    total_grams: f64,
    my_uid: Uuid,
    members: &[GroupMemberRecord],
) -> Vec<QuotaInitSpec> {
    let partner_uid = members.iter().find(|m| m.user_id != my_uid).map(|m| m.user_id);
    build_partial_split_quotas(
        total_grams,
        total_grams,
        SplitAllocationMode::Split5050,
        None,
        my_uid,
        partner_uid,
    )
    .0
}

pub fn is_autostart_enabled() -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "SpoolSplit",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        matches!(out, Ok(o) if o.status.success())
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

pub fn set_autostart_enabled(enabled: bool) -> Result<bool> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if enabled {
            let exe = std::env::current_exe()?;
            let val = format!("\"{}\" --autostart", exe.display());
            let out = std::process::Command::new("reg")
                .args([
                    "add",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "SpoolSplit",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &val,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()?;
            if !out.status.success() {
                return Err(anyhow!(
                    "Impossibile attivare avvio automatico: {}",
                    String::from_utf8_lossy(&out.stderr)
                ));
            }
            Ok(true)
        } else {
            let out = std::process::Command::new("reg")
                .args([
                    "delete",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "SpoolSplit",
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()?;
            if !out.status.success() && is_autostart_enabled() {
                return Err(anyhow!(
                    "Impossibile disattivare avvio automatico: {}",
                    String::from_utf8_lossy(&out.stderr)
                ));
            }
            Ok(false)
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::spool_engine::{SpoolQuota, UserDeduction};

    fn test_state(base_url: String, db_path: &std::path::Path) -> AppState {
        let settings = AppSettings {
            remember_group_key: false, // never touch OS keyring during tests
            ..Default::default()
        };
        let supabase = SupabaseClient::new(Some(base_url), None).unwrap();
        let offline_queue = OfflineQueue::open_at(db_path).unwrap();
        let (telemetry_tx, telemetry_rx) = watch::channel(PrinterTelemetry::default());
        let mock_controller = MockController::new(telemetry_tx.clone());

        AppState {
            settings: RwLock::new(settings),
            session: Arc::new(RwLock::new(None)),
            last_auth_error: RwLock::new(None),
            groups: RwLock::new(Vec::new()),
            active_group: RwLock::new(None),
            group_members: RwLock::new(Vec::new()),
            cipher: RwLock::new(None),
            anycubic_token: RwLock::new(None),
            cloud_printers: RwLock::new(Vec::new()),
            pending_cloud_projects: RwLock::new(Vec::new()),
            recently_handled_cloud_ids: RwLock::new(HashSet::new()),
            telegram_notified_ids: RwLock::new(HashSet::new()),
            active_print_claim: RwLock::new(None),
            spools: RwLock::new(Vec::new()),
            slot_history: RwLock::new(Vec::new()),
            logs: RwLock::new(Vec::new()),
            active_gcode_map: RwLock::new(None),
            print_assignment: RwLock::new(PrintAssignment::SelfUser),
            pre_print_warnings: RwLock::new(Vec::new()),
            telemetry_tx,
            telemetry_rx,
            mock_controller,
            supabase: RwLock::new(supabase),
            offline_queue,
            linked_slicer_pid: RwLock::new(None),
            printer_task_shutdown: RwLock::new(None),
            sync_notify: Arc::new(Notify::new()),
            pending_exit_after_print: AtomicBool::new(false),
            recorded_job_signature: RwLock::new(None),
            app_handle_slot: RwLock::new(None),
            last_live_telemetry_push: RwLock::new(None),
            last_ace_snapshot: RwLock::new(None),
            ace_sync_lock: tokio::sync::Mutex::new(()),
            flush_lock: tokio::sync::Mutex::new(()),
            available_update: RwLock::new(None),
            last_sync_at: RwLock::new(None),
        }
    }

    #[tokio::test]
    async fn revoked_refresh_token_clears_zombie_session_and_sets_auth_error() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await;
                let body = r#"{"error":"invalid_grant"}"#;
                let resp = format!(
                    "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let tmp = std::env::temp_dir().join(format!("spoolsplit_zombie_{}.db", Uuid::new_v4()));
        let state = test_state(format!("http://{addr}"), &tmp);
        let cleared = Arc::new(AtomicBool::new(false));
        let cleared_ref = cleared.clone();

        state
            .restore_from_compact_session(
                SavedSessionCompact {
                    refresh_token: "revoked_tok".to_string(),
                    user_id: Uuid::new_v4(),
                    email: "marco@example.com".to_string(),
                },
                move || {
                    cleared_ref.store(true, Ordering::SeqCst);
                },
            )
            .await;

        assert!(cleared.load(Ordering::SeqCst));
        assert!(state.session.read().await.is_none());
        assert!(state.cipher.read().await.is_none());
        assert!(state.active_group.read().await.is_none());
        assert!(state.groups.read().await.is_empty());
        assert!(state.spools.read().await.is_empty());
        assert!(state.last_auth_error.read().await.is_some());
        let _ = std::fs::remove_file(tmp);
    }

    #[tokio::test]
    async fn offline_restart_loads_cached_groups_members_and_spools_without_clearing_session() {
        let tmp = std::env::temp_dir().join(format!("spoolsplit_offline_{}.db", Uuid::new_v4()));
        // Bind and immediately drop listener so port refuses connections (simulating offline)
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);

        let user_id = Uuid::new_v4();
        let group_id = Uuid::new_v4();
        let spool_id = Uuid::new_v4();
        let state = test_state(format!("http://{addr}"), &tmp);

        state
            .offline_queue
            .save_cached_groups(
                user_id,
                &[GroupRecord {
                    id: group_id,
                    name: "Kobra Offline".to_string(),
                    invite_code: "OFF12345".to_string(),
                    kdf_salt: "c3Bvb2xzcGxpdHNhbHQxNg==".to_string(),
                    key_canary: None,
                    key_canary_nonce: None,
                    created_by: user_id,
                    created_at: Utc::now(),
                    encrypted_anycubic_token: None,
                    anycubic_token_nonce: None,
                    anycubic_token_updated_at: None,
                    selected_printer_id: None,
                    connected_printer_name: None,
                    connected_printer_online: false,
                    ace_slots_snapshot: vec![],
                    dismissed_cloud_ids: vec![],
                    history_since_ts: 1_796_922_045,
                }],
            )
            .unwrap();
        state
            .offline_queue
            .save_cached_group_members(
                group_id,
                &[GroupMemberRecord {
                    group_id,
                    user_id,
                    display_name: "Marco".to_string(),
                    role: "owner".to_string(),
                    joined_at: Utc::now(),
                }],
            )
            .unwrap();
        state
            .offline_queue
            .save_cached_spools(
                group_id,
                &[Spool {
                    id: spool_id,
                    group_id,
                    name: "PLA Bianco".to_string(),
                    material: "PLA".to_string(),
                    color_hex: "#FFFFFF".to_string(),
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
                        user_id,
                        display_name: "Marco".to_string(),
                        initial_grams: 500.0,
                        remaining_grams: 450.0,
                        updated_at: Utc::now(),
                    }],
                }],
            )
            .unwrap();

        let cleared = Arc::new(AtomicBool::new(false));
        let cleared_ref = cleared.clone();
        state
            .restore_from_compact_session(
                SavedSessionCompact {
                    refresh_token: "offline_tok".to_string(),
                    user_id,
                    email: "marco@example.com".to_string(),
                },
                move || {
                    cleared_ref.store(true, Ordering::SeqCst);
                },
            )
            .await;

        assert!(!cleared.load(Ordering::SeqCst));
        assert!(state.session.read().await.is_some());
        assert!(state.last_auth_error.read().await.is_none());
        assert_eq!(state.groups.read().await.len(), 1);
        assert_eq!(state.active_group.read().await.as_ref().unwrap().id, group_id);
        assert_eq!(state.spools.read().await.len(), 1);
        assert_eq!(state.spools.read().await[0].name, "PLA Bianco");
        let _ = std::fs::remove_file(tmp);
    }

    #[tokio::test]
    async fn sync_from_remote_does_not_double_deduct_pending_ops_on_offline_reload() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let user_id = Uuid::new_v4();
        let group_id = Uuid::new_v4();
        let spool_id = Uuid::new_v4();
        let now_str = Utc::now().to_rfc3339();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let body = {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    if req.contains("/rest/v1/groups") {
                        serde_json::json!([{
                            "id": group_id,
                            "name": "Gruppo Sync",
                            "invite_code": "SYNC1234",
                            "kdf_salt": "c3Bvb2xzcGxpdHNhbHQxNg==",
                            "key_canary": null,
                            "key_canary_nonce": null,
                            "created_by": user_id,
                            "created_at": now_str,
                            "dismissed_cloud_ids": [],
                            "history_since_ts": 1_796_922_045
                        }])
                        .to_string()
                    } else if req.contains("/rest/v1/group_members") {
                        serde_json::json!([{
                            "group_id": group_id,
                            "user_id": user_id,
                            "display_name": "Marco",
                            "role": "owner",
                            "joined_at": now_str
                        }])
                        .to_string()
                    } else if req.contains("/rest/v1/spools") {
                        serde_json::json!([{
                            "id": spool_id,
                            "group_id": group_id,
                            "name": "PETG Giallo",
                            "material": "PETG",
                            "color_hex": "#FFEC3D",
                            "initial_total_grams": 1000.0,
                            "ace_slot": 1,
                            "last_ace_slot": 1,
                            "ace_sku": null,
                            "source": "manual",
                            "low_threshold_grams": 50.0,
                            "archived": false,
                            "needs_setup": false,
                            "partner_reserved_remaining": 0.0,
                            "cost_eur": 19.99,
                            "updated_at": now_str,
                            "spool_quotas": [{
                                "id": Uuid::new_v4(),
                                "spool_id": spool_id,
                                "user_id": user_id,
                                "initial_grams": 500.0,
                                "remaining_grams": 500.0,
                                "updated_at": now_str
                            }]
                        }])
                        .to_string()
                    } else if req.contains("/rest/v1/encrypted_print_logs") {
                        "[]".to_string()
                    } else if req.contains("/rest/v1/active_print_claim") {
                        "[]".to_string()
                    } else {
                        "[]".to_string()
                    }
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let tmp = std::env::temp_dir().join(format!("spoolsplit_nodbl_{}.db", Uuid::new_v4()));
        let state = test_state(format!("http://{addr}"), &tmp);
        state
            .supabase
            .read()
            .await
            .set_session(Some(AuthSession {
                access_token: "eyJhbGciOiJIUzI1NiJ9.valid.sig".to_string(),
                refresh_token: "ref".to_string(),
                expires_at: Utc::now() + ChronoDuration::hours(1),
                user_id,
                email: "marco@example.com".to_string(),
            }))
            .await;

        // Pending offline deduction of 30g
        state
            .offline_queue
            .enqueue_usage(&RecordUsageRpcPayload {
                p_log_id: Uuid::new_v4(),
                p_group_id: group_id,
                p_spool_id: spool_id,
                p_status: "completed".to_string(),
                p_grams_deducted: 30.0,
                p_encrypted_payload: "ct".to_string(),
                p_nonce: "iv".to_string(),
                p_deductions: vec![UserDeduction {
                    user_id,
                    grams: 30.0,
                }],
                p_cloud_project_id: None,
            })
            .unwrap();

        state.sync_from_remote(group_id).await.unwrap();
        assert_eq!(state.spools.read().await[0].quotas[0].remaining_grams, 470.0);

        // Now simulate offline restart loading from SQLite cache: must STILL be 470g (not 440g!)
        state.load_offline_cache_for_user(user_id).await;
        assert_eq!(state.spools.read().await[0].quotas[0].remaining_grams, 470.0);
        let _ = std::fs::remove_file(tmp);
    }

    #[tokio::test]
    async fn import_cloud_project_0g_cancelled_creates_log_and_prevents_resurrection() {
        let tmp = std::env::temp_dir().join(format!("spoolsplit_imp0g_{}.db", Uuid::new_v4()));
        let state = test_state("http://127.0.0.1:1".to_string(), &tmp);

        let user_id = Uuid::new_v4();
        let group_id = Uuid::new_v4();
        let spool_id = Uuid::new_v4();

        state
            .supabase
            .read()
            .await
            .set_session(Some(AuthSession {
                access_token: "eyJhbGciOiJIUzI1NiJ9.valid.sig".to_string(),
                refresh_token: "ref".to_string(),
                expires_at: Utc::now() + ChronoDuration::hours(1),
                user_id,
                email: "marco@example.com".to_string(),
            }))
            .await;
        *state.session.write().await = state.supabase.read().await.get_session().await;

        let cipher = GroupCipher::derive_key("secret-pass", "c2FsdHNhbHRzYWx0c2FsdA==").unwrap();
        *state.cipher.write().await = Some(cipher);

        *state.active_group.write().await = Some(GroupRecord {
            id: group_id,
            name: "Kobra 3".to_string(),
            invite_code: "TEST1234".to_string(),
            kdf_salt: "c2FsdHNhbHRzYWx0c2FsdA==".to_string(),
            key_canary: None,
            key_canary_nonce: None,
            created_by: user_id,
            created_at: Utc::now(),
            encrypted_anycubic_token: None,
            anycubic_token_nonce: None,
            anycubic_token_updated_at: None,
            selected_printer_id: None,
            connected_printer_name: None,
            connected_printer_online: false,
            ace_slots_snapshot: Vec::new(),
            dismissed_cloud_ids: Vec::new(),
            history_since_ts: 1_796_922_045,
        });

        *state.group_members.write().await = vec![GroupMemberRecord {
            group_id,
            user_id,
            display_name: "Marco".to_string(),
            role: "owner".to_string(),
            joined_at: Utc::now(),
        }];

        *state.spools.write().await = vec![Spool {
            id: spool_id,
            group_id,
            name: "ACE #1 · PETG".to_string(),
            material: "PETG".to_string(),
            color_hex: "#212721".to_string(),
            initial_total_grams: 1000.0,
            ace_slot: Some(1),
            last_ace_slot: Some(1),
            ace_sku: None,
            source: "ace_auto".to_string(),
            low_threshold_grams: 50.0,
            archived: false,
            needs_setup: false,
            partner_reserved_remaining: None,
            cost_eur: None,
            updated_at: Utc::now(),
            quotas: vec![SpoolQuota {
                id: Uuid::new_v4(),
                spool_id,
                user_id,
                display_name: "Marco".to_string(),
                initial_grams: 500.0,
                remaining_grams: 500.0,
                updated_at: Utc::now(),
            }],
        }];

        *state.pending_cloud_projects.write().await = vec![CloudProjectRecord {
            project_id: "proj-0g".to_string(),
            filename: "failed_at_start.gcode".to_string(),
            state: PrinterState::Cancelled,
            current_layer: 0,
            total_layers: 100,
            progress_pct: 0.0,
            estimated_grams: 12.5,
            used_grams: 0.0,
            created_at_ts: 1_798_900_000,
            materials: Vec::new(),
            active_slot: Some(0),
            preview_url: None,
        }];

        state
            .import_cloud_project("proj-0g", PrintAssignment::SelfUser, None, None)
            .await
            .expect("0g import must succeed");

        assert!(state.pending_cloud_projects.read().await.is_empty());
        assert!(state
            .recently_handled_cloud_ids
            .read()
            .await
            .contains("proj-0g"));
        let logs = state.logs.read().await.clone();
        assert_eq!(logs.len(), 1);
        assert_eq!(
            logs[0].payload.as_ref().unwrap().filename,
            "failed_at_start.gcode"
        );
        assert_eq!(logs[0].grams_deducted, 0.0);
        assert_eq!(state.offline_queue.pending_count().unwrap(), 1);
        let _ = std::fs::remove_file(tmp);
    }

    #[tokio::test]
    async fn flush_offline_queue_triggers_sync_from_remote_without_deadlock() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let user_id = Uuid::new_v4();
        let group_id = Uuid::new_v4();
        let spool_id = Uuid::new_v4();
        let now_str = Utc::now().to_rfc3339();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let body = {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    if req.contains("/rest/v1/rpc/record_print_usage") {
                        "{}".to_string()
                    } else if req.contains("/rest/v1/groups") {
                        serde_json::json!([{
                            "id": group_id,
                            "name": "Kobra 3 Condivisa",
                            "invite_code": "NODEADLK",
                            "kdf_salt": "c2FsdHNhbHRzYWx0c2FsdA==",
                            "key_canary": null,
                            "key_canary_nonce": null,
                            "created_by": user_id,
                            "created_at": now_str,
                            "dismissed_cloud_ids": [],
                            "history_since_ts": 1_796_922_045
                        }])
                        .to_string()
                    } else if req.contains("/rest/v1/group_members") {
                        serde_json::json!([{
                            "group_id": group_id,
                            "user_id": user_id,
                            "display_name": "Marco",
                            "role": "owner",
                            "joined_at": now_str
                        }])
                        .to_string()
                    } else if req.contains("/rest/v1/spools") {
                        serde_json::json!([{
                            "id": spool_id,
                            "group_id": group_id,
                            "name": "ACE #1 · PETG",
                            "material": "PETG",
                            "color_hex": "#212721",
                            "initial_total_grams": 1000.0,
                            "ace_slot": 1,
                            "last_ace_slot": 1,
                            "ace_sku": null,
                            "source": "ace_auto",
                            "low_threshold_grams": 50.0,
                            "archived": false,
                            "needs_setup": false,
                            "partner_reserved_remaining": 0.0,
                            "cost_eur": null,
                            "updated_at": now_str,
                            "spool_quotas": [{
                                "id": Uuid::new_v4(),
                                "spool_id": spool_id,
                                "user_id": user_id,
                                "initial_grams": 500.0,
                                "remaining_grams": 500.0,
                                "updated_at": now_str
                            }]
                        }])
                        .to_string()
                    } else {
                        "[]".to_string()
                    }
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let tmp = std::env::temp_dir().join(format!("spoolsplit_nodl_{}.db", Uuid::new_v4()));
        let state = test_state(format!("http://{addr}"), &tmp);
        state
            .supabase
            .read()
            .await
            .set_session(Some(AuthSession {
                access_token: "eyJhbGciOiJIUzI1NiJ9.valid.sig".to_string(),
                refresh_token: "ref".to_string(),
                expires_at: Utc::now() + ChronoDuration::hours(1),
                user_id,
                email: "marco@example.com".to_string(),
            }))
            .await;
        *state.session.write().await = state.supabase.read().await.get_session().await;

        let cipher = GroupCipher::derive_key("secret-pass", "c2FsdHNhbHRzYWx0c2FsdA==").unwrap();
        *state.cipher.write().await = Some(cipher);

        *state.active_group.write().await = Some(GroupRecord {
            id: group_id,
            name: "Kobra 3 Condivisa".to_string(),
            invite_code: "NODEADLK".to_string(),
            kdf_salt: "c2FsdHNhbHRzYWx0c2FsdA==".to_string(),
            key_canary: None,
            key_canary_nonce: None,
            created_by: user_id,
            created_at: Utc::now(),
            encrypted_anycubic_token: None,
            anycubic_token_nonce: None,
            anycubic_token_updated_at: None,
            selected_printer_id: None,
            connected_printer_name: None,
            connected_printer_online: false,
            ace_slots_snapshot: Vec::new(),
            dismissed_cloud_ids: Vec::new(),
            history_since_ts: 1_796_922_045,
        });

        *state.group_members.write().await = vec![GroupMemberRecord {
            group_id,
            user_id,
            display_name: "Marco".to_string(),
            role: "owner".to_string(),
            joined_at: Utc::now(),
        }];

        *state.spools.write().await = vec![Spool {
            id: spool_id,
            group_id,
            name: "ACE #1 · PETG".to_string(),
            material: "PETG".to_string(),
            color_hex: "#212721".to_string(),
            initial_total_grams: 1000.0,
            ace_slot: Some(1),
            last_ace_slot: Some(1),
            ace_sku: None,
            source: "ace_auto".to_string(),
            low_threshold_grams: 50.0,
            archived: false,
            needs_setup: false,
            partner_reserved_remaining: None,
            cost_eur: None,
            updated_at: Utc::now(),
            quotas: vec![SpoolQuota {
                id: Uuid::new_v4(),
                spool_id,
                user_id,
                display_name: "Marco".to_string(),
                initial_grams: 500.0,
                remaining_grams: 500.0,
                updated_at: Utc::now(),
            }],
        }];

        *state.pending_cloud_projects.write().await = vec![
            CloudProjectRecord {
                project_id: "proj-dl-1".to_string(),
                filename: "first.gcode".to_string(),
                state: PrinterState::Completed,
                current_layer: 50,
                total_layers: 50,
                progress_pct: 100.0,
                estimated_grams: 10.0,
                used_grams: 10.0,
                created_at_ts: 1_798_900_000,
                materials: Vec::new(),
                active_slot: Some(0),
                preview_url: None,
            },
            CloudProjectRecord {
                project_id: "proj-dl-2".to_string(),
                filename: "second.gcode".to_string(),
                state: PrinterState::Completed,
                current_layer: 80,
                total_layers: 80,
                progress_pct: 100.0,
                estimated_grams: 20.0,
                used_grams: 20.0,
                created_at_ts: 1_798_900_100,
                materials: Vec::new(),
                active_slot: Some(0),
                preview_url: None,
            },
        ];

        // 1st import + flush -> sync_from_remote must NOT self-deadlock on active_group
        state
            .import_cloud_project("proj-dl-1", PrintAssignment::SelfUser, None, None)
            .await
            .unwrap();
        let flush1 = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            state.flush_offline_queue_once(),
        )
        .await;
        assert!(matches!(flush1, Ok(Ok(()))), "1st flush hung or failed: {:?}", flush1);
        assert_eq!(state.offline_queue.pending_count().unwrap(), 0);

        // 2nd import + flush + snapshot -> must remain responsive without any lock contention
        state
            .import_cloud_project("proj-dl-2", PrintAssignment::SelfUser, None, None)
            .await
            .unwrap();
        let flush2 = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            state.flush_offline_queue_once(),
        )
        .await;
        assert!(matches!(flush2, Ok(Ok(()))), "2nd flush hung or failed: {:?}", flush2);
        assert_eq!(state.offline_queue.pending_count().unwrap(), 0);

        let snap_res = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            state.snapshot(),
        )
        .await;
        assert!(snap_res.is_ok(), "snapshot() hung after flush");
        let _ = std::fs::remove_file(tmp);
    }

    #[tokio::test]
    async fn import_cloud_project_multicolor_uses_per_slot_overrides_and_deducts_both_spools() {
        let tmp = std::env::temp_dir().join(format!("spoolsplit_mcov_{}.db", Uuid::new_v4()));
        let state = test_state("http://127.0.0.1:1".to_string(), &tmp);

        let user_id = Uuid::new_v4();
        let partner_id = Uuid::new_v4();
        let group_id = Uuid::new_v4();
        let spool_black_id = Uuid::new_v4();
        let spool_yellow_id = Uuid::new_v4();

        state
            .supabase
            .read()
            .await
            .set_session(Some(AuthSession {
                access_token: "eyJhbGciOiJIUzI1NiJ9.valid.sig".to_string(),
                refresh_token: "ref".to_string(),
                expires_at: Utc::now() + ChronoDuration::hours(1),
                user_id,
                email: "marco@example.com".to_string(),
            }))
            .await;
        *state.session.write().await = state.supabase.read().await.get_session().await;
        *state.cipher.write().await = Some(
            GroupCipher::derive_key("secret-pass", "c2FsdHNhbHRzYWx0c2FsdA==").unwrap(),
        );
        *state.active_group.write().await = Some(GroupRecord {
            id: group_id,
            name: "Kobra 3".to_string(),
            invite_code: "MCOV1234".to_string(),
            kdf_salt: "c2FsdHNhbHRzYWx0c2FsdA==".to_string(),
            key_canary: None,
            key_canary_nonce: None,
            created_by: user_id,
            created_at: Utc::now(),
            encrypted_anycubic_token: None,
            anycubic_token_nonce: None,
            anycubic_token_updated_at: None,
            selected_printer_id: None,
            connected_printer_name: None,
            connected_printer_online: false,
            ace_slots_snapshot: Vec::new(),
            dismissed_cloud_ids: Vec::new(),
            history_since_ts: 1_796_922_045,
        });
        *state.group_members.write().await = vec![
            GroupMemberRecord {
                group_id,
                user_id,
                display_name: "Marco".to_string(),
                role: "owner".to_string(),
                joined_at: Utc::now(),
            },
            GroupMemberRecord {
                group_id,
                user_id: partner_id,
                display_name: "Amico".to_string(),
                role: "member".to_string(),
                joined_at: Utc::now(),
            },
        ];
        *state.spools.write().await = vec![
            Spool {
                id: spool_black_id,
                group_id,
                name: "ACE #1 · PETG Nero".to_string(),
                material: "PETG".to_string(),
                color_hex: "#212721".to_string(),
                initial_total_grams: 1000.0,
                ace_slot: Some(1),
                last_ace_slot: Some(1),
                ace_sku: None,
                source: "ace_auto".to_string(),
                low_threshold_grams: 50.0,
                archived: false,
                needs_setup: false,
                partner_reserved_remaining: None,
                cost_eur: None,
                updated_at: Utc::now(),
                quotas: vec![
                    SpoolQuota {
                        id: Uuid::new_v4(),
                        spool_id: spool_black_id,
                        user_id,
                        display_name: "Marco".to_string(),
                        initial_grams: 500.0,
                        remaining_grams: 500.0,
                        updated_at: Utc::now(),
                    },
                    SpoolQuota {
                        id: Uuid::new_v4(),
                        spool_id: spool_black_id,
                        user_id: partner_id,
                        display_name: "Amico".to_string(),
                        initial_grams: 500.0,
                        remaining_grams: 500.0,
                        updated_at: Utc::now(),
                    },
                ],
            },
            Spool {
                id: spool_yellow_id,
                group_id,
                name: "ACE #2 · PETG Giallo".to_string(),
                material: "PETG".to_string(),
                color_hex: "#FFEC3D".to_string(),
                initial_total_grams: 1000.0,
                ace_slot: Some(2),
                last_ace_slot: Some(2),
                ace_sku: None,
                source: "ace_auto".to_string(),
                low_threshold_grams: 50.0,
                archived: false,
                needs_setup: false,
                partner_reserved_remaining: None,
                cost_eur: None,
                updated_at: Utc::now(),
                quotas: vec![
                    SpoolQuota {
                        id: Uuid::new_v4(),
                        spool_id: spool_yellow_id,
                        user_id,
                        display_name: "Marco".to_string(),
                        initial_grams: 500.0,
                        remaining_grams: 500.0,
                        updated_at: Utc::now(),
                    },
                    SpoolQuota {
                        id: Uuid::new_v4(),
                        spool_id: spool_yellow_id,
                        user_id: partner_id,
                        display_name: "Amico".to_string(),
                        initial_grams: 500.0,
                        remaining_grams: 500.0,
                        updated_at: Utc::now(),
                    },
                ],
            },
        ];

        *state.pending_cloud_projects.write().await = vec![CloudProjectRecord {
            project_id: "proj-mc-ov".to_string(),
            filename: "bicolor.gcode".to_string(),
            state: PrinterState::Completed,
            current_layer: 100,
            total_layers: 100,
            progress_pct: 100.0,
            estimated_grams: 30.0,
            used_grams: 30.0,
            created_at_ts: 1_798_900_000,
            materials: vec![
                crate::printer::anycubic_cloud::CloudMaterialUsage {
                    slot: 1,
                    material_type: "PETG".to_string(),
                    color_hex: "#212721".to_string(),
                    estimated_grams: 12.0,
                    counted_grams: 12.0,
                },
                crate::printer::anycubic_cloud::CloudMaterialUsage {
                    slot: 3,
                    material_type: "PETG".to_string(),
                    color_hex: "#FFEC3D".to_string(),
                    estimated_grams: 18.0,
                    counted_grams: 18.0,
                },
            ],
            active_slot: Some(0),
            preview_url: None,
        }];

        let mut overrides = BTreeMap::new();
        overrides.insert(3u8, spool_yellow_id);

        state
            .import_cloud_project("proj-mc-ov", PrintAssignment::SelfUser, None, Some(overrides))
            .await
            .expect("multicolor import must succeed");

        let spools = state.spools.read().await.clone();
        let black = spools.iter().find(|s| s.id == spool_black_id).unwrap();
        let yellow = spools.iter().find(|s| s.id == spool_yellow_id).unwrap();
        assert_eq!(black.quota_for_user(user_id).unwrap().remaining_grams, 488.0);
        assert_eq!(yellow.quota_for_user(user_id).unwrap().remaining_grams, 482.0);
        assert_eq!(state.offline_queue.pending_count().unwrap(), 2);
        let _ = std::fs::remove_file(tmp);
    }
}
