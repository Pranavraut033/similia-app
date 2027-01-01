//! Daily work: patients, appointments, cases, prescriptions, fees, follow-ups and the books.
use crate::{
    app::{add, arg, audit, blank, change, cmd, edit, fail, now_iso, rows, save, select, text, Actor, Answer, App, Command, Who},
    db::search_books_fts,
    merge::is_clinical,
    sync_server::is_sha,
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Map, Value};

pub const COMMANDS: &[Command] = &[
    cmd("patients", Who::Staff, patients),
    cmd("patient", Who::Staff, patient),
    cmd("patient_save", Who::Staff, patient_save),
    cmd("patient_archive", Who::Staff, patient_archive),
    cmd("appointments", Who::Staff, appointments),
    cmd("appointment_book", Who::Staff, appointment_book),
    cmd("appointment_move", Who::Staff, appointment_move),
    cmd("appointment_status", Who::Staff, appointment_status),
    cmd("followups", Who::Staff, followups),
    cmd("followup_status", Who::Staff, followup_status),
    cmd("fees", Who::Staff, fees),
    cmd("fees_pending", Who::Staff, fees_pending),
    cmd("fee_add", Who::Staff, fee_add),
    cmd("fee_reverse", Who::Staff, fee_reverse),
    cmd("chart", Who::Doctors, chart),
    cmd("visit_save", Who::Doctors, visit_save),
    cmd("rx_save", Who::Doctors, rx_save),
    cmd("transcript_save", Who::Doctors, transcript_save),
    cmd("consent_withdraw", Who::Doctors, consent_withdraw),
    cmd("book_search", Who::Doctors, book_search),
    cmd("book_remedy", Who::Doctors, book_remedy),
    cmd("book_organon", Who::Doctors, book_organon),
    cmd("remedy_suggest", Who::Doctors, remedy_suggest),
];

// ---- patients ----

