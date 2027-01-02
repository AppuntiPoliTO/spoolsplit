use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, Context, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::path::PathBuf;
use tracing::error;
use uuid::Uuid;
use zeroize::Zeroizing;

const KEYRING_SERVICE: &str = "SpoolSplit";
const KEYRING_SESSION_USER: &str = "supabase_session_v1";
const KEYRING_ANYCUBIC_TOKEN_USER: &str = "anycubic_token_v1";
const KEYRING_ANYCUBIC_OVERFLOW_KEY_USER: &str = "anycubic_token_key_v1";
const OVERFLOW_MARKER: &str = "__SPOOLSPLIT_OVERFLOW_V1__";
/// Safe margin below Windows CredWriteW 2560-byte UTF-16LE limit (1280 UTF-16 code units).
const CRED_MAX_UTF16_BYTES: usize = 2400;
const CANARY_MAGIC: &str = "spoolsplit_canary";

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedSessionCompact {
    pub refresh_token: String,
    pub user_id: Uuid,
    pub email: String,
}

impl std::fmt::Debug for SavedSessionCompact {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SavedSessionCompact")
            .field("refresh_token", &"[REDACTED]")
            .field("user_id", &self.user_id)
            .field("email", &self.email)
            .finish()
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AnycubicTokenSecret {
    pub raw_input_token: String,
    #[serde(default)]
    pub xx_token: Option<String>,
    #[serde(default)]
    pub updated_by: String,
}

impl std::fmt::Debug for AnycubicTokenSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AnycubicTokenSecret")
            .field("raw_input_token", &"[REDACTED]")
            .field("xx_token", &self.xx_token.as_ref().map(|_| "[REDACTED]"))
            .field("updated_by", &self.updated_by)
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedBlob {
    pub ciphertext_b64: String,
    pub nonce_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct CanaryPayload {
    v: u8,
    magic: String,
}

#[derive(Clone)]
pub struct GroupCipher {
    key: Zeroizing<[u8; 32]>,
}

impl std::fmt::Debug for GroupCipher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GroupCipher")
            .field("key", &"[REDACTED]")
            .finish()
    }
}

