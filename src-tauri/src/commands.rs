use crate::core::crypto::{
    AnycubicTokenSecret, CredentialStore, GroupCipher, SavedSessionCompact,
};
use crate::core::gcode_parser::{parse_gcode_file, parse_gcode_reader};
use crate::core::spool_engine::{
    build_partial_split_quotas, compute_friend_balance,
    compute_logged_print_deductions_for_spool, round2, LoggedPrintDeductionInput, PrintAssignment,
    PrintLogPayload, PrintLogStatus, SplitAllocationMode, UserDeduction,
};
use crate::lifecycle::slicer_watcher::discover_slicer_path;
use crate::printer::anycubic_cloud::{AnycubicPrinterSummary, CloudDiagnosticReport};
use crate::state::{
    set_autostart_enabled as apply_autostart, AppSettings, AppState, BootstrapSnapshot,
    DecryptedLogEntry,
};
use crate::supabase_sync::client::{GroupRecord, RecordUsageRpcPayload, SupabaseClient};
use crate::supabase_sync::offline_queue::OfflineQueue;
use std::collections::BTreeMap;
use std::io::Cursor;
use std::path::PathBuf;
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager, State};
use tracing::error;
use uuid::Uuid;

#[tauri::command]
pub async fn get_bootstrap_state(state: State<'_, AppState>) -> Result<BootstrapSnapshot, String> {
    Ok(state.snapshot().await)
}

