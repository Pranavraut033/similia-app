//! Everything the window can ask for, without Tauri. Each command is one line in COMMANDS with who may
//! call it, so a test can try every one of them as every role.
use crate::{
    backup::Wav,
    crypto::{hash_pin, pin_delay_seconds, pin_needs_rehash, valid_pin, verify_pin},
    db::{meta, meta_secret, open_sqlcipher_db},
    merge::{apply_push, has_admin, hub_hlc, is_clinical, row_to_json, tables, PushRow},
    sync_server::{clinic_identity, empty_audio_trash, is_sha, now_ms, SyncState},
};
use rusqlite::{Connection, OptionalExtension, Params};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

/// `code` is what the window acts on; `message` is shown when it has no sentence of its own for the code.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Fail {
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seconds: Option<i64>,
}

pub fn fail(code: &'static str, message: impl ToString) -> Fail {
    Fail { code, message: message.to_string(), seconds: None }
}

impl From<String> for Fail {
    fn from(message: String) -> Self {
        fail("failed", message)
    }
}

impl From<&str> for Fail {
    fn from(message: &str) -> Self {
        fail("failed", message)
    }
}

impl From<rusqlite::Error> for Fail {
    fn from(e: rusqlite::Error) -> Self {
        fail("failed", e)
    }
}

pub type Answer<T = Value> = Result<T, Fail>;

/// The person signed in, read again from the database on every command: a sync can change their role.
#[derive(Debug, Clone)]
pub struct Actor {
    pub id: String,
    pub name: String,
    pub role: String,
}

impl Actor {
    pub fn is_admin(&self) -> bool {
        self.role == "admin_doctor"
    }
}

struct Session {
    staff_id: String,
    /// Wall clock, so time spent asleep counts.
    seen: u64,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Who {
    /// Before anyone has signed in. Each of these checks for itself what it may do.
    Anyone,
    Staff,
    Doctors,
    Admin,
}

pub struct Command {
    pub name: &'static str,
    pub who: Who,
    pub run: fn(&App, &Actor, &Value) -> Answer,
}

pub struct App {
    pub db: Arc<Mutex<Connection>>,
    pub books: Option<Mutex<Connection>>,
    pub sync: SyncState,
    pub data_dir: PathBuf,
    pub db_key: String,
    /// Why the phones cannot connect, if they cannot.
    pub hub_error: Arc<Mutex<Option<String>>>,
    session: Mutex<Option<Session>>,
}

pub fn commands() -> impl Iterator<Item = &'static Command> {
    COMMANDS.iter().chain(crate::clinic::COMMANDS).chain(crate::hub::COMMANDS)
}

pub const fn cmd(name: &'static str, who: Who, run: fn(&App, &Actor, &Value) -> Answer) -> Command {
    Command { name, who, run }
}

const COMMANDS: &[Command] = &[
    cmd("status", Who::Anyone, status),
    cmd("login", Who::Anyone, login),
    cmd("lock", Who::Anyone, lock),
    cmd("setup_new", Who::Anyone, setup_new),
    cmd("new_admin_pin", Who::Anyone, new_admin_pin),
    cmd("touch", Who::Staff, touch),
    cmd("pulse", Who::Staff, pulse),
    cmd("draft_get", Who::Staff, draft_get),
    cmd("draft_save", Who::Staff, draft_save),
    cmd("clinic", Who::Staff, clinic),
    cmd("clinic_save", Who::Admin, clinic_save),
    cmd("staff_save", Who::Admin, staff_save),
    cmd("activity", Who::Admin, activity),
];

impl App {
    pub fn open(data_dir: &Path, db_key: String, books: Option<Connection>, cert_sha256: String) -> Result<Self, String> {
        crate::restore::finish(data_dir)?;
        let conn = open_sqlcipher_db(&data_dir.join("similia.db"), &db_key)?;
        let db = Arc::new(Mutex::new(conn));
        let sync = SyncState {
            db: Arc::clone(&db),
            audio_dir: data_dir.join("audio"),
            cert_sha256,
            pair_tokens: Default::default(),
            seen: Default::default(),
        };
        let app = Self {
            db,
            books: books.map(Mutex::new),
            sync,
            data_dir: data_dir.into(),
            db_key,
            hub_error: Default::default(),
            session: Mutex::new(None),
        };
        app.empty_trash(&*app.db()?);
        Ok(app)
    }