fn patients(app: &App, actor: &Actor, args: &Value) -> Answer {
    let query = text(args, "query")?;
    let like = format!("%{}%", query.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    let archived = arg::<Option<bool>>(args, "archived")?.unwrap_or(false);
    let db = app.db()?;
    // When someone was seen is part of the case.
    let seen = if is_clinical(&actor.role) { ", (SELECT MAX(visit_date) FROM visits v WHERE v.patient_id = t.id AND v.deleted_at IS NULL) AS last_seen" } else { "" };
    let list = select(
        &db,
        actor,
        "patients",
        &format!("{seen}, COALESCE((SELECT pending_paise FROM fee_balances b WHERE b.patient_id = t.id), 0) AS pending_paise"),
        r"WHERE (t.deleted_at IS NOT NULL) = ?2 AND (t.full_name LIKE ?1 ESCAPE '\' OR t.phone LIKE ?1 ESCAPE '\' OR t.clinic_uid LIKE ?1 ESCAPE '\')
          ORDER BY t.full_name COLLATE NOCASE LIMIT 300",
        rusqlite::params![like, archived],
    )?;
    let count: i64 = db.query_row("SELECT COUNT(*) FROM patients WHERE deleted_at IS NULL", [], |r| r.get(0))?;
    Ok(json!({ "patients": list, "count": count }))
}

fn one_patient(db: &Connection, actor: &Actor, id: &str) -> Answer<Map<String, Value>> {
    let extra = ", s.name AS changed_by, COALESCE((SELECT pending_paise FROM fee_balances b WHERE b.patient_id = t.id), 0) AS pending_paise";
    select(db, actor, "patients", extra, "LEFT JOIN staff_members s ON s.id = t.updated_by WHERE t.id = ?1", [id])?
        .into_iter()
        .next()
        .ok_or_else(|| fail("gone", "that patient is not here"))
}

fn patient(app: &App, actor: &Actor, args: &Value) -> Answer {
    let id: String = arg(args, "id")?;
    let db = app.db()?;
    let appointments = select(
        &db,
        actor,
        "appointments",
        ", s.name AS staff_name, (SELECT from_at FROM appointment_changes c WHERE c.appointment_id = t.id ORDER BY c.hlc DESC LIMIT 1) AS moved_from",
        "LEFT JOIN staff_members s ON s.id = t.staff_id WHERE t.patient_id = ?1 AND t.deleted_at IS NULL ORDER BY t.scheduled_at DESC LIMIT 30",
        [&id],
    )?;
    Ok(json!({ "patient": one_patient(&db, actor, &id)?, "appointments": appointments }))
}

const PATIENT_COLUMNS: &[&str] = &[
    "full_name", "phone", "dob_or_age", "sex", "address", "blood_group", "allergies", "medical_history", "family_history", "area", "pincode",
    "occupation", "emergency_name", "emergency_phone", "emergency_relation", "past_treatment",
];

fn patient_save(app: &App, actor: &Actor, args: &Value) -> Answer {
    let id: Option<String> = arg(args, "id")?;
    let (mut set, was) = edit(args, PATIENT_COLUMNS)?;
    let needed = ["full_name", "dob_or_age", "sex"];
    if let Some(c) = needed.into_iter().find(|c| (id.is_none() || set.contains_key(*c)) && blank(&set, c)) {
        return Err(fail("invalid", format!("{c} is needed")));
    }
    if set.get("sex").and_then(Value::as_str).is_some_and(|s| !["female", "male", "other"].contains(&s)) {
        return Err(fail("invalid", "sex"));
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let id = match id {
        Some(id) => {
            save(&tx, actor, "patients", &id, set, Some(was.unwrap_or_default()))?;
            id
        }
        None => {
            // The computer issues SIM-PC- numbers; each phone uses its own prefix, so they never collide.
            let last: i64 = tx.query_row("SELECT COALESCE(MAX(CAST(substr(clinic_uid, 8) AS INTEGER)), 0) FROM patients WHERE clinic_uid LIKE 'SIM-PC-%'", [], |r| r.get(0))?;
            set.insert("clinic_uid".into(), format!("SIM-PC-{:04}", last + 1).into());
            add(&tx, actor, "patients", Value::Object(set))?
        }
    };
    let out = one_patient(&tx, actor, &id)?;
    tx.commit()?;
    Ok(Value::Object(out))
}

fn patient_archive(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (id, archived): (String, bool) = (arg(args, "id")?, arg(args, "archived")?);
    let mut db = app.db()?;
    let tx = db.transaction()?;
    change(&tx, actor, "patients", &id, json!({ "deleted_at": archived.then(now_iso) }))?;
    audit(&tx, actor, if archived { "patient_archived" } else { "patient_restored" }, "patients", &id)?;
    tx.commit()?;
    Ok(Value::Null)
}

// ---- appointments ----

fn appointments(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (from, to): (String, String) = (arg(args, "from")?, arg(args, "to")?);
    let list = select(
        &*app.db()?,
        actor,
        "appointments",
        ", p.full_name AS patient_name, p.clinic_uid, p.phone AS patient_phone, s.name AS staff_name,
          (SELECT from_at FROM appointment_changes c WHERE c.appointment_id = t.id ORDER BY c.hlc DESC LIMIT 1) AS moved_from",
        "JOIN patients p ON p.id = t.patient_id LEFT JOIN staff_members s ON s.id = t.staff_id
         WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL AND t.scheduled_at >= ?1 AND t.scheduled_at < ?2 ORDER BY t.scheduled_at",
        [from, to],
    )?;
    Ok(json!(list))
}

fn valid_time(iso: &str) -> Answer<()> {
    chrono::DateTime::parse_from_rfc3339(iso).map(|_| ()).map_err(|_| fail("invalid", "date and time"))
}

fn appointment_book(app: &App, actor: &Actor, args: &Value) -> Answer {
    let at: String = arg(args, "at")?;
    valid_time(&at)?;
    let row = json!({
        "patient_id": arg::<String>(args, "patientId")?, "staff_id": arg::<String>(args, "staffId")?, "scheduled_at": at,
        "duration_min": arg::<i64>(args, "minutes")?, "status": "scheduled", "reason": text(args, "reason")?, "notes": text(args, "notes")?,
    });
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let id = add(&tx, actor, "appointments", row)?;
    tx.commit()?;
    Ok(json!(id))
}

fn appointment_now(db: &Connection, id: &str) -> Answer<(String, String)> {
    db.query_row("SELECT status, scheduled_at FROM appointments WHERE id = ?1 AND deleted_at IS NULL", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| fail("gone", "that appointment no longer exists"))
}

/// Moves a booking and keeps the old time on record.
fn appointment_move(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (id, at): (String, String) = (arg(args, "id")?, arg(args, "at")?);
    valid_time(&at)?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let (status, from) = appointment_now(&tx, &id)?;
    if matches!(status.as_str(), "completed" | "in_consultation") {
        return Err(fail("started", "this visit has already started"));
    }
    if from != at {
        add(&tx, actor, "appointment_changes", json!({ "appointment_id": id, "from_at": from, "to_at": at }))?;
        change(&tx, actor, "appointments", &id, json!({ "scheduled_at": at, "status": "scheduled" }))?;
    }
    tx.commit()?;
    Ok(Value::Null)
}

/// The same moves as canMoveAppointment in packages/core.
fn may_move(from: &str, to: &str) -> bool {
    let next: &[&str] = match from {
        "scheduled" => &["checked_in", "cancelled", "no_show"],
        "checked_in" => &["in_consultation", "cancelled", "scheduled"],
        "in_consultation" => &["completed", "checked_in"],
        "completed" => &["in_consultation"],
        "cancelled" | "no_show" => &["scheduled", "checked_in"],
        _ => &[],
    };
    next.contains(&to)
}

fn appointment_status(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (id, to): (String, String) = (arg(args, "id")?, arg(args, "to")?);
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let (from, _) = appointment_now(&tx, &id)?;
    if from != to {
        if !may_move(&from, &to) {
            return Err(fail("moved", format!("an appointment cannot go from {from} to {to}")));
        }
        change(&tx, actor, "appointments", &id, json!({ "status": to }))?;
    }
    tx.commit()?;
    Ok(Value::Null)
}

// ---- follow-ups ----

fn followups(app: &App, actor: &Actor, args: &Value) -> Answer {
    let until: String = arg(args, "until")?;
    let list = select(
        &*app.db()?,
        actor,
        "reminders",
        ", p.full_name AS patient_name, p.phone AS patient_phone, p.clinic_uid",
        "JOIN patients p ON p.id = t.patient_id WHERE t.status IN ('pending', 'sent') AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND t.due_at < ?1 ORDER BY t.due_at",
        [until],
    )?;
    Ok(json!(list))
}

fn followup_status(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (id, to): (String, String) = (arg(args, "id")?, arg(args, "to")?);
    if !["pending", "done", "dismissed"].contains(&to.as_str()) {
        return Err(fail("invalid", "status"));
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    change(&tx, actor, "reminders", &id, json!({ "status": to }))?;
    tx.commit()?;
    Ok(Value::Null)
}

// ---- fees ----

fn fees(app: &App, actor: &Actor, args: &Value) -> Answer {
    let id: String = arg(args, "patientId")?;
    let db = app.db()?;
    let entries = select(
        &db,
        actor,
        "fee_ledger",
        ", s.name AS staff_name, EXISTS (SELECT 1 FROM fee_ledger r WHERE r.reverses_id = t.id AND r.deleted_at IS NULL) AS reversed",
        "LEFT JOIN staff_members s ON s.id = t.recorded_by WHERE t.patient_id = ?1 AND t.deleted_at IS NULL ORDER BY t.recorded_at DESC, t.hlc DESC",
        [&id],
    )?;
    let pending: i64 = db.query_row("SELECT pending_paise FROM fee_balances WHERE patient_id = ?1", [&id], |r| r.get(0)).optional()?.unwrap_or(0);
    Ok(json!({ "entries": entries, "pendingPaise": pending }))
}

fn fees_pending(app: &App, _: &Actor, _: &Value) -> Answer {
    let list = rows(
        &*app.db()?,
        "SELECT p.id AS patient_id, p.full_name AS patient_name, p.clinic_uid, p.phone, b.pending_paise,
           (SELECT MAX(recorded_at) FROM fee_ledger f WHERE f.patient_id = p.id AND f.entry_type = 'payment' AND f.deleted_at IS NULL) AS last_paid_at
         FROM fee_balances b JOIN patients p ON p.id = b.patient_id WHERE p.deleted_at IS NULL AND b.pending_paise > 0 ORDER BY b.pending_paise DESC",
        [],
    )?;
    Ok(json!(list))
}

fn fee_add(app: &App, actor: &Actor, args: &Value) -> Answer {
    let kind: String = arg(args, "type")?;
    let paise: i64 = arg(args, "amountPaise")?;
    let mode = text(args, "mode")?;
    if paise <= 0 || !["charge", "payment", "waiver", "refund"].contains(&kind.as_str()) {
        return Err(fail("invalid", "amount"));
    }
    let moves_money = matches!(kind.as_str(), "payment" | "refund");
    if moves_money != ["cash", "upi", "card", "other"].contains(&mode.as_str()) {
        return Err(fail("invalid", if moves_money { "how was it paid" } else { "a charge or waiver has no payment mode" }));
    }
    let row = json!({
        "patient_id": arg::<String>(args, "patientId")?, "visit_id": arg::<Option<String>>(args, "visitId")?, "entry_type": kind, "amount_paise": paise,
        "payment_mode": if moves_money { &mode } else { "none" }, "reference_note": text(args, "note")?, "recorded_by": actor.id, "recorded_at": now_iso(),
    });
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let id = add(&tx, actor, "fee_ledger", row)?;
    if kind == "waiver" {
        audit(&tx, actor, "fee_waived", "fee_ledger", &id)?;
    }
    tx.commit()?;
    Ok(json!(id))
}

/// The ledger is never edited: a wrong entry is cancelled by a second one that points at it.
fn fee_reverse(app: &App, actor: &Actor, args: &Value) -> Answer {
    let id: String = arg(args, "id")?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let old = rows(&tx, "SELECT patient_id, visit_id, entry_type, amount_paise, payment_mode, reverses_id FROM fee_ledger WHERE id = ?1 AND deleted_at IS NULL", [&id])?;
    let mut row = old.into_iter().next().ok_or_else(|| fail("gone", "that entry is not here"))?;
    let done = tx.prepare("SELECT 1 FROM fee_ledger WHERE reverses_id = ?1 AND deleted_at IS NULL")?.exists([&id])?;
    if done || !row["reverses_id"].is_null() {
        return Err(fail("invalid", "already reversed"));
    }
    if !is_clinical(&actor.role) {
        row.remove("visit_id");
    }
    row.insert("reverses_id".into(), id.clone().into());
    row.insert("reference_note".into(), text(args, "note")?.into());
    row.insert("recorded_by".into(), actor.id.clone().into());
    row.insert("recorded_at".into(), now_iso().into());
    let new = add(&tx, actor, "fee_ledger", Value::Object(row))?;
    audit(&tx, actor, "fee_reversed", "fee_ledger", &id)?;
    tx.commit()?;
    Ok(json!(new))
}

// ---- the case ----

fn chart(app: &App, actor: &Actor, args: &Value) -> Answer {
    let id: String = arg(args, "id")?;
    let db = app.db()?;
    let visits = select(&db, actor, "visits", ", s.name AS doctor_name", "LEFT JOIN staff_members s ON s.id = t.doctor_id WHERE t.patient_id = ?1 AND t.deleted_at IS NULL ORDER BY t.visit_date DESC, t.hlc DESC", [&id])?;
    let mut rx = select(
        &db,
        actor,
        "prescriptions",
        ", s.name AS doctor_name, s.reg_no AS doctor_reg_no,
          (t.amended_by_id IS NOT NULL OR EXISTS (SELECT 1 FROM prescriptions n WHERE n.amends_id = t.id AND n.deleted_at IS NULL)) AS replaced",
        "LEFT JOIN staff_members s ON s.id = t.doctor_id WHERE t.patient_id = ?1 AND t.deleted_at IS NULL ORDER BY t.issued_at DESC, t.hlc DESC",
        [&id],
    )?;
    let items = select(&db, actor, "prescription_items", "", "JOIN prescriptions p ON p.id = t.prescription_id WHERE p.patient_id = ?1 AND t.deleted_at IS NULL ORDER BY t.sort_order", [&id])?;
    for p in &mut rx {
        let own: Vec<_> = items.iter().filter(|i| i["prescription_id"] == p["id"]).cloned().collect();
        p.insert("items".into(), json!(own));
    }
    let mut recordings = select(&db, actor, "voice_recordings", "", "WHERE t.patient_id = ?1 AND t.deleted_at IS NULL ORDER BY t.hlc", [&id])?;
    for r in &mut recordings {
        let here = r["audio_sha256"].as_str().is_some_and(|sha| is_sha(sha) && app.sync.audio_dir.join(format!("{sha}.sima")).exists());
        r.insert("audio_here".into(), here.into());
    }
    let consents = select(&db, actor, "recording_consents", ", s.name AS staff_name", "LEFT JOIN staff_members s ON s.id = t.staff_id WHERE t.patient_id = ?1 AND t.deleted_at IS NULL ORDER BY t.granted_at DESC", [&id])?;
    Ok(json!({ "patient": one_patient(&db, actor, &id)?, "visits": visits, "prescriptions": rx, "recordings": recordings, "consents": consents }))
}

const VISIT_COLUMNS: &[&str] = &[
    "appointment_id", "visit_type", "chief_complaints", "symptoms_json", "progress_notes", "next_followup_at", "female_complaint", "during_acute", "diagnosis",
    "other_treatment", "closed_at", "deleted_at",
];

/// Writes a visit, its reminder and its appointment together. The page makes the id, so sending the
/// first line twice makes one visit.
fn visit_save(app: &App, actor: &Actor, args: &Value) -> Answer {
    let (id, patient_id): (String, String) = (arg(args, "id")?, arg(args, "patientId")?);
    let (set, was) = edit(args, VISIT_COLUMNS)?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let owner: Option<String> = tx.query_row("SELECT patient_id FROM visits WHERE id = ?1", [&id], |r| r.get(0)).optional()?;
    let before: Option<String> = tx.query_row("SELECT next_followup_at FROM visits WHERE id = ?1", [&id], |r| r.get(0)).optional()?.flatten();
    match owner {
        Some(owner) if owner != patient_id => return Err(fail("invalid", "that visit belongs to another patient")),
        Some(_) => save(&tx, actor, "visits", &id, set.clone(), Some(was.unwrap_or_default()))?,
        None => {
            if id.is_empty() || blank(&set, "visit_type") {
                return Err(fail("invalid", "a new visit needs an id and a type"));
            }
            // One forgotten open on an earlier day ends here, as on the phone. It can still be opened again.
            for v in rows(&tx, "SELECT id FROM visits WHERE patient_id = ?1 AND closed_at IS NULL AND deleted_at IS NULL", [&patient_id])? {
                change(&tx, actor, "visits", v["id"].as_str().unwrap_or(""), json!({ "closed_at": now_iso() }))?;
            }
            let mut row = set.clone();
            row.insert("patient_id".into(), patient_id.clone().into());
            row.insert("doctor_id".into(), actor.id.clone().into());
            row.insert("visit_date".into(), now_iso().into());
            save(&tx, actor, "visits", &id, row, None)?;
        }
    }
    let (after, closed, archived, appointment): (Option<String>, Option<String>, Option<String>, Option<String>) =
        tx.query_row("SELECT next_followup_at, closed_at, deleted_at, appointment_id FROM visits WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
    // One open reminder per visit: changing or clearing the date replaces it.
    if before != after || (set.contains_key("deleted_at") && archived.is_some()) {
        for r in rows(&tx, "SELECT id FROM reminders WHERE visit_id = ?1 AND status = 'pending'", [&id])? {
            change(&tx, actor, "reminders", r["id"].as_str().unwrap_or(""), json!({ "status": "dismissed" }))?;
        }
        if let Some(due) = after.filter(|d| !d.is_empty() && archived.is_none()) {
            valid_time(&due)?;
            add(&tx, actor, "reminders", json!({ "patient_id": patient_id, "visit_id": id, "due_at": due, "title": "Follow-up", "status": "pending" }))?;
        }
    }
    // They came: what they were due for until now is done.
    if set.contains_key("closed_at") && closed.is_some() {
        for r in rows(&tx, "SELECT id FROM reminders WHERE patient_id = ?1 AND visit_id IS NOT ?2 AND status IN ('pending', 'sent') AND due_at <= ?3 AND deleted_at IS NULL", [&patient_id, &id, &now_iso()])? {
            change(&tx, actor, "reminders", r["id"].as_str().unwrap_or(""), json!({ "status": "done" }))?;
        }
    }
    if let (true, Some(_), Some(a)) = (set.contains_key("closed_at"), &closed, &appointment) {
        if matches!(appointment_now(&tx, a).map(|x| x.0).as_deref(), Ok("in_consultation" | "checked_in")) {
            change(&tx, actor, "appointments", a, json!({ "status": "completed" }))?;
        }
    }
    let row = select(&tx, actor, "visits", "", "WHERE t.id = ?1", [&id])?.into_iter().next();
    tx.commit()?;
    Ok(json!(row))
}

/// A prescription is never edited. One written for a visit that has one already replaces it.
fn rx_save(app: &App, actor: &Actor, args: &Value) -> Answer {
    let visit_id: String = arg(args, "visitId")?;
    let items: Vec<Map<String, Value>> = arg(args, "items")?;
    if items.is_empty() || items.len() > 50 {
        return Err(fail("invalid", "a prescription needs at least one remedy"));
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let patient_id: String = tx
        .query_row("SELECT patient_id FROM visits WHERE id = ?1 AND deleted_at IS NULL", [&visit_id], |r| r.get(0))
        .optional()?
        .ok_or_else(|| fail("gone", "that visit is not here"))?;
    let amends: Option<String> = tx
        .query_row(
            "SELECT p.id FROM prescriptions p WHERE p.visit_id = ?1 AND p.deleted_at IS NULL AND p.amended_by_id IS NULL
               AND NOT EXISTS (SELECT 1 FROM prescriptions n WHERE n.amends_id = p.id AND n.deleted_at IS NULL)
             ORDER BY p.issued_at DESC, p.hlc DESC LIMIT 1",
            [&visit_id],
            |r| r.get(0),
        )
        .optional()?;
    let head = json!({ "visit_id": visit_id, "patient_id": patient_id, "doctor_id": actor.id, "issued_at": now_iso(), "notes": text(args, "notes")?, "amends_id": amends });
    let id = add(&tx, actor, "prescriptions", head)?;
    for (i, item) in items.into_iter().enumerate() {
        let item = Value::Object(item);
        let mut row = Map::new();
        for c in ["remedy_name", "potency", "dose", "frequency", "instructions"] {
            row.insert(c.into(), text(&item, c)?.into());
        }
        // Nothing is filled in for the doctor.
        if let Some(c) = ["remedy_name", "potency", "dose", "frequency"].into_iter().find(|c| blank(&row, c)) {
            return Err(fail("invalid", format!("{c} is needed")));
        }
        row.insert("remedy_id".into(), json!(arg::<Option<String>>(&item, "remedy_id")?));
        row.insert("duration_days".into(), arg::<i64>(&item, "duration_days")?.into());
        row.insert("sort_order".into(), i.into());
        row.insert("prescription_id".into(), id.clone().into());
        add(&tx, actor, "prescription_items", Value::Object(row))?;
    }
    tx.commit()?;
    Ok(json!(id))
}

fn transcript_save(app: &App, actor: &Actor, args: &Value) -> Answer {
    let id: String = arg(args, "id")?;
    let (set, was) = edit(args, &["edited_transcript"])?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    save(&tx, actor, "voice_recordings", &id, set, Some(was.unwrap_or_default()))?;
    tx.commit()?;
    Ok(Value::Null)
}

/// Triggers purge the recordings made under a withdrawn consent; the files go right after.
fn consent_withdraw(app: &App, actor: &Actor, args: &Value) -> Answer {
    let patient_id: String = arg(args, "patientId")?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    for c in rows(&tx, "SELECT id FROM recording_consents WHERE patient_id = ?1 AND revoked_at IS NULL AND deleted_at IS NULL", [&patient_id])? {
        let id = c["id"].as_str().unwrap_or("").to_string();
        change(&tx, actor, "recording_consents", &id, json!({ "revoked_at": now_iso() }))?;
        audit(&tx, actor, "consent_withdrawn", "recording_consents", &id)?;
    }
    tx.commit()?;
    app.empty_trash(&db);
    Ok(Value::Null)
}

// ---- books: text only ever comes from books.db ----

fn books(app: &App) -> Answer<std::sync::MutexGuard<'_, Connection>> {
    let books = app.books.as_ref().ok_or_else(|| fail("no_books", "books.db is missing"))?;
    books.lock().map_err(|_| "Similia has to be restarted".into())
}

fn book_search(app: &App, _: &Actor, args: &Value) -> Answer {
    Ok(json!(search_books_fts(&*books(app)?, &text(args, "query")?)?))
}

fn book_remedy(app: &App, _: &Actor, args: &Value) -> Answer {
    let id: String = arg(args, "id")?;
    let db = books(app)?;
    let remedy = rows(&db, "SELECT id, canonical_name, abbrev, common_name FROM remedies WHERE id = ?1", [&id])?.into_iter().next().ok_or_else(|| fail("gone", "no such remedy"))?;
    let sections = rows(
        &db,
        "SELECT m.id, m.section_heading, m.body_text, b.title, b.author, b.year FROM mm_sections m JOIN books b ON b.id = m.book_id WHERE m.remedy_id = ?1 ORDER BY b.year DESC, m.id",
        [&id],
    )?;
    Ok(json!({ "remedy": remedy, "sections": sections }))
}

fn book_organon(app: &App, _: &Actor, _: &Value) -> Answer {
    Ok(json!(rows(&*books(app)?, "SELECT number, body_text FROM organon_aphorisms ORDER BY number", [])?))
}

/// Full names a short one may stand for, for the doctor to confirm. Never filled in silently.
fn remedy_suggest(app: &App, _: &Actor, args: &Value) -> Answer {
    let typed = text(args, "text")?.trim_end_matches('.').to_lowercase();
    if typed.chars().count() < 2 {
        return Ok(json!([]));
    }
    // "Nat mur" finds "Natrum Muriaticum": each word typed starts the matching word of the name.
    let words: Vec<&str> = typed.split_whitespace().collect();
    let all = rows(&*books(app)?, "SELECT id, canonical_name, abbrev FROM remedies ORDER BY canonical_name", [])?;
    let plain = |s: &str| s.trim_end_matches('.').replace(['-', '.'], " ").to_lowercase();
    let mut hits: Vec<(u8, &Map<String, Value>)> = all
        .iter()
        .filter_map(|r| {
            let (name, abbrev) = (plain(r["canonical_name"].as_str()?), plain(r["abbrev"].as_str()?));
            let mut parts = name.split_whitespace();
            let rank = if name == typed {
                0
            } else if abbrev == typed.replace('-', " ") {
                1
            } else if words.iter().all(|w| parts.next().is_some_and(|p| p.starts_with(w.trim_end_matches('.')))) {
                2
            } else {
                return None;
            };
            Some((rank, r))
        })
        .collect();
    hits.sort_by_key(|h| h.0);
    Ok(json!(hits.into_iter().take(6).map(|h| h.1).collect::<Vec<_>>()))
}
