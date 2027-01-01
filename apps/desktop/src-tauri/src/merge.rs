//! The only place where two versions of a row are merged. Phones send what they changed and what it
//! was before; the result goes back to every device. The rules are in docs/sync-contract.md.
use crate::crypto::sha256_hex;
use rusqlite::{params_from_iter, types::Value as Sql, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{collections::HashMap, sync::OnceLock};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub name: String,
    readers: Access,
    writers: Access,
    append_only: bool,
    pub columns: Vec<String>,
    clinical: Vec<String>,
    keep_both: Vec<String>,
    #[cfg(test)]
    local: Vec<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Access {
    All,
    Clinical,
    Admin,
}

impl Table {
    /// The columns someone of this role may see, or none if the table is closed to them.
    pub fn readable(&self, role: &str) -> Option<Vec<&str>> {
        self.readers.allows(role).then(|| {
            let hidden = |c: &str| !is_clinical(role) && self.clinical.iter().any(|x| x == c);
            ["id", "hlc", "updated_by"].into_iter().chain(self.columns.iter().map(String::as_str).filter(|c| !hidden(c))).collect()
        })
    }
}

impl Access {
    fn allows(self, role: &str) -> bool {
        match self {
            Access::All => true,
            Access::Clinical => is_clinical(role),
            Access::Admin => role == "admin_doctor",
        }
    }
}

pub fn is_clinical(role: &str) -> bool {
    matches!(role, "admin_doctor" | "doctor")
}

fn rank(role: &str) -> u8 {
    match role {
        "admin_doctor" => 2,
        "doctor" => 1,
        _ => 0,
    }
}

/// Whether an admin doctor can sign in on this computer. Without one, nobody could manage it.
pub fn has_admin(db: &Connection) -> rusqlite::Result<bool> {
    db.prepare_cached("SELECT 1 FROM staff_members WHERE role = 'admin_doctor' AND active = 1 AND deleted_at IS NULL AND pin_hash <> ''")?.exists([])
}

/// Parents before children: the order both sides apply rows in.
pub fn tables() -> &'static [Table] {
    static TABLES: OnceLock<Vec<Table>> = OnceLock::new();
    TABLES.get_or_init(|| {
        serde_json::from_str(include_str!("../../../../packages/core/src/synced-tables.json"))
            .expect("synced-tables.json is checked by the tests")
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct PushRow {
    pub id: String,
    pub hlc: String,
    pub updated_by: String,
    pub set: Map<String, Value>,
    /// The values `set` replaced, or none if the hub has not seen the row before.
    pub was: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Rejected {
    pub table: String,
    pub id: String,
    pub reason: &'static str,
    pub detail: String,
}

type Refusal = (&'static str, String);
pub type Rows = HashMap<String, Vec<Value>>;

fn invalid(detail: impl ToString) -> Refusal {
    ("invalid", detail.to_string())
}

fn blank(v: &Value) -> bool {
    v.is_null() || v.as_str() == Some("")
}

/// A missing column, an empty text and a null all mean "nothing written".
fn same(a: &Value, b: &Value) -> bool {
    a == b || (blank(a) && blank(b))
}

fn to_sql(v: &Value) -> Result<Sql, Refusal> {
    match v {
        Value::Null => Ok(Sql::Null),
        Value::String(s) => Ok(Sql::Text(s.clone())),
        Value::Number(n) if n.is_i64() => Ok(Sql::Integer(n.as_i64().unwrap_or_default())),
        _ => Err(invalid("only text, whole numbers and null are synced")),
    }
}

fn valid_hlc(hlc: &str) -> bool {
    let p: Vec<&str> = hlc.split(':').collect();
    p.len() == 3
        && p[0].len() == 13
        && p[0].bytes().all(|b| b.is_ascii_digit())
        && p[1].len() == 4
        && p[1].bytes().all(|b| b.is_ascii_hexdigit())
        && p[2].len() == 8
}

pub fn hub_hlc(now_ms: u64) -> String {
    format!("{now_ms:013}:0000:hub00001")
}

fn read_row(db: &Connection, t: &Table, id: &str) -> rusqlite::Result<Option<Map<String, Value>>> {
    let sql = format!("SELECT hlc, updated_by, {} FROM {} WHERE id = ?1", t.columns.join(", "), t.name);
    db.query_row(&sql, [id], |r| row_to_json(r)).optional()
}

pub fn row_to_json(r: &rusqlite::Row) -> rusqlite::Result<Map<String, Value>> {
    let names: Vec<String> = r.as_ref().column_names().iter().map(|s| s.to_string()).collect();
    names
        .into_iter()
        .enumerate()
        .map(|(i, name)| {
            // Not r.get::<Value>: rusqlite would parse the text as JSON.
            let value = match r.get::<_, Sql>(i)? {
                Sql::Text(s) => s.into(),
                Sql::Integer(n) => n.into(),
                Sql::Null => Value::Null,
                Sql::Real(_) | Sql::Blob(_) => return Err(rusqlite::Error::InvalidColumnType(i, name, rusqlite::types::Type::Blob)),
            };
            Ok((name, value))
        })
        .collect()
}

/// Applies a phone's changes. A row that cannot be stored is reported and the rest still land.
/// Call it inside a transaction.
pub fn apply_push(
    db: &Connection,
    changes: &HashMap<String, Vec<PushRow>>,
    role: &str,
    now_ms: u64,
) -> Vec<Rejected> {
    let mut rejected = Vec::new();
    for (name, rows) in changes {
        if !tables().iter().any(|t| t.name == *name) {
            rejected.extend(rows.iter().map(|r| Rejected {
                table: name.clone(),
                id: r.id.clone(),
                reason: "invalid",
                detail: "unknown table".into(),
            }));
        }
    }
    for t in tables() {
        let mut waiting: Vec<&PushRow> = changes.get(&t.name).into_iter().flatten().collect();
        // A row may point at a later one of its own table, so try again while that helps.
        loop {
            let before = waiting.len();
            let mut refused = Vec::new();
            for row in waiting {
                if let Err(why) = apply_row(db, t, row, role, now_ms) {
                    refused.push((row, why));
                }
            }
            if refused.is_empty() || refused.len() == before {
                rejected.extend(refused.into_iter().map(|(row, (reason, detail))| Rejected {
                    table: t.name.clone(),
                    id: row.id.clone(),
                    reason,
                    detail,
                }));
                break;
            }
            waiting = refused.into_iter().map(|(row, _)| row).collect();
        }
    }
    rejected
}

fn apply_row(db: &Connection, t: &Table, row: &PushRow, role: &str, now_ms: u64) -> Result<(), Refusal> {
    if row.id.is_empty() || !valid_hlc(&row.hlc) {
        return Err(invalid("bad id or clock value"));
    }
    if let Some(c) = row.set.keys().find(|c| !t.columns.contains(c)) {
        return Err(invalid(format!("unknown column {c}")));
    }
    // A clock that runs ahead must not win every later tie.
    let hlc = row.hlc.clone().min(format!("{now_ms:013}:ffff:zzzzzzzz"));
    let mut set = row.set.clone();
    let may_write = t.writers.allows(role) && (role == "admin_doctor" || set.get("entry_type") != Some(&"waiver".into()));
    if !is_clinical(role) {
        // This device never had these columns, so an empty one says nothing about the patient.
        set.retain(|c, v| !(t.clinical.contains(c) && blank(v)));
        let allowed = set.len();
        set.retain(|c, _| !t.clinical.contains(c));
        if set.len() < allowed {
            // The rest of the row still lands.
            merge_row(db, t, row, set, &hlc, may_write, now_ms)?;
            return Err(("forbidden", "clinical column from a front-desk device".into()));
        }
    }
    merge_row(db, t, row, set, &hlc, may_write, now_ms)
}

fn merge_row(db: &Connection, t: &Table, row: &PushRow, mut set: Map<String, Value>, hlc: &str, may_write: bool, now_ms: u64) -> Result<(), Refusal> {
    if t.name == "patients" {
        if let Some(uid) = set.get("clinic_uid").and_then(Value::as_str) {
            let free = free_number(db, uid, &row.id).map_err(invalid)?;
            set.insert("clinic_uid".into(), free.into());
        }
    }

    let Some(current) = read_row(db, t, &row.id).map_err(invalid)? else {
        if !may_write {
            return Err(("forbidden", format!("this device may not add to {}", t.name)));
        }
        if row.was.is_some() {
            return Err(("send_whole_row", "the computer does not have this row".into()));
        }
        if t.name == "clinic_config" && clinic_id(db).is_some_and(|id| id != row.id) {
            return Err(invalid("a second clinic"));
        }
        return write(db, t, &row.id, &set, hlc, &row.updated_by, true);
    };

    // Append-only rows never change. A repeated offer (after a restore, say) of a row this device may
    // not change is answered with the hub's version. Touching the row sends it back.
    if t.append_only || !may_write {
        write(db, t, &row.id, &Map::new(), current["hlc"].as_str().unwrap_or(""), current["updated_by"].as_str().unwrap_or(""), false)?;
        if may_write || row.was.is_none() {
            return Ok(());
        }
        return Err(("forbidden", format!("this device may not change {}", t.name)));
    }

    let current_hlc = current["hlc"].as_str().unwrap_or("").to_string();
    let newer = hlc > current_hlc.as_str();
    let purged = t.name == "voice_recordings" && current["status"] == "purged";
    let mut take = Map::new();
    for (col, theirs) in &set {
        let ours = &current[col];
        // An empty PIN only means that device was never given it.
        if same(theirs, ours) || (col == "pin_hash" && blank(theirs)) {
            continue;
        }
        // Withdrawn consent and deleted audio never come back.
        if (col == "revoked_at" && !blank(ours))
            || (purged && matches!(col.as_str(), "status" | "audio_sha256" | "audio_size_bytes" | "encryption_nonce"))
        {
            continue;
        }
        let only_they_changed = row.was.as_ref().is_some_and(|was| same(was.get(col).unwrap_or(&Value::Null), ours));
        let purges = col == "revoked_at" || (col == "status" && theirs == "purged");
        if only_they_changed || purges {
            take.insert(col.clone(), theirs.clone());
            continue;
        }
        // Two edits of the same field. The later one shows, the other is kept.
        let (loser, loser_hlc, loser_by) = if newer {
            take.insert(col.clone(), theirs.clone());
            (ours, current_hlc.as_str(), current["updated_by"].as_str().unwrap_or(""))
        } else {
            (theirs, hlc, row.updated_by.as_str())
        };
        if t.keep_both.contains(col) && !blank(loser) {
            keep_loser(db, &t.name, &row.id, col, loser, loser_hlc, loser_by, now_ms).map_err(invalid)?;
        }
    }
    if t.name == "staff_members" && has_admin(db).map_err(invalid)? {
        let after = |col: &str| take.get(col).unwrap_or(&current[col]);
        let stays = after("role") == "admin_doctor" && *after("active") == 1 && blank(after("deleted_at"));
        let other = db
            .prepare_cached("SELECT 1 FROM staff_members WHERE role = 'admin_doctor' AND active = 1 AND deleted_at IS NULL AND pin_hash <> '' AND id <> ?1")
            .and_then(|mut s| s.exists([&row.id]))
            .map_err(invalid)?;
        if !stays && !other {
            // Touched, so the device gets the real row back.
            write(db, t, &row.id, &Map::new(), &current_hlc, current["updated_by"].as_str().unwrap_or(""), false)?;
            return Err(("forbidden", "the last admin who can sign in".into()));
        }
    }
    let (hlc, by) = if newer { (hlc, row.updated_by.as_str()) } else { (current_hlc.as_str(), current["updated_by"].as_str().unwrap_or("")) };
    write(db, t, &row.id, &take, hlc, by, false)
}

/// `uid`, or `uid-2`, `uid-3` and so on if another patient has it. Happens after a restore from an older backup.
fn free_number(db: &Connection, uid: &str, id: &str) -> rusqlite::Result<String> {
    let mut candidate = uid.to_string();
    let mut n = 1;
    while db.prepare_cached("SELECT 1 FROM patients WHERE clinic_uid = ?1 AND id <> ?2")?.exists([candidate.as_str(), id])? {
        n += 1;
        candidate = format!("{uid}-{n}");
    }
    Ok(candidate)
}

/// Every write bumps the row's receive number (a trigger), so the result reaches every device,
/// the sender included.
fn write(db: &Connection, t: &Table, id: &str, set: &Map<String, Value>, hlc: &str, by: &str, new: bool) -> Result<(), Refusal> {
    let mut cols = vec!["id", "hlc", "updated_by"];
    let mut values = vec![Sql::Text(id.into()), Sql::Text(hlc.into()), Sql::Text(by.into())];
    for (c, v) in set {
        cols.push(c);
        values.push(to_sql(v)?);
    }
    let sql = if new {
        let marks: Vec<String> = (1..=cols.len()).map(|i| format!("?{i}")).collect();
        format!("INSERT INTO {} ({}) VALUES ({})", t.name, cols.join(", "), marks.join(", "))
    } else {
        let sets: Vec<String> = cols.iter().enumerate().skip(1).map(|(i, c)| format!("{c} = ?{}", i + 1)).collect();
        format!("UPDATE {} SET {} WHERE id = ?1", t.name, sets.join(", "))
    };
    db.execute(&sql, params_from_iter(values)).map(|_| ()).map_err(invalid)
}

#[allow(clippy::too_many_arguments)]
fn keep_loser(db: &Connection, table: &str, id: &str, col: &str, value: &Value, hlc: &str, by: &str, now_ms: u64) -> rusqlite::Result<()> {
    let value = value.as_str().map_or_else(|| value.to_string(), str::to_string);
    // Made from the edit itself, so sending the same edit twice keeps it once.
    let conflict_id = &sha256_hex(format!("{table}\n{id}\n{col}\n{hlc}\n{value}").as_bytes())[..32];
    db.execute(
        "INSERT INTO edit_conflicts (id, table_name, row_id, field_name, losing_value, losing_hlc, losing_staff_id, hlc, updated_by)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'hub') ON CONFLICT (id) DO NOTHING",
        rusqlite::params![conflict_id, table, id, col, value, hlc, by, hub_hlc(now_ms)],
    )?;
    Ok(())
}

/// Every row that changed after `cursor`, without what a device of this role may not see.
pub fn rows_since(db: &Connection, cursor: i64, role: &str) -> rusqlite::Result<(Rows, i64)> {
    let mut out = HashMap::new();
    for t in tables() {
        let Some(cols) = t.readable(role) else { continue };
        let cols: Vec<String> = cols.into_iter().map(|c| format!("t.{c}")).collect();
        let mut stmt = db.prepare(&format!(
            "SELECT {} FROM sync_rows s JOIN {} t ON t.id = s.row_id WHERE s.table_name = ?1 AND s.seq > ?2 ORDER BY s.seq",
            cols.join(", "),
            t.name
        ))?;
        let mut rows = stmt
            .query_map(rusqlite::params![t.name, cursor], row_to_json)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if t.name == "staff_members" {
            // A short PIN can be guessed from its hash, so a device only gets those of people it is for.
            for r in rows.iter_mut().filter(|r| rank(r["role"].as_str().unwrap_or("")) > rank(role)) {
                r.insert("pin_hash".into(), "".into());
            }
        }
        if !rows.is_empty() {
            out.insert(t.name.clone(), rows.into_iter().map(Value::Object).collect());
        }
    }
    let last = db.query_row("SELECT COALESCE(MAX(seq), 0) FROM sync_rows", [], |r| r.get(0))?;
    Ok((out, last))
}

/// The clinic this computer belongs to: its own, or the one it is about to receive from a phone.
pub fn clinic_id(db: &Connection) -> Option<String> {
    db.query_row("SELECT id FROM clinic_config WHERE deleted_at IS NULL LIMIT 1", [], |r| r.get(0))
        .ok()
        .or_else(|| crate::db::meta(db, "clinic_id"))
}
