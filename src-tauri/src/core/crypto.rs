use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, Context, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use zeroize::Zeroizing;

const KEYRING_SERVICE: &str = "SpoolSplit";
const KEYRING_SESSION_USER: &str = "supabase_session_v1";
const KEYRING_ANYCUBIC_TOKEN_USER: &str = "anycubic_token_v1";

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

/// Safe storage of Supabase session JSON inside Windows Credential Manager.
pub struct CredentialStore;

impl CredentialStore {
    pub fn save_session_json(json: &str) -> Result<()> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_SESSION_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        entry
            .set_password(json)
            .context("Salvataggio sessione nel Credential Manager fallito")?;
        Ok(())
    }

    pub fn load_session_json() -> Result<Option<String>> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_SESSION_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(anyhow!("Errore lettura Credential Manager: {err}")),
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

    pub fn save_anycubic_token_json(json: &str) -> Result<()> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_TOKEN_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        entry
            .set_password(json)
            .context("Salvataggio token Anycubic nel Credential Manager fallito")?;
        Ok(())
    }

    pub fn load_anycubic_token_json() -> Result<Option<String>> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_TOKEN_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(anyhow!("Errore lettura token Anycubic Credential Manager: {err}")),
        }
    }

    pub fn clear_anycubic_token() -> Result<()> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ANYCUBIC_TOKEN_USER)
            .context("Impossibile accedere a Windows Credential Manager")?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(anyhow!("Errore rimozione token Anycubic Credential Manager: {err}")),
        }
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
