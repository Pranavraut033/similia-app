//! Devices, conflicts, backup and restore: what the window asks about the sync hub.
use crate::{
    app::{arg, audit, change, cmd, fail, now_iso, rows, stage, text, Actor, Answer, App, Command, Stage, Who},
    backup::write_backup,
    db::{meta, meta_secret, set_meta},
    merge::{clinic_id, tables},
    restore,
    sync_server::{generate_pairing_qr, DEFAULT_SYNC_PORT, forget_clinic, no_staff},
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

pub const COMMANDS: &[Command] = &[
    // Before there is anyone to sign in.
    cmd("setup_code", Who::Anyone, setup_code),
    cmd("setup_cancel", Who::Anyone, setup_cancel),
    cmd("hub_seen", Who::Anyone, hub_seen),
    cmd("restore", Who::Anyone, restore_backup),
    cmd("pairing_code", Who::Admin, pairing_code),
    cmd("devices", Who::Admin, devices),
    cmd("device_remove", Who::Admin, device_remove),
    cmd("network", Who::Admin, network),
    cmd("backup_make", Who::Admin, backup_make),
    cmd("conflicts", Who::Doctors, conflicts),
    cmd("conflict_resolve", Who::Doctors, conflict_resolve),
];

// ---- pairing ----

/// A new computer takes over the admin phone's clinic. It needs no login, so never once there are records.
fn setup_code(app: &App, _: &Actor, _: &Value) -> Answer {
    if !no_staff(&*app.db()?)? {
        return Err(fail("forbidden", "sign in first"));
    }
    Ok(json!(generate_pairing_qr(&app.sync, DEFAULT_SYNC_PORT, "admin_doctor")?))
}

/// The phone paired but never synced: forget it and start over. Only while there is nothing to lose.
fn setup_cancel(app: &App, _: &Actor, _: &Value) -> Answer {
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let rows: i64 = tx.query_row("SELECT COUNT(*) FROM sync_rows", [], |r| r.get(0))?;
    if stage(&tx)? != Stage::Waiting || rows > 0 {
        return Err(fail("invalid", "this computer already holds records"));
    }
    forget_clinic(&tx)?;
    tx.commit()?;
    Ok(Value::Null)
}

/// Times only, so it needs no login: has anything reached this computer, and how did the last pairing end.
fn hub_seen(app: &App, _: &Actor, _: &Value) -> Answer {
    let seen = app.sync.seen.lock().map_err(|_| "Similia has to be restarted")?.clone();
    let error = app.hub_error.lock().map_err(|_| "Similia has to be restarted")?.clone();
    Ok(json!({ "seen": seen, "error": error, "addresses": addresses(), "port": DEFAULT_SYNC_PORT }))
}

fn pairing_code(app: &App, _: &Actor, args: &Value) -> Answer {
    let role: String = arg(args, "role")?;
    Ok(json!(generate_pairing_qr(&app.sync, DEFAULT_SYNC_PORT, &role)?))
}

fn devices(app: &App, _: &Actor, _: &Value) -> Answer {
    let list = rows(&*app.db()?, "SELECT device_id, device_name, role, last_seen_at, revoked_at FROM sync_peers ORDER BY revoked_at IS NOT NULL, last_seen_at DESC", [])?;
    Ok(json!(list))
}

fn device_remove(app: &App, actor: &Actor, args: &Value) -> Answer {
    let id: String = arg(args, "id")?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    tx.execute("UPDATE sync_peers SET revoked_at = ?1 WHERE device_id = ?2 AND revoked_at IS NULL", [&now_iso(), &id])?;
    audit(&tx, actor, "device_removed", "sync_peers", &id)?;
    tx.commit()?;
    Ok(Value::Null)
}

/// Every address a phone could use, for typing one in by hand.
fn addresses() -> Vec<String> {
    let mut all: Vec<String> = local_ip_address::list_afinet_netifas()
        .unwrap_or_default()
        .into_iter()
        .filter(|(_, ip)| ip.is_ipv4() && !ip.is_loopback() && !ip.to_string().starts_with("169.254."))
        .map(|(_, ip)| ip.to_string())
        .collect();
    // The one in the QR code first.
    if let Ok(main) = local_ip_address::local_ip() {
        all.retain(|a| *a != main.to_string());
        all.insert(0, main.to_string());
    }
    all
}

/// What Windows says about the network and its firewall. Empty elsewhere, and when it cannot be asked.
/// The help on screen does not depend on it.
fn network(_: &App, _: &Actor, _: &Value) -> Answer {
    Ok(json!(windows_network()))
}

#[cfg_attr(not(windows), allow(dead_code))]
const ASK_WINDOWS: &str = "$ErrorActionPreference='SilentlyContinue';\
    foreach($p in Get-NetConnectionProfile){\"network=$($p.NetworkCategory)\"};\
    $exe=$env:SIMILIA_EXE;\
    foreach($f in Get-NetFirewallApplicationFilter -Program $exe){$r=$f|Get-NetFirewallRule;if($r.Direction -eq 'Inbound' -and $r.Enabled -eq 'True'){\"rule=$($r.Action)/$($r.Profile)\"}}";

/// Turns the answer above into "public", "blocked" and "no_rule". Their sentences are in strings.ts.
#[cfg_attr(not(windows), allow(dead_code))]
fn read_network(answer: &str) -> Vec<&'static str> {
    let lines: Vec<&str> = answer.lines().map(str::trim).collect();
    let mut out = Vec::new();
    if !lines.iter().any(|l| l.starts_with("network=")) {
        return out; // Not answered: say nothing rather than guess.
    }
    if lines.contains(&"network=Public") {
        out.push("public");
    }
    if lines.iter().any(|l| l.starts_with("rule=Block")) {
        out.push("blocked");
    } else if !lines.iter().any(|l| l.starts_with("rule=Allow")) {
        out.push("no_rule");
    }
    out
}

