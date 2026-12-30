use super::client::{EncryptedLogRow, RecordUsageRpcPayload};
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
        let conn = Connection::open(db_path)
            .with_context(|| format!("Impossibile aprire SQLite cache {}", db_path.display()))?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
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
        let _ = conn.execute(
            "ALTER TABLE pending_usage_ops ADD COLUMN dedup_key TEXT",
            [],
        );
        let _ = conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_usage_dedup ON pending_usage_ops (dedup_key) WHERE dedup_key IS NOT NULL",
            [],
        );
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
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
            "SELECT log_id, rpc_payload_json, retry_count FROM pending_usage_ops ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let log_id_str: String = row.get(0)?;
            let payload_str: String = row.get(1)?;
            let retry_count: u32 = row.get(2)?;
            Ok((log_id_str, payload_str, retry_count))
        })?;

        let mut out = Vec::new();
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
            }
        }
        Ok(out)
    }

    pub fn pending_count(&self) -> Result<usize> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("SQLite mutex poisoned"))?;
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM pending_usage_ops", [], |r| r.get(0))?;
        Ok(count.max(0) as usize)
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
}