    pub fn db(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.db.lock().map_err(|_| "Similia has to be restarted".to_string())
    }

    /// The only way in for the window.
    pub fn call(&self, name: &str, args: &Value) -> Answer {
        let command = commands().find(|c| c.name == name).ok_or_else(|| fail("failed", format!("no command {name}")))?;
        let nobody = Actor { id: String::new(), name: String::new(), role: String::new() };
        if command.who == Who::Anyone {
            return (command.run)(self, &nobody, args);
        }
        let actor = self.actor()?;
        let allowed = match command.who {
            Who::Admin => actor.is_admin(),
            Who::Doctors => is_clinical(&actor.role),
            Who::Staff | Who::Anyone => true,
        };
        if !allowed {
            return Err(fail("forbidden", format!("{} may not use {name}", actor.role)));
        }
        (command.run)(self, &actor, args)
    }

    /// Who is signed in. Signs them out if they were idle too long or may no longer sign in.
    pub fn actor(&self) -> Answer<Actor> {
        let mut session = self.session.lock().map_err(|_| fail("locked", "nobody is signed in"))?;
        let Some(s) = session.as_ref() else { return Err(fail("locked", "nobody is signed in")) };
        let db = self.db()?;
        let idle = now_ms().saturating_sub(s.seen);
        let actor = (idle < lock_minutes(&db) * 60_000).then(|| find_staff(&db, &s.staff_id)).transpose()?.flatten();
        match actor {
            Some((actor, _)) => Ok(actor),
            None => {
                *session = None;
                Err(fail("locked", "signed out"))
            }
        }
    }

    fn sign_in(&self, staff_id: &str) -> Answer<()> {
        *self.session.lock().map_err(|_| "Similia has to be restarted")? = Some(Session { staff_id: staff_id.into(), seen: now_ms() });
        Ok(())
    }

    pub fn sign_out(&self) {
        if let Ok(mut s) = self.session.lock() {
            *s = None;
        }
    }

    /// Signed in without the slow PIN check, for tests that switch people often.
    #[cfg(test)]
    pub fn be(&self, staff_id: &str) {
        self.sign_in(staff_id).unwrap();
    }

    #[cfg(test)]
    pub fn be_idle_for(&self, ms: u64) {
        if let Some(s) = self.session.lock().unwrap().as_mut() {
            s.seen -= ms;
        }
    }

    pub fn empty_trash(&self, db: &Connection) {
        if let Err(e) = empty_audio_trash(db, &self.sync.audio_dir) {
            eprintln!("[similia] a deleted recording is still on disk, will try again: {e}");
        }
    }

    /// A piece of a recording as WAV: the bytes, where they start, and the full length.
    pub fn audio(&self, recording_id: &str, start: u64, max: u64) -> Answer<(Vec<u8>, u64)> {
        if !is_clinical(&self.actor()?.role) {
            return Err(fail("forbidden", "recordings are for doctors"));
        }
        let (sha, key) = {
            let db = self.db()?;
            let sha: Option<String> = db
                .query_row("SELECT audio_sha256 FROM voice_recordings WHERE id = ?1 AND status <> 'purged' AND deleted_at IS NULL", [recording_id], |r| r.get(0))
                .optional()?;
            (sha.filter(|s| is_sha(s)).ok_or_else(|| fail("no_audio", "no such recording"))?, meta_secret(&db, "audio_key", 32)?)
        };
        let path = self.sync.audio_dir.join(format!("{sha}.sima"));
        if !path.exists() {
            return Err(fail("no_audio", "the audio is on another device"));
        }
        let key: [u8; 32] = hex::decode(key).ok().and_then(|k| k.try_into().ok()).ok_or("The audio key is damaged")?;
        let mut wav = Wav::open(&path, &key)?;
        Ok((wav.read(start, max)?, wav.len()))
    }
}

// ---- helpers for commands ----

pub fn arg<T: DeserializeOwned>(args: &Value, key: &str) -> Answer<T> {
    serde_json::from_value(args.get(key).cloned().unwrap_or(Value::Null)).map_err(|e| fail("invalid", format!("{key}: {e}")))
}

pub fn text(args: &Value, key: &str) -> Answer<String> {
    Ok(arg::<Option<String>>(args, key)?.unwrap_or_default().trim().to_string())
}

/// For the times stored in rows: the same form as JavaScript's toISOString.
pub fn now_iso() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

