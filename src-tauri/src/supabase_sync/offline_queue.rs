use super::client::{EncryptedLogRow, GroupMemberRecord, GroupRecord, RecordUsageRpcPayload};
use crate::core::spool_engine::Spool;
use anyhow::{Context, Result};
use chrono::Utc;
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct PendingUsageOp {
    pub log_id: Uuid,
    pub payload: RecordUsageRpcPayload,
    pub retry_count: u32,
}

#[derive(Clone)]
pub struct OfflineQueue {
    conn: Arc<Mutex<Connection>>,
}

impl OfflineQueue {
    pub fn open_default() -> Result<Self> {
        let base = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("SpoolSplit");
        std::fs::create_dir_all(&base)
            .with_context(|| format!("Impossibile creare directory dati {}", base.display()))?;
        Self::open_at(&base.join("cache.db"))
    }

    pub fn open_at(db_path: &Path) -> Result<Self> {
        let mut conn = Connection::open(db_path)
            .with_context(|| format!("Impossibile aprire SQLite cache {}", db_path.display()))?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            ",
        )?;
        Self::migrate(&mut conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    fn has_column(tx: &rusqlite::Transaction<'_>, table: &str, column: &str) -> Result<bool> {
        let mut stmt = tx.prepare(&format!("PRAGMA table_info({table})"))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(1)?;
            if name.eq_ignore_ascii_case(column) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn migrate(conn: &mut Connection) -> Result<()> {
        let current_version: i64 =
            conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;

        if current_version < 1 {
            let tx = conn.transaction()?;
            tx.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS cached_groups (
                    user_id TEXT PRIMARY KEY,
                    json_data TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS cached_group_members (
                    group_id TEXT PRIMARY KEY,
                    json_data TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS cached_spools (
                    group_id TEXT PRIMARY KEY,
                    json_data TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS cached_logs (
                    group_id TEXT PRIMARY KEY,
                    json_data TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS pending_usage_ops (
                    log_id TEXT PRIMARY KEY,
                    rpc_payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    retry_count INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT
                );
                ",
            )?;
            if !Self::has_column(&tx, "pending_usage_ops", "dedup_key")? {
                tx.execute("ALTER TABLE pending_usage_ops ADD COLUMN dedup_key TEXT", [])?;
            }
            tx.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_usage_dedup ON pending_usage_ops (dedup_key) WHERE dedup_key IS NOT NULL",
                [],
            )?;
            tx.pragma_update(None, "user_version", 1i64)?;
            tx.commit()?;
        }

        if current_version < 2 {
            let tx = conn.transaction()?;
            if !Self::has_column(&tx, "pending_usage_ops", "dead_letter")? {
                tx.execute(
                    "ALTER TABLE pending_usage_ops ADD COLUMN dead_letter INTEGER NOT NULL DEFAULT 0",
                    [],
                )?;
            }
            tx.pragma_update(None, "user_version", 2i64)?;
            tx.commit()?;
        }

        Ok(())
    }

    pub fn enqueue_usage(&self, payload: &RecordUsageRpcPayload) -> Result<()> {
        let json = serde_json::to_string(payload)?;
        let dedup_key = payload.p_cloud_project_id.as_ref().map(|proj_id| {
            format!("{}:{}:{}", payload.p_group_id, payload.p_spool_id, proj_id)
        });
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        conn.execute(
            "INSERT OR IGNORE INTO pending_usage_ops (log_id, rpc_payload_json, created_at, retry_count, dedup_key)
             VALUES (?1, ?2, ?3, 0, ?4)",
            params![
                payload.p_log_id.to_string(),
                json,
                Utc::now().to_rfc3339(),
                dedup_key
            ],
        )?;
        Ok(())
    }

    pub fn list_pending(&self) -> Result<Vec<PendingUsageOp>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT log_id, rpc_payload_json, retry_count FROM pending_usage_ops WHERE dead_letter = 0 ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let log_id_str: String = row.get(0)?;
            let payload_str: String = row.get(1)?;
            let retry_count: u32 = row.get(2)?;
            Ok((log_id_str, payload_str, retry_count))
        })?;

        let mut out = Vec::new();
        let mut corrupted_ids = Vec::new();
        for row in rows {
            let (id_s, json_s, retry_count) = row?;
            if let (Ok(log_id), Ok(payload)) = (
                Uuid::parse_str(&id_s),
                serde_json::from_str::<RecordUsageRpcPayload>(&json_s),
            ) {
                out.push(PendingUsageOp {
                    log_id,
                    payload,
                    retry_count,
                });
            } else {
                corrupted_ids.push(id_s);
            }
        }
        drop(stmt);
        for bad_id in corrupted_ids {
            let _ = conn.execute(
                "UPDATE pending_usage_ops SET dead_letter = 1, last_error = 'Corrupted payload' WHERE log_id = ?1",
                params![bad_id],
            );
        }
        Ok(out)
    }

    pub fn pending_count(&self) -> Result<usize> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM pending_usage_ops WHERE dead_letter = 0",
            [],
            |r| r.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    pub fn dead_letter_count(&self) -> Result<usize> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM pending_usage_ops WHERE dead_letter = 1",
            [],
            |r| r.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    pub fn mark_dead_letter(&self, log_id: Uuid, err: &str) -> Result<()> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        conn.execute(
            "UPDATE pending_usage_ops SET dead_letter = 1, last_error = ?2 WHERE log_id = ?1",
            params![log_id.to_string(), err],
        )?;
        Ok(())
    }

