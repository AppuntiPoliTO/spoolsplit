use crate::core::spool_engine::{
    QuotaInitSpec, Spool, SpoolQuota, SpoolSlotHistoryEntry, UserDeduction,
};
use crate::printer::anycubic_cloud::{AceSlotReading, DEFAULT_HISTORY_SINCE_TS};
use anyhow::{anyhow, Context, Result};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;

pub type SessionUpdatedCallback =
    Arc<dyn Fn(AuthSession) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send + Sync>;

#[derive(Debug)]
pub struct InvalidRefreshTokenError(pub String);

impl std::fmt::Display for InvalidRefreshTokenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for InvalidRefreshTokenError {}

pub const DEFAULT_SUPABASE_URL: &str = "https://nwkzjbilduehcsnqtvnh.supabase.co";
pub const DEFAULT_SUPABASE_PUBLISHABLE_KEY: &str =
    "sb_publishable_J1IKUPSqfsE2s08lEf-tZQ_5__tCXTq";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthSession {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: DateTime<Utc>,
    pub user_id: Uuid,
    pub email: String,
}

fn default_history_since_ts() -> i64 {
    DEFAULT_HISTORY_SINCE_TS
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupRecord {
    pub id: Uuid,
    pub name: String,
    pub invite_code: String,
    pub kdf_salt: String,
    #[serde(default)]
    pub key_canary: Option<String>,
    #[serde(default)]
    pub key_canary_nonce: Option<String>,
    pub created_by: Uuid,
    pub created_at: DateTime<Utc>,
    #[serde(default)]
    pub encrypted_anycubic_token: Option<String>,
    #[serde(default)]
    pub anycubic_token_nonce: Option<String>,
    #[serde(default)]
    pub anycubic_token_updated_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub selected_printer_id: Option<String>,
    #[serde(default)]
    pub connected_printer_name: Option<String>,
    #[serde(default)]
    pub connected_printer_online: bool,
    #[serde(default)]
    pub ace_slots_snapshot: Vec<AceSlotReading>,
    #[serde(default)]
    pub dismissed_cloud_ids: Vec<String>,
    #[serde(default = "default_history_since_ts")]
    pub history_since_ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivePrintClaim {
    pub group_id: Uuid,
    pub cloud_project_id: Option<String>,
    pub filename: Option<String>,
    pub claimed_by_user_id: Uuid,
    pub split_mode: String,
    #[serde(default = "default_idle_status")]
    pub status: String,
    #[serde(default)]
    pub progress_percent: f64,
    #[serde(default)]
    pub current_layer: u32,
    #[serde(default)]
    pub total_layers: u32,
    #[serde(default)]
    pub grams_used_so_far: f64,
    #[serde(default)]
    pub estimated_total_grams: f64,
    #[serde(default)]
    pub spool_id: Option<Uuid>,
    pub updated_at: DateTime<Utc>,
}

fn default_idle_status() -> String {
    "idle".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupMemberRecord {
    pub group_id: Uuid,
    pub user_id: Uuid,
    pub display_name: String,
    pub role: String,
    pub joined_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedLogRow {
    pub id: Uuid,
    pub group_id: Uuid,
    pub spool_id: Uuid,
    pub user_id: Uuid,
    pub status: String,
    pub grams_deducted: f64,
    pub encrypted_payload: String,
    pub nonce: String,
    #[serde(default)]
    pub cloud_project_id: Option<String>,
    #[serde(default)]
    pub reverted_log_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordUsageRpcPayload {
    pub p_log_id: Uuid,
    pub p_group_id: Uuid,
    pub p_spool_id: Uuid,
    pub p_status: String,
    pub p_grams_deducted: f64,
    pub p_encrypted_payload: String,
    pub p_nonce: String,
    pub p_deductions: Vec<UserDeduction>,
    #[serde(default)]
    pub p_cloud_project_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SupabaseTokenResponse {
    access_token: String,
    refresh_token: String,
    expires_in: i64,
    user: SupabaseUserObj,
}

#[derive(Debug, Deserialize)]
struct SupabaseSignUpResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
    user: Option<SupabaseUserObj>,
}

#[derive(Debug, Deserialize)]
struct SupabaseUserObj {
    id: Uuid,
    email: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawSpoolRow {
    id: Uuid,
    group_id: Uuid,
    name: String,
    material: String,
    color_hex: String,
    initial_total_grams: f64,
    ace_slot: Option<u8>,
    #[serde(default)]
    last_ace_slot: Option<u8>,
    #[serde(default)]
    ace_sku: Option<String>,
    #[serde(default)]
    source: String,
    low_threshold_grams: f64,
    archived: bool,
    #[serde(default)]
    needs_setup: bool,
    #[serde(default)]
    partner_reserved_remaining: Option<f64>,
    #[serde(default)]
    cost_eur: Option<f64>,
    updated_at: DateTime<Utc>,
    spool_quotas: Vec<RawQuotaRow>,
}

#[derive(Debug, Deserialize)]
struct RawQuotaRow {
    id: Uuid,
    spool_id: Uuid,
    user_id: Uuid,
    initial_grams: f64,
    remaining_grams: f64,
    updated_at: DateTime<Utc>,
}

#[derive(Clone)]
pub struct SupabaseClient {
    http: Client,
    base_url: String,
    publishable_key: String,
    session: Arc<RwLock<Option<AuthSession>>>,
    refresh_lock: Arc<Mutex<()>>,
    on_session_updated: Arc<RwLock<Option<SessionUpdatedCallback>>>,
}

impl SupabaseClient {
    pub fn new(base_url: Option<String>, publishable_key: Option<String>) -> Result<Self> {
        let http = Client::builder()
            .http1_only()
            .tcp_keepalive(std::time::Duration::from_secs(20))
            .pool_idle_timeout(std::time::Duration::from_secs(30))
            .timeout(std::time::Duration::from_secs(15))
            .connect_timeout(std::time::Duration::from_secs(6))
            .build()
            .context("Inizializzazione client HTTP Supabase fallita")?;

        let base_url = base_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_SUPABASE_URL.to_string())
            .trim_end_matches('/')
            .to_string();

        let publishable_key = publishable_key
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_SUPABASE_PUBLISHABLE_KEY.to_string());

        Ok(Self {
            http,
            base_url,
            publishable_key,
            session: Arc::new(RwLock::new(None)),
            refresh_lock: Arc::new(Mutex::new(())),
            on_session_updated: Arc::new(RwLock::new(None)),
        })
    }

    pub async fn set_session_updated_callback(&self, cb: SessionUpdatedCallback) {
        *self.on_session_updated.write().await = Some(cb);
    }

    pub fn set_session_updated_callback_sync(&self, cb: SessionUpdatedCallback) {
        if let Ok(mut guard) = self.on_session_updated.try_write() {
            *guard = Some(cb);
        }
    }

    pub async fn set_session(&self, session: Option<AuthSession>) {
        *self.session.write().await = session;
    }

    pub async fn get_session(&self) -> Option<AuthSession> {
        self.session.read().await.clone()
    }

    /// Strict header builder for unauthenticated Supabase endpoints (/auth/v1/token, /auth/v1/signup).
    /// NEVER sends `sb_publishable_...` in `Authorization: Bearer`.
    fn public_headers(&self) -> Result<HeaderMap> {
        let mut headers = HeaderMap::new();
        headers.insert(
            "apikey",
            HeaderValue::from_str(&self.publishable_key)
                .context("SUPABASE_PUBLISHABLE_KEY non valida")?,
        );
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        Ok(headers)
    }

    /// Strict header builder for authenticated REST/RPC endpoints.
    /// Sends `apikey: <publishable_key>` AND `Authorization: Bearer <real_user_jwt>`.
    fn authed_headers(&self, jwt_access_token: &str) -> Result<HeaderMap> {
        if jwt_access_token.trim().is_empty() || jwt_access_token.starts_with("sb_publishable_") {
            return Err(anyhow!(
                "Tentativo bloccato di inviare un token non JWT nell'header Authorization"
            ));
        }
        let mut headers = self.public_headers()?;
        let bearer = format!("Bearer {}", jwt_access_token);
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&bearer).context("Token JWT malformato")?,
        );
        Ok(headers)
    }

    pub async fn sign_in(&self, email: &str, password: &str) -> Result<AuthSession> {
        let url = format!("{}/auth/v1/token?grant_type=password", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.public_headers()?)
            .json(&serde_json::json!({
                "email": email.trim(),
                "password": password,
            }))
            .send()
            .await
            .context("Richiesta login Supabase fallita")?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("Login fallito ({status}): {body}"));
        }

        let parsed: SupabaseTokenResponse = resp
            .json()
            .await
            .context("Risposta login Supabase non valida")?;
        let session = AuthSession {
            access_token: parsed.access_token,
            refresh_token: parsed.refresh_token,
            expires_at: Utc::now() + ChronoDuration::seconds(parsed.expires_in.max(60)),
            user_id: parsed.user.id,
            email: parsed.user.email.unwrap_or_else(|| email.trim().to_string()),
        };
        self.set_session(Some(session.clone())).await;
        Ok(session)
    }

    pub async fn sign_up(&self, email: &str, password: &str) -> Result<Option<AuthSession>> {
        let url = format!("{}/auth/v1/signup", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.public_headers()?)
            .json(&serde_json::json!({
                "email": email.trim(),
                "password": password,
            }))
            .send()
            .await
            .context("Richiesta registrazione Supabase fallita")?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("Registrazione fallita ({status}): {body}"));
        }

        let parsed: SupabaseSignUpResponse = resp
            .json()
            .await
            .context("Risposta registrazione Supabase non valida")?;
        if let (Some(access), Some(refresh), Some(user)) =
            (parsed.access_token, parsed.refresh_token, parsed.user)
        {
            let session = AuthSession {
                access_token: access,
                refresh_token: refresh,
                expires_at: Utc::now()
                    + ChronoDuration::seconds(parsed.expires_in.unwrap_or(3600).max(60)),
                user_id: user.id,
                email: user.email.unwrap_or_else(|| email.trim().to_string()),
            };
            self.set_session(Some(session.clone())).await;
            return Ok(Some(session));
        }

        Ok(None)
    }

    pub async fn ensure_valid_jwt(&self) -> Result<AuthSession> {
        {
            let current = self
                .session
                .read()
                .await
                .clone()
                .ok_or_else(|| anyhow!("Sessione Supabase non autenticata"))?;

            if current.expires_at > Utc::now() + ChronoDuration::seconds(60) {
                return Ok(current);
            }
        }

        // Singleflight refresh lock: prevents concurrent tasks from racing on one-time Supabase refresh tokens
        let _guard = self.refresh_lock.lock().await;

        let current = self
            .session
            .read()
            .await
            .clone()
            .ok_or_else(|| anyhow!("Sessione Supabase non autenticata"))?;

        if current.expires_at > Utc::now() + ChronoDuration::seconds(60) {
            return Ok(current);
        }

        let url = format!("{}/auth/v1/token?grant_type=refresh_token", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.public_headers()?)
            .json(&serde_json::json!({
                "refresh_token": current.refresh_token,
            }))
            .send()
            .await
            .context("Refresh token Supabase fallito (rete non raggiungibile)")?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            if matches!(status.as_u16(), 400 | 401 | 403) {
                return Err(anyhow::Error::new(InvalidRefreshTokenError(format!(
                    "Refresh sessione scaduto o revocato ({status}): {body}"
                ))));
            }
            return Err(anyhow!("Refresh sessione temporaneamente fallito ({status}): {body}"));
        }

        let parsed: SupabaseTokenResponse = resp.json().await?;
        let refreshed = AuthSession {
            access_token: parsed.access_token,
            refresh_token: parsed.refresh_token,
            expires_at: Utc::now() + ChronoDuration::seconds(parsed.expires_in.max(60)),
            user_id: parsed.user.id,
            email: parsed.user.email.unwrap_or(current.email),
        };
        self.set_session(Some(refreshed.clone())).await;

        let cb_opt = self.on_session_updated.read().await.clone();
        if let Some(cb) = cb_opt {
            cb(refreshed.clone()).await;
        }

        Ok(refreshed)
    }

    pub async fn create_group(
        &self,
        group_name: &str,
        kdf_salt: &str,
        display_name: &str,
    ) -> Result<GroupRecord> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/create_group_with_owner", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_name": group_name,
                "p_kdf_salt": kdf_salt,
                "p_display_name": display_name,
            }))
            .send()
            .await?;

        parse_json_response(resp, "create_group_with_owner").await
    }

    pub async fn join_group(&self, invite_code: &str, display_name: &str) -> Result<GroupRecord> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/join_group_by_invite", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_invite_code": invite_code,
                "p_display_name": display_name,
            }))
            .send()
            .await?;

        parse_json_response(resp, "join_group_by_invite").await
    }

    pub async fn set_group_key_canary(
        &self,
        group_id: Uuid,
        canary: &str,
        nonce: &str,
    ) -> Result<GroupRecord> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/set_group_key_canary", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_group_id": group_id,
                "p_canary": canary,
                "p_nonce": nonce,
            }))
            .send()
            .await?;

        parse_json_response(resp, "set_group_key_canary").await
    }

    pub async fn fetch_user_groups(&self) -> Result<Vec<GroupRecord>> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!(
            "{}/rest/v1/groups?select=id,name,invite_code,kdf_salt,key_canary,key_canary_nonce,created_by,created_at,encrypted_anycubic_token,anycubic_token_nonce,anycubic_token_updated_at,selected_printer_id,connected_printer_name,connected_printer_online,ace_slots_snapshot,dismissed_cloud_ids,history_since_ts&order=created_at.asc",
            self.base_url
        );
        let resp = self
            .http
            .get(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .send()
            .await?;

        parse_json_response(resp, "fetch_user_groups").await
    }

    pub async fn dismiss_cloud_project(
        &self,
        group_id: Uuid,
        project_id: &str,
    ) -> Result<GroupRecord> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/dismiss_cloud_project", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_group_id": group_id,
                "p_project_id": project_id,
            }))
            .send()
            .await?;

        parse_json_response(resp, "dismiss_cloud_project").await
    }

    pub async fn set_group_history_since(
        &self,
        group_id: Uuid,
        since_ts: i64,
    ) -> Result<GroupRecord> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/set_group_history_since", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_group_id": group_id,
                "p_since_ts": since_ts,
            }))
            .send()
            .await?;

        parse_json_response(resp, "set_group_history_since").await
    }

    pub async fn update_group_printer_status(
        &self,
        group_id: Uuid,
        printer_name: Option<&str>,
        online: bool,
        ace_slots: &[AceSlotReading],
    ) -> Result<GroupRecord> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/update_group_printer_status", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_group_id": group_id,
                "p_printer_name": printer_name,
                "p_online": online,
                "p_ace_slots": ace_slots,
            }))
            .send()
            .await?;

        parse_json_response(resp, "update_group_printer_status").await
    }

    pub async fn move_spool_slot(
        &self,
        spool_id: Uuid,
        new_ace_slot: Option<u8>,
    ) -> Result<()> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/move_spool_slot", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_spool_id": spool_id,
                "p_new_ace_slot": new_ace_slot,
            }))
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("move_spool_slot fallita ({status}): {body}"));
        }
        Ok(())
    }

    pub async fn upsert_group_anycubic_token(
        &self,
        group_id: Uuid,
        encrypted_token: Option<&str>,
        nonce: Option<&str>,
        selected_printer_id: Option<&str>,
    ) -> Result<GroupRecord> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/upsert_group_anycubic_token", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_group_id": group_id,
                "p_encrypted_token": encrypted_token,
                "p_nonce": nonce,
                "p_selected_printer_id": selected_printer_id,
            }))
            .send()
            .await?;

        parse_json_response(resp, "upsert_group_anycubic_token").await
    }

    pub async fn fetch_active_print_claim(&self, group_id: Uuid) -> Result<Option<ActivePrintClaim>> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!(
            "{}/rest/v1/active_print_claim?group_id=eq.{}&select=group_id,cloud_project_id,filename,claimed_by_user_id,split_mode,status,progress_percent,current_layer,total_layers,grams_used_so_far,estimated_total_grams,spool_id,updated_at",
            self.base_url, group_id
        );
        let resp = self
            .http
            .get(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .send()
            .await?;

        let rows: Vec<ActivePrintClaim> = parse_json_response(resp, "fetch_active_print_claim").await?;
        Ok(rows.into_iter().next())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn update_active_print_telemetry(
        &self,
        group_id: Uuid,
        cloud_project_id: Option<&str>,
        filename: Option<&str>,
        status: &str,
        progress_percent: f64,
        current_layer: u32,
        total_layers: u32,
        grams_used_so_far: f64,
        estimated_total_grams: f64,
        spool_id: Option<Uuid>,
    ) -> Result<ActivePrintClaim> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/update_active_print_telemetry", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_group_id": group_id,
                "p_cloud_project_id": cloud_project_id,
                "p_filename": filename,
                "p_status": status,
                "p_progress_percent": progress_percent,
                "p_current_layer": current_layer as i32,
                "p_total_layers": total_layers as i32,
                "p_grams_used_so_far": grams_used_so_far,
                "p_estimated_total_grams": estimated_total_grams,
                "p_spool_id": spool_id,
            }))
            .send()
            .await?;

        parse_json_response(resp, "update_active_print_telemetry").await
    }

    pub async fn upsert_active_print_claim(
        &self,
        group_id: Uuid,
        cloud_project_id: Option<&str>,
        filename: Option<&str>,
        claimed_by_user_id: Uuid,
        split_mode: &str,
    ) -> Result<ActivePrintClaim> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/upsert_active_print_claim", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_group_id": group_id,
                "p_cloud_project_id": cloud_project_id,
                "p_filename": filename,
                "p_claimed_by_user_id": claimed_by_user_id,
                "p_split_mode": split_mode,
            }))
            .send()
            .await?;

        parse_json_response(resp, "upsert_active_print_claim").await
    }

    pub async fn fetch_group_members(&self, group_id: Uuid) -> Result<Vec<GroupMemberRecord>> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!(
            "{}/rest/v1/group_members?group_id=eq.{}&select=group_id,user_id,display_name,role,joined_at",
            self.base_url, group_id
        );
        let resp = self
            .http
            .get(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .send()
            .await?;

        parse_json_response(resp, "fetch_group_members").await
    }

    pub async fn fetch_spools_with_quotas(
        &self,
        group_id: Uuid,
        members: &[GroupMemberRecord],
    ) -> Result<Vec<Spool>> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!(
            "{}/rest/v1/spools?group_id=eq.{}&select=id,group_id,name,material,color_hex,initial_total_grams,ace_slot,last_ace_slot,ace_sku,source,low_threshold_grams,archived,needs_setup,partner_reserved_remaining,cost_eur,updated_at,spool_quotas(id,spool_id,user_id,initial_grams,remaining_grams,updated_at)&order=updated_at.desc",
            self.base_url, group_id
        );
        let resp = self
            .http
            .get(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .send()
            .await?;

        let rows: Vec<RawSpoolRow> = parse_json_response(resp, "fetch_spools_with_quotas").await?;
        let spools = rows
            .into_iter()
            .map(|r| {
                let quotas = r
                    .spool_quotas
                    .into_iter()
                    .map(|q| {
                        let display_name = members
                            .iter()
                            .find(|m| m.user_id == q.user_id)
                            .map(|m| m.display_name.clone())
                            .unwrap_or_else(|| "Amico".to_string());
                        SpoolQuota {
                            id: q.id,
                            spool_id: q.spool_id,
                            user_id: q.user_id,
                            display_name,
                            initial_grams: q.initial_grams,
                            remaining_grams: q.remaining_grams,
                            updated_at: q.updated_at,
                        }
                    })
                    .collect();
                Spool {
                    id: r.id,
                    group_id: r.group_id,
                    name: r.name,
                    material: r.material,
                    color_hex: r.color_hex,
                    initial_total_grams: r.initial_total_grams,
                    ace_slot: r.ace_slot,
                    last_ace_slot: r.last_ace_slot,
                    ace_sku: r.ace_sku,
                    source: if r.source.is_empty() { "manual".to_string() } else { r.source },
                    low_threshold_grams: r.low_threshold_grams,
                    archived: r.archived,
                    needs_setup: r.needs_setup,
                    partner_reserved_remaining: r.partner_reserved_remaining,
                    cost_eur: r.cost_eur,
                    updated_at: r.updated_at,
                    quotas,
                }
            })
            .collect();

        Ok(spools)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn create_spool_with_quotas(
        &self,
        group_id: Uuid,
        name: &str,
        material: &str,
        color_hex: &str,
        initial_total_grams: f64,
        ace_slot: Option<u8>,
        low_threshold_grams: f64,
        quotas: &[QuotaInitSpec],
        ace_sku: Option<&str>,
        source: &str,
        needs_setup: bool,
        partner_reserved_remaining: f64,
        cost_eur: Option<f64>,
    ) -> Result<Uuid> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/create_spool_with_quotas", self.base_url);
        let quotas_json: Vec<serde_json::Value> = quotas
            .iter()
            .map(|q| {
                serde_json::json!({
                    "user_id": q.user_id,
                    "initial_grams": q.initial_grams,
                    "remaining_grams": q.remaining_grams,
                })
            })
            .collect();

        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_group_id": group_id,
                "p_name": name,
                "p_material": material,
                "p_color_hex": color_hex,
                "p_initial_total_grams": initial_total_grams,
                "p_ace_slot": ace_slot,
                "p_low_threshold_grams": low_threshold_grams,
                "p_quotas": quotas_json,
                "p_ace_sku": ace_sku,
                "p_source": source,
                "p_needs_setup": needs_setup,
                "p_partner_reserved_remaining": partner_reserved_remaining,
                "p_cost_eur": cost_eur,
            }))
            .send()
            .await?;

        parse_json_response(resp, "create_spool_with_quotas").await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn update_spool_details(
        &self,
        spool_id: Uuid,
        name: &str,
        material: &str,
        color_hex: &str,
        initial_total_grams: f64,
        low_threshold_grams: f64,
        needs_setup: bool,
        cost_eur: Option<f64>,
    ) -> Result<()> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/update_spool_details", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_spool_id": spool_id,
                "p_name": name,
                "p_material": material,
                "p_color_hex": color_hex,
                "p_initial_total_grams": initial_total_grams,
                "p_low_threshold_grams": low_threshold_grams,
                "p_needs_setup": needs_setup,
                "p_cost_eur": cost_eur,
            }))
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("update_spool_details fallita ({status}): {body}"));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn calibrate_spool_quotas(
        &self,
        spool_id: Uuid,
        new_quotas: &[QuotaInitSpec],
        partner_reserved_remaining: f64,
        needs_setup: bool,
        log_id: Option<Uuid>,
        encrypted_payload: Option<&str>,
        nonce: Option<&str>,
        preserve_initial: bool,
    ) -> Result<()> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/calibrate_spool_quotas", self.base_url);
        let quotas_json: Vec<serde_json::Value> = new_quotas
            .iter()
            .map(|q| {
                serde_json::json!({
                    "user_id": q.user_id,
                    "initial_grams": q.initial_grams,
                    "remaining_grams": q.remaining_grams,
                })
            })
            .collect();
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_spool_id": spool_id,
                "p_new_quotas": quotas_json,
                "p_partner_reserved_remaining": partner_reserved_remaining,
                "p_needs_setup": needs_setup,
                "p_log_id": log_id,
                "p_encrypted_payload": encrypted_payload,
                "p_nonce": nonce,
                "p_preserve_initial": preserve_initial,
            }))
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("calibrate_spool_quotas fallita ({status}): {body}"));
        }
        Ok(())
    }

    /// Updates threshold and archived flags only; ACE slot changes MUST use `move_spool_slot` RPC
    /// so occupied slots are cleanly vacated without duplicate-slot collisions.
    pub async fn update_spool_threshold_and_archived(
        &self,
        spool_id: Uuid,
        low_threshold_grams: f64,
        archived: bool,
    ) -> Result<()> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/spools?id=eq.{}", self.base_url, spool_id);
        let mut headers = self.authed_headers(&sess.access_token)?;
        headers.insert("prefer", HeaderValue::from_static("return=minimal"));

        let resp = self
            .http
            .patch(&url)
            .headers(headers)
            .json(&serde_json::json!({
                "low_threshold_grams": low_threshold_grams,
                "archived": archived,
                "updated_at": Utc::now(),
            }))
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("Aggiornamento bobina fallito ({status}): {body}"));
        }
        Ok(())
    }

    pub async fn fetch_encrypted_logs(&self, group_id: Uuid) -> Result<Vec<EncryptedLogRow>> {
        self.fetch_encrypted_logs_paginated(group_id, 200, 0).await
    }

    pub async fn fetch_encrypted_logs_paginated(
        &self,
        group_id: Uuid,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<EncryptedLogRow>> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!(
            "{}/rest/v1/encrypted_print_logs?group_id=eq.{}&select=id,group_id,spool_id,user_id,status,grams_deducted,encrypted_payload,nonce,cloud_project_id,reverted_log_id,created_at&order=created_at.desc&limit={}&offset={}",
            self.base_url, group_id, limit.clamp(1, 500), offset
        );
        let resp = self
            .http
            .get(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .send()
            .await?;

        parse_json_response(resp, "fetch_encrypted_logs_paginated").await
    }

    pub async fn fetch_spool_slot_history(
        &self,
        group_id: Uuid,
    ) -> Result<Vec<SpoolSlotHistoryEntry>> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!(
            "{}/rest/v1/spool_slot_history?group_id=eq.{}&select=id,group_id,spool_id,ace_slot,mounted_at,unmounted_at&order=mounted_at.desc&limit=500",
            self.base_url, group_id
        );
        let resp = self
            .http
            .get(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .send()
            .await?;

        parse_json_response(resp, "fetch_spool_slot_history").await
    }

    pub async fn fetch_logged_cloud_project_ids(&self, group_id: Uuid) -> Result<Vec<String>> {
        #[derive(Deserialize)]
        struct CloudIdRow {
            id: Uuid,
            cloud_project_id: Option<String>,
            reverted_log_id: Option<Uuid>,
        }
        let sess = self.ensure_valid_jwt().await?;
        let url = format!(
            "{}/rest/v1/encrypted_print_logs?group_id=eq.{}&select=id,cloud_project_id,reverted_log_id&order=created_at.desc&limit=2000",
            self.base_url, group_id
        );
        let resp = self
            .http
            .get(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .send()
            .await?;
        let rows: Vec<CloudIdRow> =
            parse_json_response(resp, "fetch_logged_cloud_project_ids").await?;
        let reverted_ids: std::collections::HashSet<Uuid> =
            rows.iter().filter_map(|r| r.reverted_log_id).collect();
        Ok(rows
            .into_iter()
            .filter(|r| !reverted_ids.contains(&r.id))
            .filter_map(|r| r.cloud_project_id)
            .collect())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn undo_print_log(
        &self,
        undo_log_id: Uuid,
        target_log_id: Uuid,
        group_id: Uuid,
        spool_id: Uuid,
        grams_delta: f64,
        encrypted_payload: &str,
        nonce: &str,
        reverse_deductions: &[UserDeduction],
    ) -> Result<()> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/undo_print_log", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(&serde_json::json!({
                "p_undo_log_id": undo_log_id,
                "p_target_log_id": target_log_id,
                "p_group_id": group_id,
                "p_spool_id": spool_id,
                "p_grams_delta": grams_delta,
                "p_encrypted_payload": encrypted_payload,
                "p_nonce": nonce,
                "p_reverse_deductions": reverse_deductions,
            }))
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("RPC undo_print_log fallita ({status}): {body}"));
        }
        Ok(())
    }

    pub async fn record_print_usage_rpc(&self, payload: &RecordUsageRpcPayload) -> Result<()> {
        let sess = self.ensure_valid_jwt().await?;
        let url = format!("{}/rest/v1/rpc/record_print_usage", self.base_url);
        let resp = self
            .http
            .post(&url)
            .headers(self.authed_headers(&sess.access_token)?)
            .json(payload)
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!("RPC record_print_usage fallita ({status}): {body}"));
        }
        Ok(())
    }
}