impl GroupCipher {
    /// Generates a random 16-byte salt encoded in Base64 for Argon2id group key derivation.
    pub fn generate_kdf_salt() -> String {
        let mut salt = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut salt);
        B64.encode(salt)
    }

    /// Derives a 256-bit AES-GCM key from the shared passphrase and group salt using Argon2id.
    pub fn derive_key(passphrase: &str, kdf_salt_b64: &str) -> Result<Self> {
        if passphrase.trim().is_empty() {
            return Err(anyhow!("La passphrase condivisa non può essere vuota"));
        }
        let salt = B64
            .decode(kdf_salt_b64.trim())
            .context("Salt KDF non valido (Base64 malformato)")?;
        if salt.len() < 8 {
            return Err(anyhow!("Salt KDF troppo corto"));
        }

        // 64 MiB memory, 3 iterations, 1 lane — strong Argon2id configuration
        let params = Params::new(65_536, 3, 1, Some(32))
            .map_err(|e| anyhow!("Parametri Argon2id non validi: {e}"))?;
        let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);

        let mut key = Zeroizing::new([0u8; 32]);
        argon2
            .hash_password_into(passphrase.as_bytes(), &salt, &mut *key)
            .map_err(|e| anyhow!("Errore derivazione chiave Argon2id: {e}"))?;

        Ok(Self { key })
    }

    /// Reconstructs a `GroupCipher` directly from a 32-byte Base64-encoded key.
    pub fn from_key_b64(key_b64: &str) -> Result<Self> {
        let decoded = Zeroizing::new(
            B64.decode(key_b64.trim())
                .context("Chiave gruppo salvata non valida (Base64)")?,
        );
        if decoded.len() != 32 {
            return Err(anyhow!("Lunghezza chiave gruppo non valida"));
        }
        let mut key = Zeroizing::new([0u8; 32]);
        key.copy_from_slice(&decoded);
        Ok(Self { key })
    }

    /// Exports the raw 32-byte key as Base64 (44 chars) for safe OS Credential Manager storage.
    pub fn export_key_b64(&self) -> String {
        B64.encode(*self.key)
    }

    /// Creates an encrypted canary payload bound to `group_id` so wrong passphrases are rejected immediately.
    pub fn create_canary(&self, group_id: Uuid) -> Result<EncryptedBlob> {
        let aad = format!("{group_id}:canary");
        let payload = CanaryPayload {
            v: 1,
            magic: CANARY_MAGIC.to_string(),
        };
        self.encrypt_json(&payload, aad.as_bytes())
    }

    /// Verifies an encrypted group canary against the derived key.
    pub fn verify_canary(
        &self,
        group_id: Uuid,
        canary_b64: &str,
        nonce_b64: &str,
    ) -> Result<()> {
        let aad = format!("{group_id}:canary");
        let blob = EncryptedBlob {
            ciphertext_b64: canary_b64.to_string(),
            nonce_b64: nonce_b64.to_string(),
        };
        let parsed: CanaryPayload = self
            .decrypt_json(&blob, aad.as_bytes())
            .map_err(|_| anyhow!("Passphrase errata: impossibile sbloccare questo gruppo."))?;
        if parsed.v != 1 || parsed.magic != CANARY_MAGIC {
            return Err(anyhow!(
                "Passphrase errata: verifica canary non riuscita."
            ));
        }
        Ok(())
    }

    /// Encrypts any JSON-serializable payload with AES-256-GCM and a fresh random 96-bit nonce.
    pub fn encrypt_json<T: Serialize>(&self, payload: &T, aad: &[u8]) -> Result<EncryptedBlob> {
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        self.encrypt_json_with_nonce(payload, aad, &nonce_bytes)
    }

    /// Encrypts JSON payload with an explicit 96-bit nonce (used internally & for cross-compat vector tests).
    fn encrypt_json_with_nonce<T: Serialize>(
        &self,
        payload: &T,
        aad: &[u8],
        nonce_bytes: &[u8; 12],
    ) -> Result<EncryptedBlob> {
        let plaintext = Zeroizing::new(
            serde_json::to_vec(payload).context("Serializzazione JSON payload fallita")?,
        );
        let cipher = Aes256Gcm::new_from_slice(&*self.key)
            .map_err(|e| anyhow!("Inizializzazione AES-256-GCM fallita: {e}"))?;

        let nonce = Nonce::from_slice(nonce_bytes);
        let ciphertext = cipher
            .encrypt(
                nonce,
                Payload {
                    msg: plaintext.as_slice(),
                    aad,
                },
            )
            .map_err(|_| anyhow!("Cifratura AES-256-GCM fallita"))?;

        Ok(EncryptedBlob {
            ciphertext_b64: B64.encode(ciphertext),
            nonce_b64: B64.encode(nonce_bytes),
        })
    }

    /// Decrypts and authenticates an AES-256-GCM payload with AAD verification.
    pub fn decrypt_json<T: DeserializeOwned>(
        &self,
        blob: &EncryptedBlob,
        aad: &[u8],
    ) -> Result<T> {
        let ciphertext = B64
            .decode(blob.ciphertext_b64.trim())
            .context("Ciphertext Base64 non valido")?;
        let nonce_bytes = B64
            .decode(blob.nonce_b64.trim())
            .context("Nonce Base64 non valido")?;
        if nonce_bytes.len() != 12 {
            return Err(anyhow!("Lunghezza nonce non valida"));
        }

        let cipher = Aes256Gcm::new_from_slice(&*self.key)
            .map_err(|e| anyhow!("Inizializzazione AES-256-GCM fallita: {e}"))?;
        let nonce = Nonce::from_slice(&nonce_bytes);

        let plaintext = Zeroizing::new(
            cipher
                .decrypt(
                    nonce,
                    Payload {
                        msg: ciphertext.as_slice(),
                        aad,
                    },
                )
                .map_err(|_| {
                    anyhow!("Decifratura fallita: passphrase errata o dati manomessi")
                })?,
        );

        serde_json::from_slice(&plaintext).context("Deserializzazione payload decifrato fallita")
    }
}

fn utf16le_byte_len(s: &str) -> usize {
    s.encode_utf16().count() * 2
}

fn compact_anycubic_secret(secret: &AnycubicTokenSecret) -> AnycubicTokenSecret {
    let mut out = secret.clone();
    if out.xx_token.as_deref() == Some(out.raw_input_token.as_str()) {
        out.xx_token = None;
    }
    out
}

