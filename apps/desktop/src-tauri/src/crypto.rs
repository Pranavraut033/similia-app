use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordVerifier},
    Argon2, Params,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const SIMA_MAGIC: &[u8; 4] = b"SIMA";
pub const SIMB_MAGIC: &[u8; 4] = b"SIMB";
pub const ENVELOPE_VERSION: u8 = 0x01;
pub const GCM_NONCE_BYTES: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFileEntry {
    pub name: String,
    pub sha256: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupHeader {
    pub kdf: String,
    pub salt_hex: String,
    pub m_cost_ki_b: u32,
    pub t_cost: u32,
    pub p_cost: u32,
    pub nonce_hex: String,
    pub schema_version: u32,
    pub includes_audio: bool,
    pub created_at: String,
    pub clinic_name: String,
    pub file_manifest: Vec<BackupFileEntry>,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    OsRng.fill_bytes(&mut buf);
    hex::encode(buf)
}

const PIN_ITERATIONS: u32 = 200_000;

pub fn valid_pin(pin: &str) -> bool {
    (4..=8).contains(&pin.len()) && pin.bytes().all(|b| b.is_ascii_digit())
}

/// True for a hash in an old format: store a new one after the next correct PIN.
pub fn pin_needs_rehash(stored: &str) -> bool {
    !stored.starts_with(&format!("pbkdf2-sha256${PIN_ITERATIONS}$"))
}

/// Seconds to wait after this many wrong PINs in a row. The same as pinDelaySeconds in packages/core.
pub fn pin_delay_seconds(failed: i64) -> i64 {
    if failed < 5 { 0 } else { (30 << (failed - 5).min(5)).min(900) }
}

fn pin_digest(pin: &str, salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut out = [0u8; 32];
    let rounds = std::num::NonZeroU32::new(iterations).unwrap_or(std::num::NonZeroU32::MIN);
    ring::pbkdf2::derive(ring::pbkdf2::PBKDF2_HMAC_SHA256, rounds, salt, pin.as_bytes(), &mut out);
    out
}

/// The format both apps use, defined in packages/core/src/pin.ts.
pub fn hash_pin(pin: &str) -> String {
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    format!("pbkdf2-sha256${PIN_ITERATIONS}${}${}", hex::encode(salt), hex::encode(pin_digest(pin, &salt, PIN_ITERATIONS)))
}

/// Also reads the first builds' formats: Argon2 here, salted SHA-256 on the phone.
pub fn verify_pin(pin: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    match parts[..] {
        ["pbkdf2-sha256", iterations, salt, hash] => {
            let (Ok(iterations), Ok(salt)) = (iterations.parse::<u32>(), hex::decode(salt)) else { return false };
            // The hash can come from another device, so a huge count must not hang the login.
            (100_000..=2_000_000).contains(&iterations) && salt.len() >= 16 && hex::encode(pin_digest(pin, &salt, iterations)) == hash
        }
        ["sha256", salt, hash] => sha256_hex(format!("{salt}:{pin}").as_bytes()) == hash,
        _ => PasswordHash::new(stored).is_ok_and(|h| Argon2::default().verify_password(pin.as_bytes(), &h).is_ok()),
    }
}

/// Version 1 recordings, sealed in one piece. New ones are version 2 (backup.rs); this writer is for tests.
#[cfg(test)]
pub fn encrypt_sima(plaintext: &[u8], key: &[u8; 32]) -> Result<(Vec<u8>, String, String), String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    let mut nonce_bytes = [0u8; GCM_NONCE_BYTES];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ct = cipher
        .encrypt(nonce, plaintext)
        .map_err(|e| format!("AES-GCM encrypt failed: {e}"))?;

    let mut out = Vec::with_capacity(4 + 1 + GCM_NONCE_BYTES + ct.len());
    out.extend_from_slice(SIMA_MAGIC);
    out.push(ENVELOPE_VERSION);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ct);

    let sha = sha256_hex(&out);
    Ok((out, sha, hex::encode(nonce_bytes)))
}

pub fn decrypt_sima(blob: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, String> {
    if blob.len() < 4 + 1 + GCM_NONCE_BYTES + 16 {
        return Err("SIMA blob is truncated".into());
    }
    if &blob[0..4] != SIMA_MAGIC || blob[4] != ENVELOPE_VERSION {
        return Err("Invalid SIMA header".into());
    }
    let nonce = Nonce::from_slice(&blob[5..5 + GCM_NONCE_BYTES]);
    let ct = &blob[5 + GCM_NONCE_BYTES..];
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    cipher
        .decrypt(nonce, ct)
        .map_err(|_| "Audio decryption failed (wrong key or tampered data)".into())
}

fn derive_backup_key(
    passphrase: &str,
    salt: &[u8],
    m_cost_kib: u32,
    t_cost: u32,
    p_cost: u32,
) -> Result<[u8; 32], String> {
    let params = Params::new(m_cost_kib, t_cost, p_cost, Some(32))
        .map_err(|e| format!("Invalid Argon2 params: {e}"))?;
    let argon2 = Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut out = [0u8; 32];
    argon2
        .hash_password_into(passphrase.as_bytes(), salt, &mut out)
        .map_err(|e| format!("Backup KDF failed: {e}"))?;
    Ok(out)
}

/// Version 1 backups, which only the first desktop builds wrote. Version 2 is in backup.rs; this writer is for tests.
#[cfg(test)]
pub fn encrypt_simb_backup(
    payload: &[u8],
    passphrase: &str,
    clinic_name: &str,
    includes_audio: bool,
    manifest: Vec<BackupFileEntry>,
) -> Result<Vec<u8>, String> {
    if passphrase.len() < 8 {
        return Err("Recovery passphrase must be at least 8 characters".into());
    }
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; GCM_NONCE_BYTES];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce_bytes);

    let (m_cost, t_cost, p_cost) = (65536u32, 3u32, 1u32);
    let key = derive_backup_key(passphrase, &salt, m_cost, t_cost, p_cost)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), payload)
        .map_err(|e| format!("Backup encrypt failed: {e}"))?;

    let header = BackupHeader {
        kdf: "argon2id".into(),
        salt_hex: hex::encode(salt),
        m_cost_ki_b: m_cost,
        t_cost,
        p_cost,
        nonce_hex: hex::encode(nonce_bytes),
        schema_version: 1,
        includes_audio,
        created_at: chrono::Utc::now().to_rfc3339(),
        clinic_name: clinic_name.into(),
        file_manifest: manifest,
    };
    let header_json = serde_json::to_vec(&header).map_err(|e| e.to_string())?;
    let header_len = (header_json.len() as u32).to_be_bytes();

    let mut out = Vec::with_capacity(9 + header_json.len() + ct.len());
    out.extend_from_slice(SIMB_MAGIC);
    out.push(ENVELOPE_VERSION);
    out.extend_from_slice(&header_len);
    out.extend_from_slice(&header_json);
    out.extend_from_slice(&ct);
    Ok(out)
}