#[tauri::command]
pub async fn auth_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<BootstrapSnapshot, String> {
    let supa = state.supabase.read().await.clone();
    let sess = supa.sign_in(&email, &password).await.map_err(|e| e.to_string())?;
    *state.session.write().await = Some(sess.clone());
    *state.last_auth_error.write().await = None;
    let compact = SavedSessionCompact {
        refresh_token: sess.refresh_token.clone(),
        user_id: sess.user_id,
        email: sess.email.clone(),
    };
    if let Err(err) = CredentialStore::save_session_compact(&compact) {
        error!("Salvataggio sessione al login fallito: {err}");
    }
    state
        .refresh_groups_and_cache()
        .await
        .map_err(|e| e.to_string())?;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn auth_sign_up(
    app: AppHandle,
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<Option<BootstrapSnapshot>, String> {
    let supa = state.supabase.read().await.clone();
    let sess_opt = supa.sign_up(&email, &password).await.map_err(|e| e.to_string())?;
    if let Some(sess) = sess_opt {
        *state.session.write().await = Some(sess.clone());
        *state.last_auth_error.write().await = None;
        let compact = SavedSessionCompact {
            refresh_token: sess.refresh_token.clone(),
            user_id: sess.user_id,
            email: sess.email.clone(),
        };
        if let Err(err) = CredentialStore::save_session_compact(&compact) {
            error!("Salvataggio sessione alla registrazione fallito: {err}");
        }
        let _ = state.refresh_groups_and_cache().await;
        let snap = state.snapshot().await;
        let _ = app.emit("state:updated", &snap);
        return Ok(Some(snap));
    }
    Ok(None)
}

#[tauri::command]
pub async fn auth_sign_out(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapSnapshot, String> {
    let prev_uid = state.session.read().await.as_ref().map(|s| s.user_id);
    *state.last_auth_error.write().await = None;
    state.clear_authenticated_state(prev_uid).await;
    let _ = CredentialStore::clear_session();
    let _ = CredentialStore::clear_anycubic_token();
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn create_group(
    app: AppHandle,
    state: State<'_, AppState>,
    group_name: String,
    display_name: String,
    passphrase: String,
    remember_key: Option<bool>,
) -> Result<BootstrapSnapshot, String> {
    let kdf_salt = GroupCipher::generate_kdf_salt();
    let cipher = GroupCipher::derive_key(&passphrase, &kdf_salt).map_err(|e| e.to_string())?;

    let supa = state.supabase.read().await.clone();
    let mut group = supa
        .create_group(&group_name, &kdf_salt, &display_name)
        .await
        .map_err(|e| e.to_string())?;

    let canary = cipher.create_canary(group.id).map_err(|e| e.to_string())?;
    if let Ok(updated) = supa
        .set_group_key_canary(group.id, &canary.ciphertext_b64, &canary.nonce_b64)
        .await
    {
        group = updated;
    }

    if let Some(remember) = remember_key {
        state.settings.write().await.remember_group_key = remember;
    }
    let should_remember = state.settings.read().await.remember_group_key;
    if should_remember {
        let sess_opt = state.session.read().await.clone();
        if let Some(sess) = sess_opt {
            if let Err(err) =
                CredentialStore::save_group_key(sess.user_id, group.id, &cipher.export_key_b64())
            {
                error!("Salvataggio chiave gruppo fallito: {err}");
            }
        }
    }

    *state.cipher.write().await = Some(cipher);
    *state.active_group.write().await = Some(group.clone());
    state.settings.write().await.active_group_id = Some(group.id);
    let _ = state.persist_settings().await;

    state
        .refresh_groups_and_cache()
        .await
        .map_err(|e| e.to_string())?;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

async fn verify_or_upgrade_group_canary(
    supa: &SupabaseClient,
    offline_queue: &OfflineQueue,
    cipher: &GroupCipher,
    mut group: GroupRecord,
) -> Result<GroupRecord, String> {
    if let (Some(canary_b64), Some(nonce_b64)) =
        (group.key_canary.as_deref(), group.key_canary_nonce.as_deref())
    {
        cipher
            .verify_canary(group.id, canary_b64, nonce_b64)
            .map_err(|e| e.to_string())?;
        return Ok(group);
    }

    // Legacy group without canary: validate against an existing encrypted log or token BEFORE setting canary
    let existing_logs = match supa.fetch_encrypted_logs(group.id).await {
        Ok(rows) => rows,
        Err(_) => offline_queue.load_cached_logs(group.id).unwrap_or_default(),
    };
    if let Some(sample) = existing_logs.first() {
        let aad = format!("{}:{}", sample.group_id, sample.spool_id);
        let blob = crate::core::crypto::EncryptedBlob {
            ciphertext_b64: sample.encrypted_payload.clone(),
            nonce_b64: sample.nonce.clone(),
        };
        cipher
            .decrypt_json::<PrintLogPayload>(&blob, aad.as_bytes())
            .map_err(|_| {
                "Passphrase errata: impossibile decifrare i log esistenti del gruppo.".to_string()
            })?;
    } else if let (Some(enc_tok), Some(tok_nonce)) = (
        group.encrypted_anycubic_token.as_ref(),
        group.anycubic_token_nonce.as_ref(),
    ) {
        let aad = format!("{}:anycubic_token", group.id);
        let blob = crate::core::crypto::EncryptedBlob {
            ciphertext_b64: enc_tok.clone(),
            nonce_b64: tok_nonce.clone(),
        };
        cipher
            .decrypt_json::<AnycubicTokenSecret>(&blob, aad.as_bytes())
            .map_err(|_| {
                "Passphrase errata: impossibile decifrare il token Anycubic del gruppo."
                    .to_string()
            })?;
    }

    if let Ok(canary) = cipher.create_canary(group.id) {
        if let Ok(updated) = supa
            .set_group_key_canary(group.id, &canary.ciphertext_b64, &canary.nonce_b64)
            .await
        {
            group = updated;
        }
    }
    Ok(group)
}

#[tauri::command]
pub async fn join_group(
    app: AppHandle,
    state: State<'_, AppState>,
    invite_code: String,
    display_name: String,
    passphrase: String,
    remember_key: Option<bool>,
) -> Result<BootstrapSnapshot, String> {
    let supa = state.supabase.read().await.clone();
    let group = supa
        .join_group(&invite_code, &display_name)
        .await
        .map_err(|e| e.to_string())?;

    *state.active_group.write().await = Some(group.clone());
    state.settings.write().await.active_group_id = Some(group.id);
    let _ = state.persist_settings().await;

    let cipher =
        GroupCipher::derive_key(&passphrase, &group.kdf_salt).map_err(|e| e.to_string())?;
    let group = verify_or_upgrade_group_canary(&supa, &state.offline_queue, &cipher, group).await?;

    if let Some(remember) = remember_key {
        state.settings.write().await.remember_group_key = remember;
    }
    let should_remember = state.settings.read().await.remember_group_key;
    if should_remember {
        let sess_opt = state.session.read().await.clone();
        if let Some(sess) = sess_opt {
            if let Err(err) =
                CredentialStore::save_group_key(sess.user_id, group.id, &cipher.export_key_b64())
            {
                error!("Salvataggio chiave gruppo fallito: {err}");
            }
        }
    }

    *state.cipher.write().await = Some(cipher);
    *state.active_group.write().await = Some(group.clone());
    state.try_decrypt_and_apply_group_token(&group).await;

    state
        .refresh_groups_and_cache()
        .await
        .map_err(|e| e.to_string())?;
    let use_mock = state.settings.read().await.use_mock_printer;
    if !use_mock {
        state.restart_printer_monitor(app.clone()).await;
    }
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn unlock_group(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: Uuid,
    passphrase: String,
    remember_key: Option<bool>,
) -> Result<BootstrapSnapshot, String> {
    let groups = state.groups.read().await.clone();
    let group = groups
        .into_iter()
        .find(|g| g.id == group_id)
        .ok_or_else(|| "Gruppo non trovato".to_string())?;

    let cipher =
        GroupCipher::derive_key(&passphrase, &group.kdf_salt).map_err(|e| e.to_string())?;
    let supa = state.supabase.read().await.clone();

    let group = verify_or_upgrade_group_canary(&supa, &state.offline_queue, &cipher, group).await?;

    if let Some(remember) = remember_key {
        state.settings.write().await.remember_group_key = remember;
    }
    let should_remember = state.settings.read().await.remember_group_key;
    if should_remember {
        let sess_opt = state.session.read().await.clone();
        if let Some(sess) = sess_opt {
            if let Err(err) =
                CredentialStore::save_group_key(sess.user_id, group.id, &cipher.export_key_b64())
            {
                error!("Salvataggio chiave gruppo fallito: {err}");
            }
        }
    } else {
        let sess_opt = state.session.read().await.clone();
        if let Some(sess) = sess_opt {
            let _ = CredentialStore::clear_group_key(sess.user_id, group.id);
        }
    }

    *state.cipher.write().await = Some(cipher);
    *state.active_group.write().await = Some(group.clone());
    state.settings.write().await.active_group_id = Some(group.id);
    let _ = state.persist_settings().await;

    let _ = state.sync_from_remote(group.id).await;
    let use_mock = state.settings.read().await.use_mock_printer;
    if !use_mock {
        state.restart_printer_monitor(app.clone()).await;
    }
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn lock_group(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapSnapshot, String> {
    let sess_opt = state.session.read().await.clone();
    let group_opt = state.active_group.read().await.clone();
    *state.cipher.write().await = None;

    if let (Some(sess), Some(group)) = (sess_opt, group_opt) {
        if let Err(err) = CredentialStore::clear_group_key(sess.user_id, group.id) {
            error!("Rimozione chiave gruppo salvata fallita: {err}");
        }
        if let Ok(cached_logs) = state.offline_queue.load_cached_logs(group.id) {
            state.rebuild_decrypted_logs(&cached_logs).await;
        }
    }

    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn switch_group(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: Uuid,
) -> Result<BootstrapSnapshot, String> {
    let groups = state.groups.read().await.clone();
    let target = groups
        .into_iter()
        .find(|g| g.id == group_id)
        .ok_or_else(|| "Gruppo non trovato".to_string())?;

    *state.cipher.write().await = None;
    *state.anycubic_token.write().await = None;
    *state.active_print_claim.write().await = None;
    *state.active_group.write().await = Some(target.clone());
    state.settings.write().await.active_group_id = Some(target.id);
    let _ = state.persist_settings().await;

    state.try_auto_unlock_active_group().await;
    let _ = state.sync_from_remote(target.id).await;
    let use_mock = state.settings.read().await.use_mock_printer;
    if !use_mock {
        state.restart_printer_monitor(app.clone()).await;
    }

    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn sync_now(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapSnapshot, String> {
    state
        .flush_offline_queue_once()
        .await
        .map_err(|e| e.to_string())?;
    let group_opt = state.active_group.read().await.clone();
    if let Some(group) = group_opt {
        state
            .sync_from_remote(group.id)
            .await
            .map_err(|e| e.to_string())?;
    }
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn create_spool(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    material: String,
    color_hex: String,
    initial_total_grams: f64,
    ace_slot: Option<u8>,
    low_threshold_grams: f64,
    my_initial_grams: Option<f64>,
    actual_remaining_grams: Option<f64>,
    split_mode: Option<SplitAllocationMode>,
    needs_setup: Option<bool>,
    cost_eur: Option<f64>,
) -> Result<BootstrapSnapshot, String> {
    if let Some(c) = cost_eur {
        if !c.is_finite() || c < 0.0 || c > 10_000.0 {
            return Err("Costo bobina non valido".to_string());
        }
    }
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Seleziona o crea un gruppo prima".to_string())?;
    let sess = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Non autenticato".to_string())?;
    let members = state.group_members.read().await.clone();
    let partner_uid = members
        .iter()
        .find(|m| m.user_id != sess.user_id)
        .map(|m| m.user_id);

    let actual_rem = actual_remaining_grams.unwrap_or(initial_total_grams).max(0.0);
    let mode = split_mode.unwrap_or_else(|| {
        if my_initial_grams.is_some() {
            SplitAllocationMode::Custom
        } else {
            SplitAllocationMode::Split5050
        }
    });

    let (quotas, partner_reserved) = build_partial_split_quotas(
        initial_total_grams,
        actual_rem,
        mode,
        my_initial_grams,
        sess.user_id,
        partner_uid,
    );

    let supa = state.supabase.read().await.clone();
    supa.create_spool_with_quotas(
        group.id,
        &name,
        &material,
        &color_hex,
        initial_total_grams,
        ace_slot,
        low_threshold_grams,
        &quotas,
        None,
        "manual",
        needs_setup.unwrap_or(false),
        partner_reserved,
        cost_eur.map(round2),
    )
    .await
    .map_err(|e| e.to_string())?;

    state
        .sync_from_remote(group.id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn update_spool(
    app: AppHandle,
    state: State<'_, AppState>,
    spool_id: Uuid,
    ace_slot: Option<u8>,
    low_threshold_grams: f64,
    archived: bool,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let existing = state
        .spools
        .read()
        .await
        .iter()
        .find(|s| s.id == spool_id)
        .cloned();
    let supa = state.supabase.read().await.clone();

    if existing.as_ref().map(|s| s.ace_slot) != Some(ace_slot) {
        supa.move_spool_slot(spool_id, ace_slot)
            .await
            .map_err(|e| e.to_string())?;
    }
    supa.update_spool_threshold_and_archived(spool_id, low_threshold_grams, archived)
        .await
        .map_err(|e| e.to_string())?;

    state
        .sync_from_remote(group.id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn update_spool_details(
    app: AppHandle,
    state: State<'_, AppState>,
    spool_id: Uuid,
    name: String,
    material: String,
    color_hex: String,
    initial_total_grams: f64,
    ace_slot: Option<u8>,
    low_threshold_grams: f64,
    needs_setup: Option<bool>,
    cost_eur: Option<f64>,
) -> Result<BootstrapSnapshot, String> {
    if let Some(c) = cost_eur {
        if !c.is_finite() || c < 0.0 || c > 10_000.0 {
            return Err("Costo bobina non valido".to_string());
        }
    }
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let existing = state
        .spools
        .read()
        .await
        .iter()
        .find(|s| s.id == spool_id)
        .cloned();
    let supa = state.supabase.read().await.clone();

    if existing.as_ref().map(|s| s.ace_slot) != Some(ace_slot) {
        supa.move_spool_slot(spool_id, ace_slot)
            .await
            .map_err(|e| e.to_string())?;
    }

    supa.update_spool_details(
        spool_id,
        &name,
        &material,
        &color_hex,
        initial_total_grams,
        low_threshold_grams,
        needs_setup.unwrap_or(false),
        cost_eur.map(round2),
    )
    .await
    .map_err(|e| e.to_string())?;

    state
        .sync_from_remote(group.id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn calibrate_spool(
    app: AppHandle,
    state: State<'_, AppState>,
    spool_id: Uuid,
    nominal_total_grams: f64,
    actual_remaining_grams: f64,
    split_mode: SplitAllocationMode,
    custom_my_remaining: Option<f64>,
    notes: Option<String>,
    replay_logged_prints: Option<bool>,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let sess = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Non autenticato".to_string())?;
    let cipher = state
        .cipher
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sblocca prima il gruppo con la passphrase".to_string())?;
    let members = state.group_members.read().await.clone();
    let partner_uid = members
        .iter()
        .find(|m| m.user_id != sess.user_id)
        .map(|m| m.user_id);

    let spools_snapshot = state.spools.read().await.clone();
    let existing_spool = spools_snapshot.iter().find(|s| s.id == spool_id).cloned();
    let prev_total: f64 = existing_spool
        .as_ref()
        .map(|s| s.total_remaining_grams())
        .unwrap_or(0.0);

    let (mut quotas, partner_reserved) = build_partial_split_quotas(
        nominal_total_grams,
        actual_remaining_grams,
        split_mode,
        custom_my_remaining,
        sess.user_id,
        partner_uid,
    );

    let should_replay = replay_logged_prints.unwrap_or(false);
    let mut logged_by_user: BTreeMap<Uuid, f64> = BTreeMap::new();
    if should_replay {
        let logs_snap = state.logs.read().await.clone();
        let inputs: Vec<LoggedPrintDeductionInput> = logs_snap
            .into_iter()
            .map(|l| LoggedPrintDeductionInput {
                id: l.id,
                spool_id: l.spool_id,
                user_id: l.user_id,
                status: l.status,
                grams_deducted: l.grams_deducted,
                reverted_log_id: l.reverted_log_id,
                payload: l.payload,
            })
            .collect();
        let member_ids: Vec<Uuid> = members.iter().map(|m| m.user_id).collect();
        logged_by_user = compute_logged_print_deductions_for_spool(spool_id, &inputs, &member_ids);

        for q in &mut quotas {
            // Starting level entered by user is the initial quota before already-logged prints
            q.initial_grams = q.remaining_grams;
            let spent = logged_by_user.get(&q.user_id).copied().unwrap_or(0.0);
            q.remaining_grams = round2(q.remaining_grams - spent);
        }
    }

    let final_total: f64 = round2(quotas.iter().map(|q| q.remaining_grams).sum());
    let exceeds_existing_initial = existing_spool
        .as_ref()
        .map(|s| {
            quotas.iter().any(|q| {
                s.quota_for_user(q.user_id)
                    .map(|eq| q.remaining_grams > eq.initial_grams + 0.01)
                    .unwrap_or(false)
            })
        })
        .unwrap_or(true);
    let nominal_changed = existing_spool
        .as_ref()
        .map(|s| (nominal_total_grams - s.initial_total_grams).abs() > 0.01)
        .unwrap_or(true);
    let preserve_initial = !should_replay
        && !nominal_changed
        && !exceeds_existing_initial
        && existing_spool.as_ref().map(|s| !s.needs_setup).unwrap_or(false);

    let delta_total = round2(prev_total - final_total);
    let undo_deductions: Vec<UserDeduction> = quotas
        .iter()
        .filter_map(|q| {
            let prev_rem = existing_spool
                .as_ref()
                .and_then(|s| s.quota_for_user(q.user_id))
                .map(|pq| pq.remaining_grams)
                .unwrap_or(0.0);
            let d = round2(prev_rem - q.remaining_grams);
            if d.abs() > 0.001 {
                Some(UserDeduction {
                    user_id: q.user_id,
                    grams: d,
                })
            } else {
                None
            }
        })
        .collect();

    let spent_total: f64 = round2(logged_by_user.values().sum());
    let log_id = Uuid::new_v4();
    let payload = PrintLogPayload {
        filename: "Calibrazione bobina".to_string(),
        total_layers: 0,
        stopped_at_layer: None,
        slot_breakdown_grams: BTreeMap::new(),
        expected_grams: delta_total,
        actual_grams: delta_total,
        saved_grams: 0.0,
        assignment: match split_mode {
            SplitAllocationMode::AllMine => PrintAssignment::SelfUser,
            SplitAllocationMode::AllPartner => PrintAssignment::PartnerUser,
            _ => PrintAssignment::Split5050,
        },
        stop_reason: "Setup / Calibrazione iniziale".to_string(),
        notes: notes
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                if should_replay {
                    format!(
                        "Peso iniziale {:.1}g − stampe già loggate {:.1}g = {:.1}g residui",
                        actual_remaining_grams, spent_total, final_total
                    )
                } else {
                    format!(
                        "Calibrata da {:.1}g a {:.1}g residui (su {:.0}g nominali)",
                        prev_total, final_total, nominal_total_grams
                    )
                }
            }),
        undo_deductions: if undo_deductions.is_empty() {
            None
        } else {
            Some(undo_deductions)
        },
        thumbnail_data_url: None,
    };
    let aad = format!("{}:{}", group.id, spool_id);
    let blob = cipher
        .encrypt_json(&payload, aad.as_bytes())
        .map_err(|e| e.to_string())?;

    let supa = state.supabase.read().await.clone();
    if let Some(ref existing) = existing_spool {
        if (nominal_total_grams - existing.initial_total_grams).abs() > 0.01 {
            supa.update_spool_details(
                spool_id,
                &existing.name,
                &existing.material,
                &existing.color_hex,
                nominal_total_grams,
                existing.low_threshold_grams,
                existing.needs_setup,
                existing.cost_eur,
            )
            .await
            .map_err(|e| e.to_string())?;
        }
    }
    supa.calibrate_spool_quotas(
        spool_id,
        &quotas,
        partner_reserved,
        false,
        Some(log_id),
        Some(&blob.ciphertext_b64),
        Some(&blob.nonce_b64),
        preserve_initial,
    )
    .await
    .map_err(|e| e.to_string())?;

    state
        .sync_from_remote(group.id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn settle_friend_balance(
    app: AppHandle,
    state: State<'_, AppState>,
    spool_id: Option<Uuid>,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let sess = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Non autenticato".to_string())?;
    let cipher = state
        .cipher
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sblocca prima il gruppo con la passphrase".to_string())?;
    let members = state.group_members.read().await.clone();
    let partner_uid = members
        .iter()
        .find(|m| m.user_id != sess.user_id)
        .map(|m| m.user_id)
        .ok_or_else(|| "Serve un secondo membro nel gruppo per compensare i saldi.".to_string())?;

    let spools = state.spools.read().await.clone();
    let summary = compute_friend_balance(&spools, sess.user_id, Some(partner_uid));
    let debts: Vec<_> = summary
        .per_spool_debts
        .into_iter()
        .filter(|d| spool_id.is_none_or(|target| target == d.spool_id))
        .collect();

    if debts.is_empty() {
        return Ok(state.snapshot().await);
    }

    for debt in debts {
        let creditor_rem = spools
            .iter()
            .find(|s| s.id == debt.spool_id)
            .and_then(|s| s.quota_for_user(debt.creditor_user_id))
            .map(|q| q.remaining_grams)
            .unwrap_or(0.0);
        if creditor_rem <= 0.01 {
            continue;
        }
        let settle_amount = round2(debt.amount_grams.min(creditor_rem));
        if settle_amount <= 0.01 {
            continue;
        }

        let debtor_name = members
            .iter()
            .find(|m| m.user_id == debt.debtor_user_id)
            .map(|m| m.display_name.as_str())
            .unwrap_or("Membro");
        let creditor_name = members
            .iter()
            .find(|m| m.user_id == debt.creditor_user_id)
            .map(|m| m.display_name.as_str())
            .unwrap_or("Amico");

        let settle_deductions = vec![
            UserDeduction {
                user_id: debt.debtor_user_id,
                grams: -settle_amount,
            },
            UserDeduction {
                user_id: debt.creditor_user_id,
                grams: settle_amount,
            },
        ];

        let payload = PrintLogPayload {
            filename: "Compensazione quota".to_string(),
            total_layers: 0,
            stopped_at_layer: None,
            slot_breakdown_grams: BTreeMap::new(),
            expected_grams: 0.0,
            actual_grams: 0.0,
            saved_grams: 0.0,
            assignment: PrintAssignment::Split5050,
            stop_reason: "Compensazione saldo tra amici".to_string(),
            notes: format!(
                "{debtor_name} compensa {:.1}g verso {creditor_name}",
                settle_amount
            ),
            undo_deductions: Some(settle_deductions.clone()),
            thumbnail_data_url: None,
        };
        let aad = format!("{}:{}", group.id, debt.spool_id);
        let blob = cipher
            .encrypt_json(&payload, aad.as_bytes())
            .map_err(|e| e.to_string())?;

        let rpc = RecordUsageRpcPayload {
            p_log_id: Uuid::new_v4(),
            p_group_id: group.id,
            p_spool_id: debt.spool_id,
            p_status: PrintLogStatus::ManualAdjustment.as_db_str().to_string(),
            p_grams_deducted: 0.0,
            p_encrypted_payload: blob.ciphertext_b64,
            p_nonce: blob.nonce_b64,
            p_deductions: settle_deductions,
            p_cloud_project_id: None,
        };
        state
            .offline_queue
            .enqueue_usage(&rpc)
            .map_err(|e| e.to_string())?;

        let mut spools_guard = state.spools.write().await;
        if let Some(s) = spools_guard.iter_mut().find(|s| s.id == debt.spool_id) {
            if let Some(q) = s.quotas.iter_mut().find(|q| q.user_id == debt.debtor_user_id) {
                q.remaining_grams += settle_amount;
            }
            if let Some(q) = s.quotas.iter_mut().find(|q| q.user_id == debt.creditor_user_id) {
                q.remaining_grams -= settle_amount;
            }
        }
    }

    let _ = state.flush_offline_queue_once().await;
    let _ = state.sync_from_remote(group.id).await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn adjust_spool_manual(
    app: AppHandle,
    state: State<'_, AppState>,
    spool_id: Uuid,
    target_user_id: Uuid,
    grams_delta_deduct: f64,
    notes: String,
) -> Result<BootstrapSnapshot, String> {
    if !grams_delta_deduct.is_finite()
        || grams_delta_deduct.abs() <= 0.001
        || grams_delta_deduct.abs() > 50_000.0
    {
        return Err("Inserisci un valore valido in grammi (diverso da 0, max 50000g).".to_string());
    }
    let delta = round2(grams_delta_deduct);
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let sess = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Non autenticato".to_string())?;
    let cipher = state
        .cipher
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sblocca prima il gruppo con la passphrase".to_string())?;

    let assignment = if target_user_id == sess.user_id {
        PrintAssignment::SelfUser
    } else {
        PrintAssignment::PartnerUser
    };
    let deductions = vec![UserDeduction {
        user_id: target_user_id,
        grams: delta,
    }];

    let payload = PrintLogPayload {
        filename: "Rettifica manuale".to_string(),
        total_layers: 0,
        stopped_at_layer: None,
        slot_breakdown_grams: BTreeMap::new(),
        expected_grams: delta,
        actual_grams: delta,
        saved_grams: 0.0,
        assignment,
        stop_reason: "Rettifica manuale".to_string(),
        notes,
        undo_deductions: Some(deductions.clone()),
        thumbnail_data_url: None,
    };

    let aad = format!("{}:{}", group.id, spool_id);
    let blob = cipher
        .encrypt_json(&payload, aad.as_bytes())
        .map_err(|e| e.to_string())?;

    let rpc = RecordUsageRpcPayload {
        p_log_id: Uuid::new_v4(),
        p_group_id: group.id,
        p_spool_id: spool_id,
        p_status: PrintLogStatus::ManualAdjustment.as_db_str().to_string(),
        p_grams_deducted: delta,
        p_encrypted_payload: blob.ciphertext_b64,
        p_nonce: blob.nonce_b64,
        p_deductions: deductions,
        p_cloud_project_id: None,
    };

    state
        .offline_queue
        .enqueue_usage(&rpc)
        .map_err(|e| e.to_string())?;

    // Optimistic local update so UI reflects adjustment immediately even when offline
    {
        let mut spools_guard = state.spools.write().await;
        if let Some(s) = spools_guard.iter_mut().find(|s| s.id == spool_id) {
            if let Some(q) = s.quotas.iter_mut().find(|q| q.user_id == target_user_id) {
                q.remaining_grams = round2(q.remaining_grams - delta);
            }
        }
    }

    let _ = state.flush_offline_queue_once().await;
    let _ = state.sync_from_remote(group.id).await;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn undo_print_log(
    app: AppHandle,
    state: State<'_, AppState>,
    log_id: Uuid,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let cipher = state
        .cipher
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sblocca prima il gruppo con la passphrase".to_string())?;

    let logs = state.logs.read().await.clone();
    if logs.iter().any(|l| l.reverted_log_id == Some(log_id)) {
        return Err("Questo log è già stato annullato.".to_string());
    }
    let target = logs
        .into_iter()
        .find(|l| l.id == log_id)
        .ok_or_else(|| "Log non trovato".to_string())?;
    if target.reverted_log_id.is_some() {
        return Err("Non puoi annullare un log di annullamento.".to_string());
    }
    let payload = target
        .payload
        .ok_or_else(|| "Impossibile annullare un log non decifrato.".to_string())?;

    let members = state.group_members.read().await.clone();
    let partner_uid = members
        .iter()
        .find(|m| m.user_id != target.user_id)
        .map(|m| m.user_id);

    let orig_deductions: Vec<UserDeduction> = if let Some(d) = payload.undo_deductions.clone() {
        d
    } else if target.grams_deducted.abs() > 0.001 {
        crate::core::spool_engine::split_user_deductions(
            target.grams_deducted,
            payload.assignment,
            target.user_id,
            partner_uid,
        )
    } else {
        return Err("Questo vecchio log non contiene i dettagli per l'annullamento automatico.".to_string());
    };

    let reverse_deductions: Vec<UserDeduction> = orig_deductions
        .iter()
        .map(|d| UserDeduction {
            user_id: d.user_id,
            grams: round2(-d.grams),
        })
        .collect();
    let grams_delta = round2(-target.grams_deducted);

    let undo_payload = PrintLogPayload {
        filename: format!("Annulla: {}", payload.filename),
        total_layers: 0,
        stopped_at_layer: None,
        slot_breakdown_grams: BTreeMap::new(),
        expected_grams: grams_delta,
        actual_grams: grams_delta,
        saved_grams: 0.0,
        assignment: payload.assignment,
        stop_reason: "Annullamento / Undo operazione".to_string(),
        notes: format!("Ripristino operazione {}", target.id),
        undo_deductions: Some(reverse_deductions.clone()),
        thumbnail_data_url: None,
    };

    let aad = format!("{}:{}", group.id, target.spool_id);
    let blob = cipher
        .encrypt_json(&undo_payload, aad.as_bytes())
        .map_err(|e| e.to_string())?;

    let cached_cloud_pid = state
        .offline_queue
        .load_cached_logs(group.id)
        .ok()
        .and_then(|rows| rows.into_iter().find(|r| r.id == target.id))
        .and_then(|r| r.cloud_project_id);

    let supa = state.supabase.read().await.clone();
    supa.undo_print_log(
        Uuid::new_v4(),
        target.id,
        group.id,
        target.spool_id,
        grams_delta,
        &blob.ciphertext_b64,
        &blob.nonce_b64,
        &reverse_deductions,
    )
    .await
    .map_err(|e| e.to_string())?;

    if let Some(pid) = cached_cloud_pid {
        state.recently_handled_cloud_ids.write().await.remove(&pid);
    } else {
        state.recently_handled_cloud_ids.write().await.clear();
    }

    state
        .sync_from_remote(group.id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn replace_ace_spool(
    app: AppHandle,
    state: State<'_, AppState>,
    old_spool_id: Uuid,
    name: String,
    material: String,
    color_hex: String,
    initial_total_grams: f64,
    low_threshold_grams: f64,
    my_initial_grams: Option<f64>,
    actual_remaining_grams: Option<f64>,
    split_mode: Option<SplitAllocationMode>,
    cost_eur: Option<f64>,
) -> Result<BootstrapSnapshot, String> {
    if let Some(c) = cost_eur {
        if !c.is_finite() || c < 0.0 || c > 10_000.0 {
            return Err("Costo bobina non valido".to_string());
        }
    }
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let sess = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Non autenticato".to_string())?;

    let spools = state.spools.read().await.clone();
    let old_spool = spools
        .into_iter()
        .find(|s| s.id == old_spool_id)
        .ok_or_else(|| "Bobina precedente non trovata".to_string())?;
    let target_slot = old_spool.ace_slot.or(old_spool.last_ace_slot);

    let supa = state.supabase.read().await.clone();
    if old_spool.ace_slot.is_some() {
        supa.move_spool_slot(old_spool_id, None)
            .await
            .map_err(|e| e.to_string())?;
    }
    supa.update_spool_threshold_and_archived(old_spool_id, old_spool.low_threshold_grams, true)
        .await
        .map_err(|e| e.to_string())?;

    let members = state.group_members.read().await.clone();
    let partner_uid = members
        .iter()
        .find(|m| m.user_id != sess.user_id)
        .map(|m| m.user_id);

    let actual_rem = actual_remaining_grams.unwrap_or(initial_total_grams).max(0.0);
    let mode = split_mode.unwrap_or_else(|| {
        if my_initial_grams.is_some() {
            SplitAllocationMode::Custom
        } else {
            SplitAllocationMode::Split5050
        }
    });
    let (quotas, partner_reserved) = build_partial_split_quotas(
        initial_total_grams,
        actual_rem,
        mode,
        my_initial_grams,
        sess.user_id,
        partner_uid,
    );

    supa.create_spool_with_quotas(
        group.id,
        &name,
        &material,
        &color_hex,
        initial_total_grams,
        target_slot,
        low_threshold_grams,
        &quotas,
        None,
        "manual",
        false,
        partner_reserved,
        cost_eur.map(round2),
    )
    .await
    .map_err(|e| e.to_string())?;

    state
        .sync_from_remote(group.id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn fetch_logs_page(
    state: State<'_, AppState>,
    offset: usize,
    limit: usize,
) -> Result<Vec<DecryptedLogEntry>, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let supa = state.supabase.read().await.clone();
    let rows = supa
        .fetch_encrypted_logs_paginated(group.id, limit, offset)
        .await
        .map_err(|e| e.to_string())?;

    let cipher_opt = state.cipher.read().await.clone();
    let members = state.group_members.read().await.clone();
    let spools = state.spools.read().await.clone();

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
            status: row.status,
            grams_deducted: row.grams_deducted,
            reverted_log_id: row.reverted_log_id,
            created_at: row.created_at,
            payload,
            decrypt_error,
        });
    }
    Ok(entries)
}

#[tauri::command]
pub async fn set_print_assignment(
    app: AppHandle,
    state: State<'_, AppState>,
    assignment: PrintAssignment,
) -> Result<BootstrapSnapshot, String> {
    *state.print_assignment.write().await = assignment;

    if let (Some(group), Some(sess)) = (
        state.active_group.read().await.clone(),
        state.session.read().await.clone(),
    ) {
        let members = state.group_members.read().await.clone();
        let partner_uid = members
            .iter()
            .find(|m| m.user_id != sess.user_id)
            .map(|m| m.user_id);

        let (claimed_uid, split_mode) = match assignment {
            PrintAssignment::SelfUser => (sess.user_id, "owner"),
            PrintAssignment::PartnerUser => (partner_uid.unwrap_or(sess.user_id), "owner"),
            PrintAssignment::Split5050 => (sess.user_id, "shared_50_50"),
        };

        let tel = state.telemetry_rx.borrow().clone();
        let gcode_name = state
            .active_gcode_map
            .read()
            .await
            .as_ref()
            .map(|m| m.filename.clone());
        let fname = tel.filename.or(gcode_name);

        let supa = state.supabase.read().await.clone();
        if let Ok(claim) = supa
            .upsert_active_print_claim(
                group.id,
                tel.cloud_project_id.as_deref(),
                fname.as_deref(),
                claimed_uid,
                split_mode,
            )
            .await
        {
            *state.active_print_claim.write().await = Some(claim);
        }
    }

    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn save_anycubic_cloud_config(
    app: AppHandle,
    state: State<'_, AppState>,
    raw_token: Option<String>,
    selected_printer_id: Option<String>,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Seleziona e sblocca un gruppo prima di salvare il token".to_string())?;
    let cipher = state
        .cipher
        .read()
        .await
        .clone()
        .ok_or_else(|| "Sblocca il gruppo con la passphrase condivisa".to_string())?;
    let sess = state
        .session
        .read()
        .await
        .clone()
        .ok_or_else(|| "Non autenticato".to_string())?;
    let members = state.group_members.read().await.clone();
    let display_name = members
        .iter()
        .find(|m| m.user_id == sess.user_id)
        .map(|m| m.display_name.clone())
        .unwrap_or_else(|| sess.email.clone());

    let trimmed_token = raw_token
        .map(|t| crate::printer::anycubic_cloud::sanitize_anycubic_token(&t))
        .filter(|t| !t.is_empty());

    let effective_secret = if let Some(tok) = trimmed_token {
        let secret = AnycubicTokenSecret {
            raw_input_token: tok,
            xx_token: None,
            updated_by: display_name,
        };
        *state.anycubic_token.write().await = Some(secret.clone());
        if let Err(err) = CredentialStore::save_anycubic_token_secret(&secret) {
            error!("Salvataggio token Anycubic nel Credential Manager fallito: {err}");
        }
        Some(secret)
    } else if group.encrypted_anycubic_token.is_none() {
        state.anycubic_token.read().await.clone()
    } else {
        None
    };

    let (enc_b64, nonce_b64) = if let Some(secret) = effective_secret {
        let aad = format!("{}:anycubic_token", group.id);
        let blob = cipher
            .encrypt_json(&secret, aad.as_bytes())
            .map_err(|e| e.to_string())?;
        (Some(blob.ciphertext_b64), Some(blob.nonce_b64))
    } else {
        (None, None)
    };

    let supa = state.supabase.read().await.clone();
    let updated_group = supa
        .upsert_group_anycubic_token(
            group.id,
            enc_b64.as_deref(),
            nonce_b64.as_deref(),
            selected_printer_id.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())?;

    *state.active_group.write().await = Some(updated_group);

    state.restart_printer_monitor(app.clone()).await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);

    // Refresh printer list in the background without racing restart_printer_monitor's ACE sync
    let bg_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let st = bg_app.state::<AppState>();
        if let Ok(client) = st.build_cloud_client().await {
            if let Ok(Ok((printers, _))) = tokio::time::timeout(
                std::time::Duration::from_secs(12),
                client.fetch_printers(),
            )
            .await
            {
                *st.cloud_printers.write().await = printers;
                let bg_snap = st.snapshot().await;
                let _ = bg_app.emit("state:updated", &bg_snap);
            }
        }
    });

    Ok(snap)
}

#[tauri::command]
pub async fn fetch_cloud_printers(
    state: State<'_, AppState>,
) -> Result<Vec<AnycubicPrinterSummary>, String> {
    let client = state.build_cloud_client().await.map_err(|e| e.to_string())?;
    let (printers, _) = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        client.fetch_printers(),
    )
    .await
    .map_err(|_| "Timeout Anycubic Cloud (20s): riprova tra poco.".to_string())?
    .map_err(|e| e.to_string())?;
    *state.cloud_printers.write().await = printers.clone();
    Ok(printers)
}

#[tauri::command]
pub async fn test_anycubic_cloud_connection(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CloudDiagnosticReport, String> {
    let client = state.build_cloud_client().await.map_err(|e| e.to_string())?;
    let report = tokio::time::timeout(
        std::time::Duration::from_secs(25),
        client.test_connection(),
    )
    .await
    .map_err(|_| "Timeout connessione Anycubic Cloud (25s): controlla rete o token.".to_string())?;
    if report.ok && !report.printers.is_empty() {
        *state.cloud_printers.write().await = report.printers.clone();
        let group_opt = state.active_group.read().await.clone();
        if let Some(group) = group_opt {
            let selected = group.selected_printer_id.as_deref();
            if let Some(p) = selected
                .and_then(|id| report.printers.iter().find(|x| x.id == id))
                .or_else(|| report.printers.first())
                .cloned()
            {
                let bg_app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let st = bg_app.state::<AppState>();
                    let _ = st
                        .apply_ace_and_printer_sync(&group.id, &p.name, p.online, &p.ace_slots)
                        .await;
                    let bg_snap = st.snapshot().await;
                    let _ = bg_app.emit("state:updated", &bg_snap);
                });
            }
        }
    }
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(report)
}

#[tauri::command]
pub async fn sync_ace_pro_now(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let client = state.build_cloud_client().await.map_err(|e| e.to_string())?;
    let (telemetry, printers, _) = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        client.poll_once(),
    )
    .await
    .map_err(|_| "Timeout Anycubic Cloud (20s): riprova.".to_string())?
    .map_err(|e| e.to_string())?;
    *state.cloud_printers.write().await = printers;

    state
        .apply_ace_and_printer_sync(
            &group.id,
            &telemetry.printer_name,
            telemetry.printer_online,
            &telemetry.ace_slots,
        )
        .await
        .map_err(|e| e.to_string())?;

    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn mount_spool_to_ace(
    app: AppHandle,
    state: State<'_, AppState>,
    spool_id: Uuid,
    ace_slot: Option<u8>,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let supa = state.supabase.read().await.clone();
    supa.move_spool_slot(spool_id, ace_slot)
        .await
        .map_err(|e| e.to_string())?;

    state
        .sync_from_remote(group.id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn archive_spool(
    app: AppHandle,
    state: State<'_, AppState>,
    spool_id: Uuid,
    archived: bool,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let spools = state.spools.read().await.clone();
    let target = spools
        .into_iter()
        .find(|s| s.id == spool_id)
        .ok_or_else(|| "Bobina non trovata".to_string())?;

    let supa = state.supabase.read().await.clone();
    if archived && target.ace_slot.is_some() {
        let _ = supa.move_spool_slot(spool_id, None).await;
    }
    supa.update_spool_threshold_and_archived(spool_id, target.low_threshold_grams, archived)
        .await
        .map_err(|e| e.to_string())?;

    state
        .sync_from_remote(group.id)
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.recompute_pre_print_warnings().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn load_gcode_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<BootstrapSnapshot, String> {
    let map = parse_gcode_file(&PathBuf::from(path)).map_err(|e| e.to_string())?;
    state.ingest_gcode_map(&app, map).await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn load_gcode_content(
    app: AppHandle,
    state: State<'_, AppState>,
    filename: String,
    content: String,
) -> Result<BootstrapSnapshot, String> {
    let map = parse_gcode_reader(Cursor::new(content), filename).map_err(|e| e.to_string())?;
    state.ingest_gcode_map(&app, map).await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn clear_gcode_map(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapSnapshot, String> {
    *state.active_gcode_map.write().await = None;
    *state.pre_print_warnings.write().await = Vec::new();
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn set_autostart_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<BootstrapSnapshot, String> {
    apply_autostart(enabled).map_err(|e| e.to_string())?;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    new_settings: AppSettings,
) -> Result<BootstrapSnapshot, String> {
    let prev = state.settings.read().await.clone();
    let mut merged = new_settings.clone();
    if merged.telegram_chat_id.is_none() && prev.telegram_chat_id.is_some() {
        merged.telegram_chat_id = prev.telegram_chat_id;
    }
    *state.settings.write().await = merged.clone();
    state.persist_settings().await.map_err(|e| e.to_string())?;

    if prev.history_since_ts != merged.history_since_ts {
        let group_opt = state.active_group.read().await.clone();
        if let Some(group) = group_opt {
            let supa = state.supabase.read().await.clone();
            if let Ok(updated) = supa
                .set_group_history_since(group.id, merged.history_since_ts)
                .await
            {
                *state.active_group.write().await = Some(updated);
            }
        }
    }

    if prev.use_mock_printer != merged.use_mock_printer {
        state.restart_printer_monitor(app.clone()).await;
    }

    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn detect_slicer_path() -> Result<Option<String>, String> {
    Ok(discover_slicer_path().map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn launch_slicer_now(state: State<'_, AppState>) -> Result<(), String> {
    let path_str = state.settings.read().await.slicer_path.clone();
    let p = PathBuf::from(&path_str);
    if !p.is_file() {
        return Err("Percorso AnycubicSlicerNext.exe non valido".to_string());
    }
    Command::new(p)
        .spawn()
        .map_err(|e| format!("Avvio slicer fallito: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn fetch_cloud_history(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapSnapshot, String> {
    state
        .refresh_cloud_history()
        .await
        .map_err(|e| e.to_string())?;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn import_cloud_project(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    assignment: PrintAssignment,
    spool_id: Option<String>,
    slot_spool_overrides: Option<std::collections::BTreeMap<u8, String>>,
) -> Result<BootstrapSnapshot, String> {
    let parsed_spool = match spool_id {
        Some(s) if !s.trim().is_empty() => {
            Some(Uuid::parse_str(s.trim()).map_err(|e| e.to_string())?)
        }
        _ => None,
    };
    let parsed_slot_overrides = match slot_spool_overrides {
        Some(map) if !map.is_empty() => {
            let mut out = std::collections::BTreeMap::new();
            for (slot, id_str) in map {
                let trimmed = id_str.trim();
                if !trimmed.is_empty() {
                    let uid = Uuid::parse_str(trimmed).map_err(|e| e.to_string())?;
                    out.insert(slot, uid);
                }
            }
            (!out.is_empty()).then_some(out)
        }
        _ => None,
    };
    state
        .import_cloud_project(&project_id, assignment, parsed_spool, parsed_slot_overrides)
        .await
        .map_err(|e| e.to_string())?;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn dismiss_cloud_project(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> Result<BootstrapSnapshot, String> {
    state
        .dismiss_cloud_project(&project_id)
        .await
        .map_err(|e| e.to_string())?;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn set_group_history_since(
    app: AppHandle,
    state: State<'_, AppState>,
    since_ts: i64,
) -> Result<BootstrapSnapshot, String> {
    let group = state
        .active_group
        .read()
        .await
        .clone()
        .ok_or_else(|| "Nessun gruppo attivo".to_string())?;
    let supa = state.supabase.read().await.clone();
    let updated = supa
        .set_group_history_since(group.id, since_ts)
        .await
        .map_err(|e| e.to_string())?;
    *state.active_group.write().await = Some(updated);
    state.settings.write().await.history_since_ts = since_ts;
    let _ = state.persist_settings().await;
    let _ = state.refresh_cloud_history().await;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn check_for_updates(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<crate::updater::UpdateInfo, String> {
    let info = crate::updater::check_github_update()
        .await
        .map_err(|e| e.to_string())?;
    *state.available_update.write().await = Some(info.clone());
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(info)
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let info = state
        .available_update
        .read()
        .await
        .clone()
        .ok_or_else(|| "Controlla prima gli aggiornamenti".to_string())?;
    let url = info
        .download_url
        .ok_or_else(|| "Nessun installer .exe trovato nella release GitHub".to_string())?;
    crate::updater::download_and_launch_installer(&url)
        .await
        .map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn install_slicer_hook(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapSnapshot, String> {
    crate::lifecycle::slicer_config::install_default_slicer_hook().map_err(|e| e.to_string())?;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn remove_slicer_hook(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BootstrapSnapshot, String> {
    crate::lifecycle::slicer_config::remove_default_slicer_hook().map_err(|e| e.to_string())?;
    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn mock_start_sample_print(
    app: AppHandle,
    state: State<'_, AppState>,
    use_heavy_gcode: bool,
) -> Result<BootstrapSnapshot, String> {
    let sample_gcode = if use_heavy_gcode {
        // 65g on T0 + 15g on T1 across 100 layers (triggers pre-print warning if < 65g remains!)
        let mut s = String::from(
            "; total layer number: 100\n; filament used [g] = 65.0, 15.0\nM83\n",
        );
        for l in 1..=100 {
            s.push_str(&format!(";LAYER_CHANGE\n;Z:{:.1}\nT0\nG1 E217.0\nT1\nG1 E50.0\n", l as f64 * 0.2));
        }
        s
    } else {
        // 30g on T0 + 10g on T1 across 100 layers
        let mut s = String::from(
            "; total layer number: 100\n; filament used [g] = 30.0, 10.0\nM83\n",
        );
        for l in 1..=100 {
            s.push_str(&format!(";LAYER_CHANGE\n;Z:{:.1}\nT0\nG1 E100.0\nT1\nG1 E33.3\n", l as f64 * 0.2));
        }
        s
    };

    let filename = if use_heavy_gcode {
        "organizer_xl_ace.gcode"
    } else {
        "staffa_kobra3_demo.gcode"
    };
    let map = crate::core::gcode_parser::parse_gcode_reader(
        std::io::Cursor::new(sample_gcode),
        filename.to_string(),
    )
    .map_err(|e| e.to_string())?;

    state.ingest_gcode_map(&app, map.clone()).await;
    state
        .mock_controller
        .start_print(filename.to_string(), map.total_layers, Some(map), Some(1500))
        .await;

    let snap = state.snapshot().await;
    let _ = app.emit("state:updated", &snap);
    Ok(snap)
}

#[tauri::command]
pub async fn mock_step_layers(state: State<'_, AppState>, delta: u32) -> Result<(), String> {
    state.mock_controller.step_layers(delta).await;
    Ok(())
}

#[tauri::command]
pub async fn mock_pause(state: State<'_, AppState>) -> Result<(), String> {
    state.mock_controller.pause().await;
    Ok(())
}

#[tauri::command]
pub async fn mock_resume(state: State<'_, AppState>) -> Result<(), String> {
    state.mock_controller.resume().await;
    Ok(())
}

#[tauri::command]
pub async fn mock_complete(state: State<'_, AppState>) -> Result<(), String> {
    state.mock_controller.complete().await;
    Ok(())
}

#[tauri::command]
pub async fn mock_cancel_now(state: State<'_, AppState>) -> Result<(), String> {
    state.mock_controller.cancel_at_current_layer().await;
    Ok(())
}

#[tauri::command]
pub async fn mock_reset_idle(state: State<'_, AppState>) -> Result<(), String> {
    state.mock_controller.reset_idle().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn legacy_group_join_rejects_wrong_passphrase_before_setting_canary() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let group_id = Uuid::new_v4();
        let spool_id = Uuid::new_v4();
        let user_id = Uuid::new_v4();
        let salt = GroupCipher::generate_kdf_salt();
        let owner_cipher = GroupCipher::derive_key("passphrase-corretta", &salt).unwrap();
        let payload = PrintLogPayload {
            filename: "test.gcode".to_string(),
            total_layers: 10,
            stopped_at_layer: None,
            slot_breakdown_grams: BTreeMap::new(),
            expected_grams: 12.0,
            actual_grams: 12.0,
            saved_grams: 0.0,
            assignment: PrintAssignment::SelfUser,
            stop_reason: "Completata".to_string(),
            notes: String::new(),
            undo_deductions: None,
            thumbnail_data_url: None,
        };
        let aad = format!("{group_id}:{spool_id}");
        let blob = owner_cipher.encrypt_json(&payload, aad.as_bytes()).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let canary_called = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let canary_called_ref = canary_called.clone();

        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let body = if req.contains("set_group_key_canary") {
                    canary_called_ref.store(true, std::sync::atomic::Ordering::SeqCst);
                    "{}".to_string()
                } else {
                    serde_json::json!([{
                        "id": Uuid::new_v4(),
                        "group_id": group_id,
                        "spool_id": spool_id,
                        "user_id": user_id,
                        "status": "completed",
                        "grams_deducted": 12.0,
                        "encrypted_payload": blob.ciphertext_b64,
                        "nonce": blob.nonce_b64,
                        "cloud_project_id": null,
                        "reverted_log_id": null,
                        "created_at": chrono::Utc::now().to_rfc3339()
                    }])
                    .to_string()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let supa = SupabaseClient::new(Some(format!("http://{addr}")), None).unwrap();
        supa.set_session(Some(crate::supabase_sync::client::AuthSession {
            access_token: "eyJhbGciOiJIUzI1NiJ9.valid.sig".to_string(),
            refresh_token: "ref".to_string(),
            expires_at: chrono::Utc::now() + chrono::Duration::hours(1),
            user_id,
            email: "friend@example.com".to_string(),
        }))
        .await;

        let tmp = std::env::temp_dir().join(format!("spoolsplit_legacy_{}.db", Uuid::new_v4()));
        let queue = OfflineQueue::open_at(&tmp).unwrap();
        let legacy_group = GroupRecord {
            id: group_id,
            name: "Legacy".to_string(),
            invite_code: "LEG12345".to_string(),
            kdf_salt: salt,
            key_canary: None,
            key_canary_nonce: None,
            created_by: user_id,
            created_at: chrono::Utc::now(),
            encrypted_anycubic_token: None,
            anycubic_token_nonce: None,
            anycubic_token_updated_at: None,
            selected_printer_id: None,
            connected_printer_name: None,
            connected_printer_online: false,
            ace_slots_snapshot: vec![],
            dismissed_cloud_ids: vec![],
            history_since_ts: 1_796_922_045,
        };

        let wrong_cipher = GroupCipher::derive_key("passphrase-sbagliata", &legacy_group.kdf_salt).unwrap();
        let err = verify_or_upgrade_group_canary(&supa, &queue, &wrong_cipher, legacy_group).await;
        assert!(err.is_err());
        assert!(!canary_called.load(std::sync::atomic::Ordering::SeqCst));
        let _ = std::fs::remove_file(tmp);
    }
}