pub fn rows(db: &Connection, sql: &str, params: impl Params) -> Answer<Vec<Map<String, Value>>> {
    let mut stmt = db.prepare(sql)?;
    let out = stmt.query_map(params, |r| row_to_json(r))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(out)
}

/// Rows of a synced table as `t`, holding only the columns this role may see. PIN hashes never leave.
pub fn select(db: &Connection, actor: &Actor, table: &str, extra: &str, tail: &str, params: impl Params) -> Answer<Vec<Map<String, Value>>> {
    let t = tables().iter().find(|t| t.name == table).ok_or("unknown table")?;
    let cols = t.readable(&actor.role).ok_or_else(|| fail("forbidden", format!("{} is not for {}", table, actor.role)))?;
    let cols: Vec<String> = cols.into_iter().filter(|c| *c != "pin_hash").map(|c| format!("t.{c}")).collect();
    rows(db, &format!("SELECT {}{extra} FROM {table} t {tail}", cols.join(", ")), params)
}

/// Stores one row through the same merge the phones use, so an edit made on a phone while this page was
/// open is kept as a conflict instead of being lost. `was` is what the page showed; none for a new row.
/// Call it inside a transaction.
pub fn save(db: &Connection, actor: &Actor, table: &str, id: &str, set: Map<String, Value>, was: Option<Map<String, Value>>) -> Answer<()> {
    let now = now_ms();
    let row = PushRow { id: id.into(), hlc: hub_hlc(now), updated_by: actor.id.clone(), set, was };
    match apply_push(db, &HashMap::from([(table.to_string(), vec![row])]), &actor.role, now).into_iter().next() {
        None => Ok(()),
        Some(r) => Err(fail(if r.reason == "forbidden" { "forbidden" } else { "invalid" }, r.detail)),
    }
}

/// Like `save` for a change made here and now, not from a page someone was reading.
pub fn change(db: &Connection, actor: &Actor, table: &str, id: &str, set: Value) -> Answer<()> {
    let set = set.as_object().cloned().ok_or("not a row")?;
    let cols: Vec<&str> = set.keys().map(String::as_str).collect();
    let was = rows(db, &format!("SELECT {} FROM {table} WHERE id = ?1", cols.join(", ")), [id])?;
    let was = was.into_iter().next().ok_or_else(|| fail("gone", "that no longer exists"))?;
    save(db, actor, table, id, set, Some(was))
}

pub fn add(db: &Connection, actor: &Actor, table: &str, set: Value) -> Answer<String> {
    let id = uuid::Uuid::new_v4().to_string();
    save(db, actor, table, &id, set.as_object().cloned().ok_or("not a row")?, None)?;
    Ok(id)
}

/// The `set` and `was` of an edit, holding only columns this command may write.
pub fn edit(args: &Value, allowed: &[&str]) -> Answer<(Map<String, Value>, Option<Map<String, Value>>)> {
    let mut set: Map<String, Value> = arg(args, "set")?;
    let was: Option<Map<String, Value>> = arg(args, "was")?;
    if let Some(c) = set.keys().chain(was.iter().flat_map(|w| w.keys())).find(|c| !allowed.contains(&c.as_str())) {
        return Err(fail("invalid", format!("{c} cannot be changed here")));
    }
    for v in set.values_mut() {
        if let Some(s) = v.as_str() {
            *v = s.trim().into();
        }
    }
    Ok((set, was))
}

pub fn audit(db: &Connection, actor: &Actor, action: &str, entity_type: &str, entity_id: &str) -> Answer<()> {
    let entry = json!({ "staff_id": actor.id, "device_id": "computer", "action": action, "entity_type": entity_type, "entity_id": entity_id, "at": now_iso(), "meta_json": "{}" });
    add(db, actor, "audit_log", entry).map(|_| ())
}

pub fn blank(set: &Map<String, Value>, key: &str) -> bool {
    set.get(key).and_then(Value::as_str).is_none_or(str::is_empty)
}

// ---- signing in ----

fn lock_minutes(db: &Connection) -> u64 {
    db.query_row("SELECT auto_lock_minutes FROM clinic_config WHERE deleted_at IS NULL LIMIT 1", [], |r| r.get::<_, i64>(0)).unwrap_or(5).clamp(1, 60) as u64
}