#[cfg(windows)]
fn windows_network() -> Vec<&'static str> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Ok(exe) = std::env::current_exe() else { return Vec::new() };
    std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", ASK_WINDOWS])
        .env("SIMILIA_EXE", exe)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| read_network(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_default()
}

#[cfg(not(windows))]
fn windows_network() -> Vec<&'static str> {
    Vec::new()
}

// ---- conflicts ----

fn current_value(db: &Connection, table: &str, row_id: &str, column: &str) -> Answer<Option<Value>> {
    // Both names come from a synced row, so they are checked before they reach the SQL.
    if !tables().iter().any(|t| t.name == table && t.columns.iter().any(|c| c == column)) {
        return Ok(None);
    }
    Ok(rows(db, &format!("SELECT {column} FROM {table} WHERE id = ?1"), [row_id])?.into_iter().next().map(|mut r| r.remove(column).unwrap_or_default()))
}

fn conflicts(app: &App, _: &Actor, _: &Value) -> Answer {
    let db = app.db()?;
    let list = rows(
        &db,
        "SELECT c.id, c.table_name, c.row_id, c.field_name, c.losing_value, c.losing_hlc, s.name AS losing_name
         FROM edit_conflicts c LEFT JOIN staff_members s ON s.id = c.losing_staff_id
         WHERE c.resolved_at IS NULL AND c.deleted_at IS NULL ORDER BY c.hlc DESC LIMIT 200",
        [],
    )?;
    let mut out = Vec::new();
    for mut c in list {
        let (table, row_id, column) = (text(&json!(c), "table_name")?, text(&json!(c), "row_id")?, text(&json!(c), "field_name")?);
        let Some(current) = current_value(&db, &table, &row_id, &column)? else { continue };
        c.insert("current_value".into(), current);
        let by = rows(&db, &format!("SELECT t.hlc AS current_hlc, s.name AS current_name FROM {table} t LEFT JOIN staff_members s ON s.id = t.updated_by WHERE t.id = ?1"), [&row_id])?;
        c.extend(by.into_iter().next().unwrap_or_default());
        // Which patient it is about.
        let link = match table.as_str() {
            "patients" => Some("id"),
            "clinic_config" | "staff_members" => None,
            _ => Some("patient_id"),
        };
        if let Some(link) = link {
            let sql = format!("SELECT p.id AS patient_id, p.full_name AS patient_name FROM patients p JOIN {table} t ON t.{link} = p.id WHERE t.id = ?1");
            c.extend(rows(&db, &sql, [&row_id])?.into_iter().next().unwrap_or_default());
        }
        if table == "visits" {
            c.extend(rows(&db, "SELECT visit_date FROM visits WHERE id = ?1", [&row_id])?.into_iter().next().unwrap_or_default());
        }
        out.push(c);
    }
    Ok(json!(out))
}