/// The payload is a database whose key is the passphrase itself.
pub fn decrypt_simb_backup(archive: &[u8], passphrase: &str) -> Result<(BackupHeader, Vec<u8>), String> {
    if archive.len() < 9 || &archive[0..4] != SIMB_MAGIC || archive[4] != ENVELOPE_VERSION {
        return Err("Not a valid Similia backup archive (.similia-bak)".into());
    }
    let header_len = u32::from_be_bytes([archive[5], archive[6], archive[7], archive[8]]) as usize;
    let payload_offset = 9 + header_len;
    if header_len == 0 || payload_offset > archive.len() {
        return Err("Backup header is truncated or corrupt".into());
    }
    let header: BackupHeader =
        serde_json::from_slice(&archive[9..payload_offset]).map_err(|e| format!("Invalid backup header: {e}"))?;
    let salt = hex::decode(&header.salt_hex).map_err(|e| format!("Invalid salt: {e}"))?;
    let nonce = hex::decode(&header.nonce_hex).map_err(|e| format!("Invalid nonce: {e}"))?;
    let key = derive_backup_key(passphrase, &salt, header.m_cost_ki_b, header.t_cost, header.p_cost)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce), &archive[payload_offset..])
        .map_err(|_| "Wrong passphrase or tampered backup archive".to_string())?;
    Ok((header, plaintext))
}

/// `may_create` must be false once data exists: a fresh key could never open it.
pub fn get_or_create_keychain_secret(
    service: &str,
    account: &str,
    byte_len: usize,
    may_create: bool,
) -> Result<String, String> {
    let entry = keyring::Entry::new(service, account).map_err(|e| format!("Keyring error: {e}"))?;
    match entry.get_password() {
        Ok(existing) if existing.len() == byte_len * 2 => return Ok(existing),
        Ok(_) if !may_create => return Err("The database key in the OS keychain is damaged".into()),
        Ok(_) => {}
        Err(keyring::Error::NoEntry) if may_create => {}
        Err(keyring::Error::NoEntry) => {
            return Err("The database exists but its key is not in the OS keychain".into())
        }
        // Locked or denied keychain: never overwrite a key we could not read.
        Err(e) => return Err(format!("Could not read the OS keychain: {e}")),
    }
    let secret = random_hex(byte_len);
    entry
        .set_password(&secret)
        .map_err(|e| format!("Failed saving secret to OS keychain: {e}"))?;
    Ok(secret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sima_round_trip_and_tamper_rejection() {
        let key = [0x42u8; 32];
        let plain = b"RIFF0000WAVEfmt test-audio-bytes";
        let (enc, _sha, _nonce) = encrypt_sima(plain, &key).unwrap();
        assert_eq!(&enc[0..4], b"SIMA");
        assert_eq!(enc[4], 1);
        assert_eq!(decrypt_sima(&enc, &key).unwrap(), plain);

        let mut tampered = enc.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xff;
        assert!(decrypt_sima(&tampered, &key).is_err());
    }

    #[test]
    fn simb_round_trip_and_wrong_passphrase() {
        let payload = b"similia-db-snapshot-bytes";
        let archive = encrypt_simb_backup(payload, "correct-horse-99", "Seva Clinic", false, vec![]).unwrap();
        assert_eq!(&archive[0..4], b"SIMB");
        let (hdr, out) = decrypt_simb_backup(&archive, "correct-horse-99").unwrap();
        assert_eq!(hdr.clinic_name, "Seva Clinic");
        assert_eq!(out, payload);
        assert!(decrypt_simb_backup(&archive, "wrong-passphrase").is_err());
    }

    #[test]
    fn pins_match_the_shared_fixture() {
        #[derive(Deserialize)]
        struct Case {
            pin: String,
            stored: String,
            ok: bool,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../../../packages/core/fixtures/pins.json")).unwrap();
        assert!(cases.len() > 3);
        for c in cases {
            assert_eq!(verify_pin(&c.pin, &c.stored), c.ok, "{}", c.stored);
        }
        let fresh = hash_pin("2580");
        assert!(verify_pin("2580", &fresh) && !verify_pin("0000", &fresh));
        let argon = "$argon2id$v=19$m=19456,t=2,p=1$MDEyMzQ1Njc4OWFiY2RlZg$";
        assert!(!verify_pin("2580", argon));
    }
}