/// Someone who may sign in here, and their PIN hash.
fn find_staff(db: &Connection, id: &str) -> Answer<Option<(Actor, String)>> {
    Ok(db
        .query_row("SELECT id, name, role, pin_hash FROM staff_members WHERE id = ?1 AND active = 1 AND deleted_at IS NULL AND pin_hash <> ''", [id], |r| {
            Ok((Actor { id: r.get(0)?, name: r.get(1)?, role: r.get(2)? }, r.get(3)?))
        })
        .optional()?)
}

#[derive(PartialEq, Debug, Clone, Copy)]
pub enum Stage {
    /// No clinic yet.
    New,
    /// No admin doctor can sign in yet: a phone has promised its clinic but not sent it, or a restored
    /// backup still needs a new admin PIN.
    Waiting,
    Ready,
}

pub fn stage(db: &Connection) -> Answer<Stage> {
    if clinic_identity(db).is_none() {
        return Ok(Stage::New);
    }
    Ok(if has_admin(db)? { Stage::Ready } else { Stage::Waiting })
}

fn status(app: &App, _: &Actor, _: &Value) -> Answer {
    // First, since it may sign someone out.
    let me = app.actor().ok();
    let db = app.db()?;
    let clinic = rows(&db, "SELECT clinic_name, default_locale, auto_lock_minutes FROM clinic_config WHERE deleted_at IS NULL LIMIT 1", [])?.into_iter().next();
    let people = rows(&db, "SELECT id, name, role, pin_hash <> '' AS can_sign_in FROM staff_members WHERE active = 1 AND deleted_at IS NULL ORDER BY role = 'receptionist', name", [])?;
    Ok(json!({
        "stage": match stage(&db)? { Stage::New => "new", Stage::Waiting => "waiting", Stage::Ready => "ready" },
        "clinicName": clinic_identity(&db).map(|c| c.1).unwrap_or_default(),
        "locale": clinic.as_ref().map(|c| c["default_locale"].clone()),
        "lockMinutes": lock_minutes(&db),
        "people": people,
        "me": me.map(|a| json!({ "id": a.id, "name": a.name, "role": a.role })),
        "joinRefused": app.sync.seen.lock().is_ok_and(|s| s.pair_result == "no_admin_pin"),
        "resetAdminPin": meta(&db, "reset_admin_pin").is_some(),
        "books": app.books.is_some(),
    }))
}