/// Shows the chosen text and closes the conflict. Both are ordinary edits, so every device gets them.
fn conflict_resolve(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (id, value): (String, String) = (arg(args, "id")?, arg(args, "value")?);
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let (table, row_id, column): (String, String, String) = tx
        .query_row("SELECT table_name, row_id, field_name FROM edit_conflicts WHERE id = ?1 AND resolved_at IS NULL", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?
        .ok_or_else(|| fail("gone", "already sorted out"))?;
    let current = current_value(&tx, &table, &row_id, &column)?.ok_or_else(|| fail("gone", "that record is not here"))?;
    if current.as_str().unwrap_or("") != value {
        change(&tx, actor, &table, &row_id, json!({ column: value }))?;
    }
    change(&tx, actor, "edit_conflicts", &id, json!({ "resolved_at": now_iso() }))?;
    tx.commit()?;
    Ok(Value::Null)
}

// ---- backup and restore ----

fn backup_make(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (path, passphrase): (String, String) = (arg(args, "path")?, arg(args, "passphrase")?);
    // Nothing else can write while the lock is held, so the file on disk is whole.
    let db = app.db()?;
    let keys = json!({ "dbKey": app.db_key, "audioKey": meta_secret(&db, "audio_key", 32)? }).to_string();
    let bytes = write_backup(Path::new(&path), &passphrase, &keys, &app.data_dir.join("similia.db"), &app.sync.audio_dir)?;
    set_meta(&db, "last_backup_at", &now_iso())?;
    audit(&db, actor, "backup_made", "backup", "")?;
    Ok(json!({ "bytes": bytes }))
}

/// Allowed on a new computer, to a signed-in admin, and from the lock screen: that is the way back in
/// after a forgotten admin PIN. From the lock screen only this clinic's own backup is taken.
fn restore_backup(app: &App, _: &Actor, args: &Value) -> Answer {
    let (path, passphrase): (String, String) = (arg(args, "path")?, arg(args, "passphrase")?);
    let actor = app.actor().ok();
    if actor.as_ref().is_some_and(|a| !a.is_admin()) {
        return Err(fail("forbidden", "only the admin doctor restores"));
    }
    let (locked, ours) = {
        let db = app.db()?;
        (actor.is_none() && !no_staff(&db)?, clinic_id(&db))
    };
    let staged = restore::stage(Path::new(&path), &passphrase, &app.data_dir, &app.db_key)?;
    if locked && ours.as_ref() != Some(&staged.clinic_id) {
        staged.discard();
        return Err(fail("different_clinic", "the backup is of another clinic"));
    }
    let reset = {
        let db = staged.open(&app.db_key)?;
        // A backup from a doctor's phone has no admin PIN in it.
        let reset = locked || stage(&db)? != Stage::Ready;
        if reset {
            set_meta(&db, "reset_admin_pin", "1")?;
        }
        set_meta(&db, "restored_at", &now_iso())?;
        reset
    };
    app.sign_out();
    let mut db = app.db()?;
    // Windows cannot move an open file, so the live database is closed first.
    *db = Connection::open_in_memory()?;
    let moved = staged.commit(&app.data_dir).and_then(|_| restore::finish(&app.data_dir));
    // Whichever records are in place now are the ones to go on with.
    *db = crate::db::open_sqlcipher_db(&app.data_dir.join("similia.db"), &app.db_key)?;
    moved?;
    app.empty_trash(&db);
    let last: Option<String> = meta(&db, "last_backup_at");
    Ok(json!({ "resetAdminPin": reset, "lastBackupAt": last }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_windows_answers() {
        assert_eq!(read_network(""), Vec::<&str>::new());
        assert_eq!(read_network("network=Private\r\nrule=Allow/Private\r\n"), Vec::<&str>::new());
        assert_eq!(read_network("network=Public\r\nrule=Allow/Private"), ["public"]);
        assert_eq!(read_network("network=Private\r\nrule=Allow/Private\r\nrule=Block/Public"), ["blocked"]);
        assert_eq!(read_network("network=Private"), ["no_rule"]);
    }
}