async fn parse_json_response<T: serde::de::DeserializeOwned>(
    resp: reqwest::Response,
    op_name: &str,
) -> Result<T> {
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("{op_name} fallita ({status}): {text}"));
    }
    serde_json::from_str(&text)
        .with_context(|| format!("Parsing risposta JSON {op_name} fallito: {text}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_publishable_key_inside_authorization_bearer() {
        let client = SupabaseClient::new(None, None).unwrap();
        let err = client.authed_headers(DEFAULT_SUPABASE_PUBLISHABLE_KEY);
        assert!(err.is_err());

        let ok = client.authed_headers("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig");
        assert!(ok.is_ok());
        let headers = ok.unwrap();
        assert_eq!(
            headers.get("apikey").unwrap().to_str().unwrap(),
            DEFAULT_SUPABASE_PUBLISHABLE_KEY
        );
        assert!(headers
            .get(AUTHORIZATION)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("Bearer eyJ"));
    }

    #[tokio::test]
    async fn singleflight_refresh_executes_once_and_persists_rotated_token() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hit_count = Arc::new(AtomicUsize::new(0));
        let hit_clone = hit_count.clone();
        let user_id = Uuid::new_v4();

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let hc = hit_clone.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    let n = hc.fetch_add(1, Ordering::SeqCst) + 1;
                    tokio::time::sleep(std::time::Duration::from_millis(40)).await;
                    let body = serde_json::json!({
                        "access_token": format!("eyJ_fresh_{n}"),
                        "refresh_token": format!("rotated_refresh_{n}"),
                        "expires_in": 3600,
                        "user": { "id": user_id, "email": "test@example.com" }
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let client = SupabaseClient::new(Some(format!("http://{addr}")), None).unwrap();
        let persisted = Arc::new(RwLock::new(Vec::<String>::new()));
        let persisted_clone = persisted.clone();
        client
            .set_session_updated_callback(Arc::new(move |sess| {
                let p = persisted_clone.clone();
                Box::pin(async move {
                    p.write().await.push(sess.refresh_token);
                })
            }))
            .await;

        client
            .set_session(Some(AuthSession {
                access_token: "stale_access".to_string(),
                refresh_token: "initial_refresh".to_string(),
                expires_at: Utc::now() - ChronoDuration::seconds(300),
                user_id,
                email: "test@example.com".to_string(),
            }))
            .await;

        let mut handles = Vec::new();
        for _ in 0..5 {
            let c = client.clone();
            handles.push(tokio::spawn(async move { c.ensure_valid_jwt().await }));
        }
        for h in handles {
            let res = h.await.unwrap().unwrap();
            assert_eq!(res.refresh_token, "rotated_refresh_1");
        }

        assert_eq!(hit_count.load(Ordering::SeqCst), 1);
        assert_eq!(*persisted.read().await, vec!["rotated_refresh_1".to_string()]);
    }

    #[tokio::test]
    async fn invalid_refresh_token_400_returns_typed_error() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await;
                let body = r#"{"error":"invalid_grant","error_description":"Invalid Refresh Token: Already Used"}"#;
                let resp = format!(
                    "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let client = SupabaseClient::new(Some(format!("http://{addr}")), None).unwrap();
        client
            .set_session(Some(AuthSession {
                access_token: "stale".to_string(),
                refresh_token: "revoked".to_string(),
                expires_at: Utc::now() - ChronoDuration::seconds(300),
                user_id: Uuid::new_v4(),
                email: "test@example.com".to_string(),
            }))
            .await;

        let err = client.ensure_valid_jwt().await.unwrap_err();
        assert!(err.downcast_ref::<InvalidRefreshTokenError>().is_some());
    }

    #[tokio::test]
    async fn safe_slot_move_uses_rpc_and_threshold_patch_never_touches_ace_slot() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(RwLock::new(Vec::<String>::new()));
        let req_clone = requests.clone();

        tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut socket, _)) = listener.accept().await {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                    req_clone.write().await.push(raw);
                    let resp = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
                    let _ = socket.write_all(resp.as_bytes()).await;
                }
            }
        });

        let client = SupabaseClient::new(Some(format!("http://{addr}")), None).unwrap();
        client
            .set_session(Some(AuthSession {
                access_token: "eyJhbGciOiJIUzI1NiJ9.valid.sig".to_string(),
                refresh_token: "ref".to_string(),
                expires_at: Utc::now() + ChronoDuration::hours(1),
                user_id: Uuid::new_v4(),
                email: "marco@example.com".to_string(),
            }))
            .await;

        let spool_id = Uuid::new_v4();
        client.move_spool_slot(spool_id, Some(2)).await.unwrap();
        client
            .update_spool_threshold_and_archived(spool_id, 75.0, false)
            .await
            .unwrap();

        let recorded = requests.read().await.clone();
        assert_eq!(recorded.len(), 2);
        assert!(recorded[0].contains("POST /rest/v1/rpc/move_spool_slot"));
        assert!(recorded[0].contains("\"p_new_ace_slot\":2"));
        assert!(recorded[1].contains("PATCH /rest/v1/spools"));
        assert!(!recorded[1].contains("ace_slot"));
    }

    #[test]
    fn raw_spool_row_deserializes_null_and_zero_partner_reserved_remaining() {
        let json = serde_json::json!([
            {
                "id": Uuid::new_v4(),
                "group_id": Uuid::new_v4(),
                "name": "Legacy Spool",
                "material": "PLA",
                "color_hex": "#FF5C1B",
                "initial_total_grams": 1000.0,
                "ace_slot": 1,
                "last_ace_slot": 1,
                "ace_sku": null,
                "source": "manual",
                "low_threshold_grams": 50.0,
                "archived": false,
                "needs_setup": false,
                "partner_reserved_remaining": null,
                "updated_at": Utc::now(),
                "spool_quotas": []
            },
            {
                "id": Uuid::new_v4(),
                "group_id": Uuid::new_v4(),
                "name": "Zero Partner Spool",
                "material": "PETG",
                "color_hex": "#5BC0EB",
                "initial_total_grams": 1000.0,
                "ace_slot": null,
                "last_ace_slot": null,
                "ace_sku": null,
                "source": "manual",
                "low_threshold_grams": 50.0,
                "archived": false,
                "needs_setup": false,
                "partner_reserved_remaining": 0.0,
                "updated_at": Utc::now(),
                "spool_quotas": []
            }
        ]);
        let rows: Vec<RawSpoolRow> = serde_json::from_value(json).unwrap();
        assert_eq!(rows[0].partner_reserved_remaining, None);
        assert_eq!(rows[1].partner_reserved_remaining, Some(0.0));
    }

    #[tokio::test]
    async fn reverted_cloud_log_can_be_reattributed() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let group_id = Uuid::new_v4();
        let reverted_orig_id = Uuid::new_v4();
        let active_orig_id = Uuid::new_v4();
        let undo_row_id = Uuid::new_v4();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let body = serde_json::json!([
                    {
                        "id": undo_row_id,
                        "cloud_project_id": null,
                        "reverted_log_id": reverted_orig_id
                    },
                    {
                        "id": reverted_orig_id,
                        "cloud_project_id": "cloud-wrong-spool-1",
                        "reverted_log_id": null
                    },
                    {
                        "id": active_orig_id,
                        "cloud_project_id": "cloud-good-spool-2",
                        "reverted_log_id": null
                    }
                ])
                .to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let client = SupabaseClient::new(Some(format!("http://{addr}")), None).unwrap();
        client
            .set_session(Some(AuthSession {
                access_token: "eyJhbGciOiJIUzI1NiJ9.valid.sig".to_string(),
                refresh_token: "ref".to_string(),
                expires_at: Utc::now() + ChronoDuration::hours(1),
                user_id: Uuid::new_v4(),
                email: "marco@example.com".to_string(),
            }))
            .await;

        let known_ids = client.fetch_logged_cloud_project_ids(group_id).await.unwrap();
        assert_eq!(known_ids, vec!["cloud-good-spool-2".to_string()]);
    }
}