fn login(app: &App, _: &Actor, args: &Value) -> Answer {
    let (id, pin): (String, String) = (arg(args, "staffId")?, arg(args, "pin")?);
    let db = app.db()?;
    let Some((actor, hash)) = find_staff(&db, &id)? else { return Err(fail("not_here", "this person cannot sign in here")) };
    let (failed, locked_until): (i64, i64) = db
        .query_row("SELECT failed, COALESCE(CAST(locked_until AS INTEGER), 0) FROM login_attempts WHERE staff_id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .unwrap_or_default();
    let now = now_ms() as i64;
    // A clock set back must not turn a short wait into days.
    let wait = (locked_until - now).min(pin_delay_seconds(failed) * 1000);
    if wait > 0 {
        return Err(Fail { seconds: Some((wait + 999) / 1000), ..fail("wait", "too many wrong PINs") });
    }
    if !verify_pin(&pin, &hash) {
        let delay = pin_delay_seconds(failed + 1);
        db.execute(
            "INSERT INTO login_attempts (staff_id, failed, locked_until) VALUES (?1, 1, ?2)
             ON CONFLICT (staff_id) DO UPDATE SET failed = failed + 1, locked_until = excluded.locked_until",
            rusqlite::params![id, (now + delay * 1000).to_string()],
        )?;
        return Err(Fail { seconds: (delay > 0).then_some(delay), ..fail(if delay > 0 { "wait" } else { "wrong_pin" }, "wrong PIN") });
    }
    db.execute("DELETE FROM login_attempts WHERE staff_id = ?1", [&id])?;
    if pin_needs_rehash(&hash) {
        // Not an edit by this person, who may not be allowed to change staff.
        let system = Actor { role: "admin_doctor".into(), ..actor.clone() };
        change(&db, &system, "staff_members", &id, json!({ "pin_hash": hash_pin(&pin) }))?;
    }
    drop(db);
    app.sign_in(&id)?;
    Ok(json!({ "id": actor.id, "name": actor.name, "role": actor.role }))
}

fn lock(app: &App, _: &Actor, _: &Value) -> Answer {
    app.sign_out();
    Ok(Value::Null)
}

/// Someone is really at the computer. Nothing else keeps the session open.
fn touch(app: &App, _: &Actor, _: &Value) -> Answer {
    if let Some(s) = app.session.lock().map_err(|_| "Similia has to be restarted")?.as_mut() {
        s.seen = now_ms();
    }
    Ok(Value::Null)
}

fn new_pin(args: &Value) -> Answer<String> {
    let pin: String = arg(args, "pin")?;
    if !valid_pin(&pin) {
        return Err(fail("bad_pin", "a PIN is 4 to 8 digits"));
    }
    Ok(hash_pin(&pin))
}

fn setup_new(app: &App, _: &Actor, args: &Value) -> Answer {
    let (clinic_name, name, reg_no) = (text(args, "clinicName")?, text(args, "name")?, text(args, "regNo")?);
    let pin_hash = new_pin(args)?;
    if clinic_name.is_empty() || name.is_empty() || reg_no.is_empty() {
        return Err(fail("invalid", "clinic name, name and registration number are needed"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let actor = Actor { id: id.clone(), name: name.clone(), role: "admin_doctor".into() };
    let mut db = app.db()?;
    let tx = db.transaction()?;
    if stage(&tx)? != Stage::New {
        return Err(fail("invalid", "this computer already has a clinic"));
    }
    let locale = if text(args, "locale")? == "hi" { "hi" } else { "en" };
    add(&tx, &actor, "clinic_config", json!({ "clinic_name": clinic_name, "address": text(args, "address")?, "phone": text(args, "phone")?, "doctor_reg_no": reg_no, "default_locale": locale }))?;
    let staff = json!({ "name": name, "role": "admin_doctor", "reg_no": reg_no, "pin_hash": pin_hash, "active": 1 });
    save(&tx, &actor, "staff_members", &id, staff.as_object().cloned().unwrap_or_default(), None)?;
    meta_secret(&tx, "audio_key", 32)?;
    audit(&tx, &actor, "clinic_set_up", "clinic_config", "")?;
    tx.commit()?;
    drop(db);
    app.sign_in(&id)?;
    Ok(Value::Null)
}

/// After a restore from the lock screen: the backup's passphrase stands in for the forgotten PIN.
fn new_admin_pin(app: &App, _: &Actor, args: &Value) -> Answer {
    let id: String = arg(args, "staffId")?;
    let hash = new_pin(args)?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    if meta(&tx, "reset_admin_pin").is_none() {
        return Err(fail("forbidden", "only after a restore"));
    }
    let actor = tx
        .query_row("SELECT name FROM staff_members WHERE id = ?1 AND role = 'admin_doctor' AND deleted_at IS NULL", [&id], |r| r.get(0))
        .optional()?
        .map(|name| Actor { id: id.clone(), name, role: "admin_doctor".into() })
        .ok_or_else(|| fail("forbidden", "choose an admin doctor"))?;
    change(&tx, &actor, "staff_members", &id, json!({ "pin_hash": hash, "active": 1 }))?;
    tx.execute("DELETE FROM schema_meta WHERE key = 'reset_admin_pin'", [])?;
    tx.execute("DELETE FROM login_attempts", [])?;
    audit(&tx, &actor, "admin_pin_reset", "staff_members", &id)?;
    tx.commit()?;
    drop(db);
    app.sign_in(&id)?;
    Ok(Value::Null)
}

/// Asked every few seconds: has anything changed, and is the session still open? Does not keep it open.
fn pulse(app: &App, actor: &Actor, _: &Value) -> Answer {
    let db = app.db()?;
    let seq: i64 = db.query_row("SELECT COALESCE(MAX(seq), 0) FROM sync_rows", [], |r| r.get(0))?;
    let conflicts: i64 = if is_clinical(&actor.role) {
        db.query_row("SELECT COUNT(*) FROM edit_conflicts WHERE resolved_at IS NULL AND deleted_at IS NULL", [], |r| r.get(0))?
    } else {
        0
    };
    Ok(json!({ "seq": seq, "conflicts": conflicts, "lastBackupAt": meta(&db, "last_backup_at"), "hubError": app.hub_error.lock().ok().and_then(|e| e.clone()) }))
}

// ---- drafts: what is being typed, on this computer only ----

fn draft_get(app: &App, actor: &Actor, args: &Value) -> Answer {
    let key: String = arg(args, "key")?;
    let body: Option<String> = app.db()?.query_row("SELECT body_json FROM drafts WHERE staff_id = ?1 AND draft_key = ?2", [&actor.id, &key], |r| r.get(0)).optional()?;
    Ok(body.and_then(|b| serde_json::from_str(&b).ok()).unwrap_or(Value::Null))
}

fn draft_save(app: &App, actor: &Actor, args: &Value) -> Answer {
    let key: String = arg(args, "key")?;
    let body = args.get("body").filter(|b| !b.is_null());
    let db = app.db()?;
    match body {
        None => db.execute("DELETE FROM drafts WHERE staff_id = ?1 AND draft_key = ?2", [&actor.id, &key])?,
        Some(b) => db.execute(
            "INSERT INTO drafts (staff_id, draft_key, patient_id, body_json, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (staff_id, draft_key) DO UPDATE SET body_json = excluded.body_json, updated_at = excluded.updated_at",
            [&actor.id, &key, &text(args, "patientId")?, &b.to_string(), &now_iso()],
        )?,
    };
    Ok(Value::Null)
}

// ---- clinic and staff ----

fn clinic(app: &App, actor: &Actor, _: &Value) -> Answer {
    let db = app.db()?;
    let clinic = select(&db, actor, "clinic_config", "", "WHERE t.deleted_at IS NULL LIMIT 1", [])?.into_iter().next();
    let staff = select(&db, actor, "staff_members", ", t.pin_hash <> '' AS can_sign_in", "WHERE t.deleted_at IS NULL ORDER BY t.active DESC, t.name", [])?;
    Ok(json!({ "clinic": clinic, "staff": staff }))
}

fn clinic_save(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (set, was) = edit(args, &["clinic_name", "address", "phone", "doctor_reg_no", "default_locale", "auto_lock_minutes"])?;
    if set.contains_key("clinic_name") && blank(&set, "clinic_name") {
        return Err(fail("invalid", "Enter the clinic name."));
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let id: String = tx.query_row("SELECT id FROM clinic_config WHERE deleted_at IS NULL LIMIT 1", [], |r| r.get(0))?;
    save(&tx, actor, "clinic_config", &id, set, Some(was.unwrap_or_default()))?;
    audit(&tx, actor, "clinic_changed", "clinic_config", &id)?;
    tx.commit()?;
    Ok(Value::Null)
}

fn staff_save(app: &App, actor: &Actor, args: &Value) -> Answer {
    let id: Option<String> = arg(args, "id")?;
    let (mut set, was) = edit(args, &["name", "role", "reg_no", "active"])?;
    let pin = args.get("pin").is_some_and(|p| !p.is_null());
    if pin {
        set.insert("pin_hash".into(), new_pin(args)?.into());
    } else if id.is_none() {
        return Err(fail("bad_pin", "a new person needs a PIN"));
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let action = if id.is_some() { "staff_changed" } else { "staff_added" };
    let id = match id {
        Some(id) => {
            let mut was = was.unwrap_or_default();
            if pin {
                let old: String = tx.query_row("SELECT pin_hash FROM staff_members WHERE id = ?1", [&id], |r| r.get(0))?;
                was.insert("pin_hash".into(), old.into());
                tx.execute("DELETE FROM login_attempts WHERE staff_id = ?1", [&id])?;
            }
            // An admin may change everyone, so the only refusal is the rule for the last admin.
            save(&tx, actor, "staff_members", &id, set, Some(was)).map_err(|e| if e.code == "forbidden" { fail("last_admin", e.message) } else { e })?;
            id
        }
        None => add(&tx, actor, "staff_members", Value::Object(set))?,
    };
    let (name, role, reg_no): (String, String, String) = tx.query_row("SELECT name, role, reg_no FROM staff_members WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    if name.is_empty() || (role != "receptionist" && reg_no.is_empty()) {
        return Err(fail("invalid", "a name, and for doctors a registration number, are needed"));
    }
    audit(&tx, actor, action, "staff_members", &id)?;
    tx.commit()?;
    Ok(json!(id))
}

fn activity(app: &App, actor: &Actor, _: &Value) -> Answer {
    let db = app.db()?;
    Ok(json!(select(&db, actor, "audit_log", ", s.name AS staff_name", "LEFT JOIN staff_members s ON s.id = t.staff_id WHERE t.deleted_at IS NULL ORDER BY t.at DESC LIMIT 200", [])?))
}