fn anycubic_overflow_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("SpoolSplit")
        .join("anycubic_token.enc")
}

fn group_key_account(user_id: Uuid, group_id: Uuid) -> String {
    format!("group_key_v1:{user_id}:{group_id}")
}

/// Safe storage of compact Supabase session, E2EE group keys, and Anycubic tokens inside Windows Credential Manager.
pub struct CredentialStore;

impl CredentialStore {
    pub fn save_session_compact(compact: &SavedSessionCompact) -> Result<()> {
        let json = Zeroizing::new(
            serde_json::to_string(compact).context("Serializzazione sessione compatta fallita")?,
        );
        if utf16le_byte_len(&json) > CRED_MAX_UTF16_BYTES {
            return Err(anyhow!(
                "Sessione compatta supera il limite Windows Credential Manager"
            ));
        }
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_SESSION_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        if let Err(err) = entry.set_password(&json) {
            error!("Errore salvataggio sessione nel Credential Manager: {err}");
            return Err(anyhow!(
                "Salvataggio sessione nel Credential Manager fallito: {err}"
            ));
        }
        Ok(())
    }

    pub fn load_session_compact() -> Result<Option<SavedSessionCompact>> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_SESSION_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.get_password() {
            Ok(secret) => {
                let parsed = serde_json::from_str::<SavedSessionCompact>(&secret)
                    .context("Sessione salvata nel Credential Manager corrotta")?;
                Ok(Some(parsed))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => {
                error!("Errore lettura sessione dal Credential Manager: {err}");
                Err(anyhow!("Errore lettura Credential Manager: {err}"))
            }
        }
    }