    pub fn mark_synced(&self, log_id: Uuid) -> Result<()> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        conn.execute(
            "DELETE FROM pending_usage_ops WHERE log_id = ?1",
            params![log_id.to_string()],
        )?;
        Ok(())
    }

    pub fn mark_retry_error(&self, log_id: Uuid, err: &str) -> Result<()> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        conn.execute(
            "UPDATE pending_usage_ops SET retry_count = retry_count + 1, last_error = ?2 WHERE log_id = ?1",
            params![log_id.to_string(), err],
        )?;
        Ok(())
    }

    pub fn save_cached_groups(&self, user_id: Uuid, groups: &[GroupRecord]) -> Result<()> {
        let json = serde_json::to_string(groups)?;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        conn.execute(
            "INSERT INTO cached_groups (user_id, json_data, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(user_id) DO UPDATE SET json_data = excluded.json_data, updated_at = excluded.updated_at",
            params![user_id.to_string(), json, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn load_cached_groups(&self, user_id: Uuid) -> Result<Vec<GroupRecord>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        let mut stmt = conn.prepare("SELECT json_data FROM cached_groups WHERE user_id = ?1")?;
        let mut rows = stmt.query(params![user_id.to_string()])?;
        if let Some(row) = rows.next()? {
            let json: String = row.get(0)?;
            Ok(serde_json::from_str(&json)?)
        } else {
            Ok(Vec::new())
        }
    }

    pub fn save_cached_group_members(
        &self,
        group_id: Uuid,
        members: &[GroupMemberRecord],
    ) -> Result<()> {
        let json = serde_json::to_string(members)?;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        conn.execute(
            "INSERT INTO cached_group_members (group_id, json_data, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(group_id) DO UPDATE SET json_data = excluded.json_data, updated_at = excluded.updated_at",
            params![group_id.to_string(), json, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn load_cached_group_members(&self, group_id: Uuid) -> Result<Vec<GroupMemberRecord>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        let mut stmt =
            conn.prepare("SELECT json_data FROM cached_group_members WHERE group_id = ?1")?;
        let mut rows = stmt.query(params![group_id.to_string()])?;
        if let Some(row) = rows.next()? {
            let json: String = row.get(0)?;
            Ok(serde_json::from_str(&json)?)
        } else {
            Ok(Vec::new())
        }
    }

    pub fn save_cached_spools(&self, group_id: Uuid, spools: &[Spool]) -> Result<()> {
        let json = serde_json::to_string(spools)?;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        conn.execute(
            "INSERT INTO cached_spools (group_id, json_data, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(group_id) DO UPDATE SET json_data = excluded.json_data, updated_at = excluded.updated_at",
            params![group_id.to_string(), json, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn load_cached_spools(&self, group_id: Uuid) -> Result<Vec<Spool>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        let mut stmt = conn.prepare("SELECT json_data FROM cached_spools WHERE group_id = ?1")?;
        let mut rows = stmt.query(params![group_id.to_string()])?;
        if let Some(row) = rows.next()? {
            let json: String = row.get(0)?;
            Ok(serde_json::from_str(&json)?)
        } else {
            Ok(Vec::new())
        }
    }

    pub fn save_cached_logs(&self, group_id: Uuid, logs: &[EncryptedLogRow]) -> Result<()> {
        let json = serde_json::to_string(logs)?;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        conn.execute(
            "INSERT INTO cached_logs (group_id, json_data, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(group_id) DO UPDATE SET json_data = excluded.json_data, updated_at = excluded.updated_at",
            params![group_id.to_string(), json, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn load_cached_logs(&self, group_id: Uuid) -> Result<Vec<EncryptedLogRow>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        let mut stmt = conn.prepare("SELECT json_data FROM cached_logs WHERE group_id = ?1")?;
        let mut rows = stmt.query(params![group_id.to_string()])?;
        if let Some(row) = rows.next()? {
            let json: String = row.get(0)?;
            Ok(serde_json::from_str(&json)?)
        } else {
            Ok(Vec::new())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::spool_engine::UserDeduction;

    #[test]
    fn offline_queue_persists_encrypted_ops_and_clears_on_sync() {
        let tmp = std::env::temp_dir().join(format!("spoolsplit_test_{}.db", Uuid::new_v4()));
        let queue = OfflineQueue::open_at(&tmp).unwrap();

        let group_id = Uuid::new_v4();
        let spool_id = Uuid::new_v4();
        let log_id = Uuid::new_v4();
        let op = RecordUsageRpcPayload {
            p_log_id: log_id,
            p_group_id: group_id,
            p_spool_id: spool_id,
            p_status: "cancelled".to_string(),
            p_grams_deducted: 14.2,
            p_encrypted_payload: "CIPHERTEXT_B64".to_string(),
            p_nonce: "NONCE_B64".to_string(),
            p_deductions: vec![UserDeduction {
                user_id: Uuid::new_v4(),
                grams: 14.2,
            }],
            p_cloud_project_id: Some("cloud-proj-42".to_string()),
        };

        queue.enqueue_usage(&op).unwrap();
        let mut dup = op.clone();
        dup.p_log_id = Uuid::new_v4();
        queue.enqueue_usage(&dup).unwrap();
        assert_eq!(queue.pending_count().unwrap(), 1);

        let list = queue.list_pending().unwrap();
        assert_eq!(list[0].log_id, log_id);
        assert_eq!(list[0].payload.p_encrypted_payload, "CIPHERTEXT_B64");

        queue.mark_synced(log_id).unwrap();
        assert_eq!(queue.pending_count().unwrap(), 0);
        let _ = std::fs::remove_file(tmp);
    }

    #[test]
    fn offline_cache_persists_groups_and_members_across_restart() {
        let tmp = std::env::temp_dir().join(format!("spoolsplit_groups_{}.db", Uuid::new_v4()));
        let user_id = Uuid::new_v4();
        let group_id = Uuid::new_v4();

        {
            let queue = OfflineQueue::open_at(&tmp).unwrap();
            let group = GroupRecord {
                id: group_id,
                name: "Kobra 3 Casa".to_string(),
                invite_code: "ABCD1234".to_string(),
                kdf_salt: "c3Bvb2xzcGxpdHNhbHQxNg==".to_string(),
                key_canary: Some("canary_ct".to_string()),
                key_canary_nonce: Some("canary_iv".to_string()),
                created_by: user_id,
                created_at: Utc::now(),
                encrypted_anycubic_token: None,
                anycubic_token_nonce: None,
                anycubic_token_updated_at: None,
                selected_printer_id: None,
                connected_printer_name: Some("Kobra 3".to_string()),
                connected_printer_online: true,
                ace_slots_snapshot: vec![],
                dismissed_cloud_ids: vec![],
                history_since_ts: 1_796_922_045,
            };
            let members = vec![GroupMemberRecord {
                group_id,
                user_id,
                display_name: "Marco".to_string(),
                role: "owner".to_string(),
                joined_at: Utc::now(),
            }];
            queue.save_cached_groups(user_id, &[group]).unwrap();
            queue.save_cached_group_members(group_id, &members).unwrap();
        }

        let reopened = OfflineQueue::open_at(&tmp).unwrap();
        let groups = reopened.load_cached_groups(user_id).unwrap();
        let members = reopened.load_cached_group_members(group_id).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].id, group_id);
        assert_eq!(groups[0].key_canary.as_deref(), Some("canary_ct"));
        assert_eq!(members.len(), 1);
        assert_eq!(members[0].display_name, "Marco");
        let _ = std::fs::remove_file(tmp);
    }

    #[test]
    fn corrupted_pending_row_moves_to_dead_letter_without_phantom_count() {
        let tmp = std::env::temp_dir().join(format!("spoolsplit_dlq_{}.db", Uuid::new_v4()));
        let queue = OfflineQueue::open_at(&tmp).unwrap();
        {
            let conn = queue.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO pending_usage_ops (log_id, rpc_payload_json, created_at, retry_count)
                 VALUES (?1, ?2, ?3, 0)",
                params![Uuid::new_v4().to_string(), "{bad json", Utc::now().to_rfc3339()],
            )
            .unwrap();
        }
        assert_eq!(queue.pending_count().unwrap(), 1);
        let listed = queue.list_pending().unwrap();
        assert!(listed.is_empty());
        assert_eq!(queue.pending_count().unwrap(), 0);
        assert_eq!(queue.dead_letter_count().unwrap(), 1);
        let _ = std::fs::remove_file(tmp);
    }
}
