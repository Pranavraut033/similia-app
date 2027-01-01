//! Putting a backup in place of this computer's records. The backup is opened, checked and re-encrypted
//! with this computer's own key in a folder beside the live one. Only then are they swapped, so a
//! crash at any point leaves either the old records or the new ones, and the keychain never changes.
use crate::{
    backup::read_backup,
    crypto::decrypt_simb_backup,
    db::{open_sqlcipher_db, set_meta},
    merge::clinic_id,
};
use rusqlite::Connection;
use std::path::{Path, PathBuf};

const WORK: &str = "restore-work";
const READY: &str = "restore-ready";

pub struct Staged {
    dir: PathBuf,
    pub clinic_id: String,
}

fn is_key(s: &str) -> bool {
    s.len() == 64 && hex::decode(s).is_ok()
}

fn say(e: impl ToString) -> String {
    e.to_string()
}

/// Unpacks and checks a backup from either app. Nothing live is touched.
pub fn stage(source: &Path, passphrase: &str, data_dir: &Path, db_key: &str) -> Result<Staged, String> {
    let dir = data_dir.join(WORK);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(say)?;
    }
    let run = || -> Result<String, String> {
        let mut head = [0u8; 5];
        let first = std::fs::File::open(source).and_then(|mut f| std::io::Read::read_exact(&mut f, &mut head));
        // The database's own key as SQLCipher wants it: a passphrase in quotes, or a raw key as x'..'.
        let (unlock, audio_key) = if first.is_ok() && &head == b"SIMB\x01" {
            // The first desktop builds: a bare database, with the passphrase as its key and no audio.
            let (_, db) = decrypt_simb_backup(&std::fs::read(source).map_err(say)?, passphrase)?;
            std::fs::create_dir_all(dir.join("audio")).map_err(say)?;
            std::fs::write(dir.join("similia.db"), db).map_err(say)?;
            (format!("'{}'", passphrase.replace('\'', "''")), None)
        } else {
            read_backup(source, passphrase, &dir)?;
            let keys: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("keys.json")).map_err(say)?).map_err(|_| "The backup is damaged")?;
            std::fs::remove_file(dir.join("keys.json")).map_err(say)?;
            let db = keys["dbKey"].as_str().filter(|k| is_key(k)).ok_or("The backup is damaged")?;
            (format!("\"x'{db}'\""), keys["audioKey"].as_str().filter(|k| is_key(k)).map(str::to_string))
        };
        let path = dir.join("similia.db");
        let db = Connection::open(&path).map_err(say)?;
        db.execute_batch(&format!("PRAGMA key = {unlock}; SELECT COUNT(*) FROM sqlite_master; PRAGMA rekey = \"x'{db_key}'\";"))
            .map_err(|e| format!("The records in the backup cannot be opened: {e}"))?;
        drop(db);

        let db = open_sqlcipher_db(&path, db_key)?;
        if let Some(key) = audio_key {
            set_meta(&db, "audio_key", &key)?;
        }
        // A new epoch, and no paired devices: every phone pairs again and offers what it holds.
        // epoch and cursor are a phone's own place in its sync.
        db.execute_batch("DELETE FROM schema_meta WHERE key IN ('hub_epoch', 'epoch', 'cursor'); DELETE FROM sync_peers; DELETE FROM login_attempts;").map_err(say)?;
        clinic_id(&db).ok_or_else(|| "This backup holds no clinic".to_string())
    };
    match run() {
        Ok(clinic_id) => Ok(Staged { dir, clinic_id }),
        Err(e) => {
            let _ = std::fs::remove_dir_all(&dir);
            Err(e)
        }
    }
}

impl Staged {
    pub fn open(&self, db_key: &str) -> Result<Connection, String> {
        open_sqlcipher_db(&self.dir.join("similia.db"), db_key)
    }

    pub fn discard(self) {
        let _ = std::fs::remove_dir_all(self.dir);
    }

    /// From here on the restore is finished by `finish`, now or at the next start.
    pub fn commit(self, data_dir: &Path) -> Result<(), String> {
        std::fs::rename(&self.dir, data_dir.join(READY)).map_err(say)
    }
}

/// Moves a committed restore into place, if there is one. Close the live database first.
/// The records it replaces are kept under replaced/, still encrypted with this computer's key.
pub fn finish(data_dir: &Path) -> Result<(), String> {
    let ready = data_dir.join(READY);
    if !ready.exists() {
        return Ok(());
    }
    // shortcut: old copies are never cleaned up; add that when restoring becomes a habit.
    let kept = data_dir.join("replaced").join(chrono::Local::now().format("%Y-%m-%d %H-%M-%S").to_string());
    // A journal belongs to its database, so it leaves with it.
    for (name, comes) in [("similia.db-journal", false), ("audio", true), ("similia.db", true)] {
        let (new, live) = (ready.join(name), data_dir.join(name));
        if comes && !new.exists() {
            continue; // Moved before a crash.
        }
        if live.exists() && ready.join("similia.db").exists() {
            std::fs::create_dir_all(&kept).map_err(say)?;
            std::fs::rename(&live, kept.join(name)).map_err(say)?;
        }
        if comes {
            std::fs::rename(&new, &live).map_err(say)?;
        }
    }
    std::fs::remove_dir_all(&ready).map_err(say)
}