    pub fn clear_session() -> Result<()> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_SESSION_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(anyhow!("Errore rimozione Credential Manager: {err}")),
        }
    }

    pub fn save_group_key(user_id: Uuid, group_id: Uuid, key_b64: &str) -> Result<()> {
        if utf16le_byte_len(key_b64) > CRED_MAX_UTF16_BYTES {
            return Err(anyhow!("Chiave gruppo troppo lunga per Credential Manager"));
        }
        let account = group_key_account(user_id, group_id);
        let entry = keyring::Entry::new(KEYRING_SERVICE, &account)
            .context("Impossibile accedere a Windows Credential Manager")?;
        if let Err(err) = entry.set_password(key_b64) {
            error!("Errore salvataggio chiave gruppo nel Credential Manager: {err}");
            return Err(anyhow!(
                "Salvataggio chiave gruppo nel Credential Manager fallito: {err}"
            ));
        }
        Ok(())
    }

    pub fn load_group_key(user_id: Uuid, group_id: Uuid) -> Result<Option<String>> {
        let account = group_key_account(user_id, group_id);
        let entry = keyring::Entry::new(KEYRING_SERVICE, &account)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => {
                error!("Errore lettura chiave gruppo dal Credential Manager: {err}");
                Err(anyhow!("Errore lettura chiave gruppo Credential Manager: {err}"))
            }
        }
    }

    pub fn clear_group_key(user_id: Uuid, group_id: Uuid) -> Result<()> {
        let account = group_key_account(user_id, group_id);
        let entry = keyring::Entry::new(KEYRING_SERVICE, &account)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(anyhow!("Errore rimozione chiave gruppo Credential Manager: {err}")),
        }
    }

    pub fn save_anycubic_token_secret(secret: &AnycubicTokenSecret) -> Result<()> {
        let compact = compact_anycubic_secret(secret);
        let json = Zeroizing::new(serde_json::to_string(&compact)?);
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_TOKEN_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;

        if utf16le_byte_len(&json) <= CRED_MAX_UTF16_BYTES {
            entry
                .set_password(&json)
                .context("Salvataggio token Anycubic nel Credential Manager fallito")?;
            let _ = std::fs::remove_file(anycubic_overflow_path());
            return Ok(());
        }

        // Token exceeds CredWriteW 2560-byte UTF-16LE limit: encrypt with a 32-byte key stored in Credential Manager
        let mut raw_key = Zeroizing::new([0u8; 32]);
        rand::thread_rng().fill_bytes(&mut *raw_key);
        let key_b64 = Zeroizing::new(B64.encode(*raw_key));

        let cipher = GroupCipher { key: raw_key };
        let blob = cipher.encrypt_json(&compact, b"anycubic_token_overflow_v1")?;
        let path = anycubic_overflow_path();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let tmp_path = path.with_extension("enc.tmp");
        std::fs::write(&tmp_path, serde_json::to_string(&blob)?)?;

        let key_entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_OVERFLOW_KEY_USER)
            .context("Impossibile accedere a Windows Credential Manager per overflow key")?;
        if let Err(err) = key_entry.set_password(&key_b64) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(anyhow!("Salvataggio chiave overflow Anycubic fallito: {err}"));
        }

        if let Err(err) = std::fs::rename(&tmp_path, &path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(anyhow!("Salvataggio file overflow Anycubic fallito: {err}"));
        }

        entry
            .set_password(OVERFLOW_MARKER)
            .context("Salvataggio marker overflow Anycubic nel Credential Manager fallito")?;
        Ok(())
    }

    pub fn load_anycubic_token_secret() -> Result<Option<AnycubicTokenSecret>> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_TOKEN_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.get_password() {
            Ok(raw) if raw == OVERFLOW_MARKER => {
                let key_entry =
                    keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_OVERFLOW_KEY_USER)
                        .context("Impossibile accedere a chiave overflow Anycubic")?;
                let key_b64 = match key_entry.get_password() {
                    Ok(k) => k,
                    Err(keyring::Error::NoEntry) => return Ok(None),
                    Err(err) => return Err(anyhow!("Errore lettura chiave overflow: {err}")),
                };
                let cipher = GroupCipher::from_key_b64(&key_b64)?;
                let path = anycubic_overflow_path();
                if !path.is_file() {
                    return Ok(None);
                }
                let file_str = std::fs::read_to_string(&path)?;
                let blob: EncryptedBlob = serde_json::from_str(&file_str)?;
                let secret = cipher.decrypt_json::<AnycubicTokenSecret>(
                    &blob,
                    b"anycubic_token_overflow_v1",
                )?;
                Ok(Some(secret))
            }
            Ok(raw) => {
                let parsed = serde_json::from_str::<AnycubicTokenSecret>(&raw)?;
                Ok(Some(parsed))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => {
                error!("Errore lettura token Anycubic Credential Manager: {err}");
                Err(anyhow!(
                    "Errore lettura token Anycubic Credential Manager: {err}"
                ))
            }
        }
    }

    pub fn clear_anycubic_token() -> Result<()> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_TOKEN_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(err) => return Err(anyhow!("Errore rimozione token Anycubic Credential Manager: {err}")),
        }
        if let Ok(key_entry) =
            keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_OVERFLOW_KEY_USER)
        {
            let _ = key_entry.delete_credential();
        }
        let path = anycubic_overflow_path();
        let _ = std::fs::remove_file(path.with_extension("enc.tmp"));
        let _ = std::fs::remove_file(path);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
    struct SamplePayload {
        filename: String,
        grams: f64,
        stopped_layer: Option<u32>,
    }

    #[test]
    fn roundtrip_encrypt_decrypt_succeeds() {
        let salt = GroupCipher::generate_kdf_salt();
        let cipher = GroupCipher::derive_key("super-passphrase-condivisa", &salt).unwrap();
        let aad = b"group-1:spool-1";

        let original = SamplePayload {
            filename: "kobra3_benchy.gcode".to_string(),
            grams: 18.42,
            stopped_layer: Some(47),
        };

        let blob = cipher.encrypt_json(&original, aad).unwrap();
        let decrypted: SamplePayload = cipher.decrypt_json(&blob, aad).unwrap();
        assert_eq!(original, decrypted);
    }

    #[test]
    fn unique_nonces_per_encryption() {
        let salt = GroupCipher::generate_kdf_salt();
        let cipher = GroupCipher::derive_key("passphrase-123", &salt).unwrap();
        let payload = SamplePayload {
            filename: "test.gcode".to_string(),
            grams: 10.0,
            stopped_layer: None,
        };

        let b1 = cipher.encrypt_json(&payload, b"aad").unwrap();
        let b2 = cipher.encrypt_json(&payload, b"aad").unwrap();
        assert_ne!(b1.nonce_b64, b2.nonce_b64);
        assert_ne!(b1.ciphertext_b64, b2.ciphertext_b64);
    }

    #[test]
    fn wrong_passphrase_fails_decryption() {
        let salt = GroupCipher::generate_kdf_salt();
        let cipher_a = GroupCipher::derive_key("giusta", &salt).unwrap();
        let cipher_b = GroupCipher::derive_key("sbagliata", &salt).unwrap();
        let payload = SamplePayload {
            filename: "secret.gcode".to_string(),
            grams: 5.5,
            stopped_layer: None,
        };

        let blob = cipher_a.encrypt_json(&payload, b"aad").unwrap();
        let res: Result<SamplePayload> = cipher_b.decrypt_json(&blob, b"aad");
        assert!(res.is_err());
    }

    #[test]
    fn canary_creation_and_verification_rejects_wrong_passphrase_and_wrong_group() {
        let salt = GroupCipher::generate_kdf_salt();
        let group_id = Uuid::new_v4();
        let other_group = Uuid::new_v4();
        let cipher_ok = GroupCipher::derive_key("passphrase-corretta", &salt).unwrap();
        let cipher_bad = GroupCipher::derive_key("passphrase-sbagliata", &salt).unwrap();

        let canary = cipher_ok.create_canary(group_id).unwrap();
        assert!(cipher_ok
            .verify_canary(group_id, &canary.ciphertext_b64, &canary.nonce_b64)
            .is_ok());
        assert!(cipher_bad
            .verify_canary(group_id, &canary.ciphertext_b64, &canary.nonce_b64)
            .is_err());
        assert!(cipher_ok
            .verify_canary(other_group, &canary.ciphertext_b64, &canary.nonce_b64)
            .is_err());
    }

    #[test]
    fn group_cipher_export_and_reimport_preserves_key() {
        let salt = GroupCipher::generate_kdf_salt();
        let original = GroupCipher::derive_key("chiave-persistita", &salt).unwrap();
        let key_b64 = original.export_key_b64();
        assert_eq!(key_b64.len(), 44);
        assert!(utf16le_byte_len(&key_b64) <= CRED_MAX_UTF16_BYTES);

        let restored = GroupCipher::from_key_b64(&key_b64).unwrap();
        let gid = Uuid::new_v4();
        let canary = original.create_canary(gid).unwrap();
        assert!(restored
            .verify_canary(gid, &canary.ciphertext_b64, &canary.nonce_b64)
            .is_ok());
    }

    #[test]
    fn compact_session_stays_well_under_windows_credwrite_limit_and_reads_legacy_json() {
        let compact = SavedSessionCompact {
            refresh_token: "abc123def456_refresh_token".to_string(),
            user_id: Uuid::new_v4(),
            email: "utente.esempio@gmail.com".to_string(),
        };
        let compact_json = serde_json::to_string(&compact).unwrap();
        assert!(utf16le_byte_len(&compact_json) < 400);

        let legacy_json = serde_json::json!({
            "access_token": "x".repeat(1200),
            "refresh_token": "abc123def456_refresh_token",
            "expires_at": "2027-01-02T12:00:00Z",
            "user_id": compact.user_id,
            "email": compact.email
        })
        .to_string();
        let parsed_from_legacy: SavedSessionCompact = serde_json::from_str(&legacy_json).unwrap();
        assert_eq!(parsed_from_legacy, compact);
    }

    #[test]
    fn compact_anycubic_secret_deduplicates_identical_xx_token() {
        let s = AnycubicTokenSecret {
            raw_input_token: "eyJ_huge_token_payload".to_string(),
            xx_token: Some("eyJ_huge_token_payload".to_string()),
            updated_by: "Marco".to_string(),
        };
        let c = compact_anycubic_secret(&s);
        assert!(c.xx_token.is_none());
    }

    #[test]
    fn tampered_ciphertext_and_aad_fail_authentication() {
        let salt = GroupCipher::generate_kdf_salt();
        let cipher = GroupCipher::derive_key("chiave-sicura", &salt).unwrap();
        let payload = SamplePayload {
            filename: "part.gcode".to_string(),
            grams: 42.0,
            stopped_layer: Some(12),
        };

        let mut blob = cipher.encrypt_json(&payload, b"group-a").unwrap();

        // Wrong AAD must fail
        let wrong_aad: Result<SamplePayload> = cipher.decrypt_json(&blob, b"group-b");
        assert!(wrong_aad.is_err());

        // Flip one byte in ciphertext
        let mut raw = B64.decode(&blob.ciphertext_b64).unwrap();
        raw[0] ^= 0xFF;
        blob.ciphertext_b64 = B64.encode(raw);
        let tampered: Result<SamplePayload> = cipher.decrypt_json(&blob, b"group-a");
        assert!(tampered.is_err());
    }

    #[test]
    fn anycubic_token_roundtrip_and_wrong_passphrase_fails() {
        let salt = GroupCipher::generate_kdf_salt();
        let group_id = "4198ca66-7b18-4f4e-909f-d7e49aa30759";
        let aad = format!("{group_id}:anycubic_token");
        let cipher_owner = GroupCipher::derive_key("passphrase-amici", &salt).unwrap();
        let cipher_friend = GroupCipher::derive_key("passphrase-amici", &salt).unwrap();
        let cipher_wrong = GroupCipher::derive_key("sbagliata", &salt).unwrap();

        let secret = AnycubicTokenSecret {
            raw_input_token: "sample-synthetic-token-value".to_string(),
            xx_token: Some("sample-xx-token".to_string()),
            updated_by: "Marco".to_string(),
        };

        let blob = cipher_owner.encrypt_json(&secret, aad.as_bytes()).unwrap();
        let decrypted: AnycubicTokenSecret = cipher_friend
            .decrypt_json(&blob, aad.as_bytes())
            .unwrap();
        assert_eq!(decrypted, secret);

        let fail: Result<AnycubicTokenSecret> =
            cipher_wrong.decrypt_json(&blob, aad.as_bytes());
        assert!(fail.is_err());
    }

    #[test]
    fn rust_web_cross_compat_vector() {
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        struct CrossCompatPayload {
            filename: String,
            total_layers: u32,
            stopped_at_layer: Option<u32>,
            expected_grams: f64,
            actual_grams: f64,
            saved_grams: f64,
            assignment: String,
            stop_reason: String,
            notes: String,
        }

        let salt_b64 = "c3Bvb2xzcGxpdHNhbHQxNg==";
        let cipher = GroupCipher::derive_key("SpoolSplit-CrossCompat-2026!", salt_b64).unwrap();
        let aad = b"4198ca66-7b18-4f4e-909f-d7e49aa30759:77777777-7777-4777-8777-777777777777";
        let nonce: [u8; 12] = [0x10, 0x21, 0x32, 0x43, 0x54, 0x65, 0x76, 0x87, 0x98, 0xa9, 0xba, 0xcb];

        let payload = CrossCompatPayload {
            filename: "kobra3_staffa.gcode".to_string(),
            total_layers: 120,
            stopped_at_layer: Some(48),
            expected_grams: 54.5,
            actual_grams: 21.25,
            saved_grams: 33.25,
            assignment: "self_user".to_string(),
            stop_reason: "Annullata al layer 48".to_string(),
            notes: "CrossCompat".to_string(),
        };

        let blob = cipher.encrypt_json_with_nonce(&payload, aad, &nonce).unwrap();
        assert_eq!(blob.nonce_b64, "ECEyQ1RldoeYqbrL");
        assert_eq!(
            blob.ciphertext_b64,
            "xNcKRNTYUI3aRM01T6TCJphZAlhsGYPML36J95NYsChUYgfYEAqwVgc/+hpwQQ3ZRgmpRKUPzoRSl5FnG0nC7ILEvnpJAObjidyZ6ohcuqMVE74RAs9Irs676wVWKWBEurRdPnEoMmlpKp4eTLvOGrmyaxkBBELeyy4yFL7H0WyWedYAXnSDVIyqDVhaN711lnFsaSGWwGRuKOoBrWakHsrWBbhqp/OI7hJXkbBlUqRNQ9bj5095dAkWq5HJAimESOz3/Bb4unepwpBcBcp3A0tqlqvQXLtbOfBIX66mrhYbfNUNGNpftiGuc1v+b0A="
        );

        let roundtrip: CrossCompatPayload = cipher.decrypt_json(&blob, aad).unwrap();
        assert_eq!(roundtrip, payload);
    }
}
