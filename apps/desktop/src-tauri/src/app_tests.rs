//! Calls the commands the window calls, on a real encrypted database with invented people.
use crate::{
    app::{commands, Actor, App, Who},
    backup::ChunkWriter,
    crypto::{encrypt_simb_backup, hash_pin, sha256_hex},
    db::{meta, open_sqlcipher_db},
    merge::{apply_push, tables, PushRow},
    restore,
};
use serde_json::{json, Value};
use std::{collections::HashMap, io::Write, ops::Deref, path::{Path, PathBuf}};

const PIN: &str = "2580";
const PASSPHRASE: &str = "invented passphrase";

struct Clinic {
    app: App,
    dir: PathBuf,
}

impl Deref for Clinic {
    type Target = App;
    fn deref(&self) -> &App {
        &self.app
    }
}

impl Drop for Clinic {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn empty() -> Clinic {
    let dir = std::env::temp_dir().join(format!("similia-app-{}", uuid::Uuid::new_v4()));
    let books = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/books.db");
    let app = App::open(&dir, "33".repeat(32), crate::db::open_books_db(&books).ok(), "cd".repeat(32)).unwrap();
    Clinic { app, dir }
}

/// An admin, a doctor and a front desk, all with the PIN 2580, and one patient. Everything clinical says SECRET.
fn clinic() -> Clinic {
    let c = empty();
    c.sql(include_str!("../../../../packages/core/fixtures/rows-v1.sql"));
    let pin = hash_pin(PIN);
    c.sql(&format!(
        "UPDATE staff_members SET pin_hash = '{pin}', active = 1;
         INSERT INTO staff_members (id, name, role, reg_no, pin_hash, hlc, updated_by) VALUES ('doc2', 'Dr Second', 'doctor', 'REG-2', '{pin}', '1760000000002:0000:phone001', 'doc1');
         INSERT INTO visits (id, patient_id, doctor_id, visit_date, chief_complaints, symptoms_json, progress_notes, female_complaint, during_acute, diagnosis, other_treatment, hlc, updated_by)
           VALUES ('v-SECRET', 'p1', 'doc1', '2026-02-01T09:00:00Z', 'SECRET', '{{\"lines\":[{{\"id\":\"l\",\"text\":\"SECRET\"}}]}}', 'SECRET', 'SECRET', 'SECRET', 'SECRET', 'SECRET', '1760000000020:0000:phone001', 'doc1');
         UPDATE patients SET allergies = 'SECRET', medical_history = 'SECRET', family_history = 'SECRET', past_treatment = 'SECRET';
         UPDATE voice_recordings SET raw_transcript = 'SECRET', edited_transcript = 'SECRET', segments_json = '[\"SECRET\"]';
         UPDATE prescriptions SET notes = 'SECRET'; UPDATE prescription_items SET remedy_name = 'SECRET', instructions = 'SECRET';
         UPDATE recording_consents SET granted_by_name = 'SECRET'; UPDATE edit_conflicts SET losing_value = 'SECRET';
         UPDATE audit_log SET meta_json = '\"SECRET\"';
         UPDATE fee_ledger SET visit_id = 'v-SECRET'; UPDATE reminders SET visit_id = 'v-SECRET';
         INSERT INTO schema_meta VALUES ('audio_key', '{}');
         INSERT INTO drafts (staff_id, draft_key, patient_id, body_json, updated_at) VALUES ('doc1', 'k', 'p1', '\"SECRET\"', '');",
        "44".repeat(32)
    ));
    c
}

impl Clinic {
    fn sql(&self, sql: &str) {
        self.db().unwrap().execute_batch(sql).unwrap();
    }

    fn get(&self, sql: &str) -> String {
        self.db().unwrap().query_row(sql, [], |r| r.get::<_, rusqlite::types::Value>(0)).map(|v| match v {
            rusqlite::types::Value::Text(s) => s,
            rusqlite::types::Value::Integer(n) => n.to_string(),
            _ => String::new(),
        }).unwrap()
    }

    fn sign_in_as(&self, id: &str) {
        self.call("login", &json!({ "staffId": id, "pin": PIN })).unwrap();
    }

    fn ok(&self, name: &str, args: Value) -> Value {
        self.call(name, &args).unwrap_or_else(|e| panic!("{name}: {e:?}"))
    }

    fn code(&self, name: &str, args: Value) -> &'static str {
        self.call(name, &args).expect_err(name).code
    }

    /// Puts an encrypted recording of `seconds` of silence behind r1.
    fn recording(&self, seconds: usize) -> String {
        let key: [u8; 32] = hex::decode(self.get("SELECT value FROM schema_meta WHERE key = 'audio_key'")).unwrap().try_into().unwrap();
        let mut w = ChunkWriter::new(Vec::new(), &key, [&b"SIMA\x02"[..], &[9; 8]].concat(), 1 << 16).unwrap();
        w.write_all(&vec![0; seconds * 32_000]).unwrap();
        let sealed = w.finish().unwrap();
        let sha = sha256_hex(&sealed);
        std::fs::create_dir_all(&self.sync.audio_dir).unwrap();
        std::fs::write(self.sync.audio_dir.join(format!("{sha}.sima")), &sealed).unwrap();
        self.sql(&format!("UPDATE voice_recordings SET status = 'recorded', audio_sha256 = '{sha}', audio_size_bytes = {} WHERE id = 'r1'", sealed.len()));
        sha
    }
}

/// Arguments that fit any command and point at the patient with secrets.
fn any_args() -> Value {
    json!({
        "id": "p1", "patientId": "p1", "visitId": "v-SECRET", "staffId": "doc1", "key": "k", "query": "", "text": "nat", "archived": false,
        "from": "2000", "to": "2999", "until": "2999", "at": "2027-01-01T05:00:00.000Z", "minutes": 20, "role": "doctor", "pin": "0000",
        "set": {}, "was": {}, "value": "x", "path": "/nowhere/at-all.simb", "passphrase": "not a passphrase", "items": [], "type": "charge", "amountPaise": 100,
    })
}

#[test]
fn the_front_desk_gets_nothing_clinical_through_any_command() {
    let c = clinic();
    c.recording(1);
    let mut shown_to_admin = Vec::new();
    for command in commands() {
        // Some commands change things or sign out, so each starts from a fresh sign-in.
        for who in ["desk1", "doc2", "doc1", ""] {
            for id in [json!("p1"), json!("v-SECRET"), json!("e1")] {
                if who.is_empty() { c.sign_out() } else { c.be(who) }
                let mut args = any_args();
                args["id"] = id;
                let before = c.get("SELECT COUNT(*) FROM sync_rows");
                let result = c.call(command.name, &args);
                let shown = format!("{:?}", result.as_ref().map(Value::to_string));
                match who {
                    "doc1" => {
                        if shown.contains("SECRET") {
                            shown_to_admin.push(command.name);
                        }
                    }
                    "doc2" if command.who == Who::Admin => assert_eq!(result.unwrap_err().code, "forbidden", "{}", command.name),
                    "doc2" => {}
                    _ => {
                        assert!(!shown.contains("SECRET"), "{} shows {who:?} {shown}", command.name);
                        if who.is_empty() && command.who != Who::Anyone {
                            assert_eq!(result.unwrap_err().code, "locked", "{}", command.name);
                            assert_eq!(c.get("SELECT COUNT(*) FROM sync_rows"), before, "{}", command.name);
                        } else if matches!(command.who, Who::Doctors | Who::Admin) {
                            assert_eq!(result.unwrap_err().code, "forbidden", "{}", command.name);
                            assert_eq!(c.get("SELECT COUNT(*) FROM sync_rows"), before, "{}", command.name);
                        }
                    }
                }
            }
        }
    }
    // The secrets really are there to be shown.
    for name in ["patients", "patient", "chart", "fees", "followups", "conflicts", "draft_get"] {
        assert!(shown_to_admin.contains(&name), "{name} shows an admin no secret, so this test proves nothing for it");
    }
    // Replay is not a command. (The loop above withdrew the consent, which deleted the first one.)
    c.recording(1);
    c.sign_in_as("desk1");
    assert_eq!(c.audio("r1", 0, 100).unwrap_err().code, "forbidden");
    c.sign_out();
    assert_eq!(c.audio("r1", 0, 100).unwrap_err().code, "locked");
    c.sign_in_as("doc2");
    assert_eq!(c.audio("r1", 0, 100).unwrap().1, 44 + 32_000);
    assert_eq!(&c.audio("r1", 0, 100).unwrap().0[..4], b"RIFF");
}

#[test]
fn the_front_desk_cannot_write_clinical_columns_or_waive() {
    let c = clinic();
    c.sign_in_as("desk1");
    for column in ["allergies", "medical_history", "family_history", "past_treatment"] {
        let e = c.call("patient_save", &json!({ "id": "p1", "set": { column: "changed" }, "was": { column: "SECRET" } })).unwrap_err();
        assert_eq!(e.code, "forbidden");
        assert_eq!(c.get(&format!("SELECT {column} FROM patients WHERE id = 'p1'")), "SECRET");
    }
    let fee = |kind: &str, mode: &str| json!({ "patientId": "p1", "type": kind, "amountPaise": 10_000, "mode": mode });
    assert_eq!(c.code("fee_add", fee("waiver", "")), "forbidden");
    c.ok("fee_add", fee("payment", "cash"));
    // What it may do.
    c.ok("patient_save", json!({ "id": "p1", "set": { "phone": "0000000009" }, "was": { "phone": "0000000002" } }));
    assert_eq!(c.get("SELECT phone FROM patients WHERE id = 'p1'"), "0000000009");
    c.sign_in_as("doc2");
    assert_eq!(c.code("fee_add", fee("waiver", "")), "forbidden");
    c.sign_in_as("doc1");
    c.ok("fee_add", fee("waiver", ""));
}

#[test]
fn a_new_clinic_then_a_second_person() {
    let c = empty();
    let new = json!({ "clinicName": " Sample Clinic ", "name": "Dr Sample", "regNo": "REG-1", "pin": PIN, "locale": "hi" });
    assert_eq!(c.ok("status", json!({}))["stage"], "new");
    let mut bad = new.clone();
    bad["pin"] = json!("12ab");
    assert_eq!(c.code("setup_new", bad), "bad_pin");
    c.ok("setup_new", new.clone());
    assert_eq!(c.code("setup_new", new), "invalid");
    let status = c.ok("status", json!({}));
    assert_eq!((&status["stage"], &status["clinicName"], &status["me"]["role"], &status["locale"]), (&json!("ready"), &json!("Sample Clinic"), &json!("admin_doctor"), &json!("hi")));
    let me = status["me"]["id"].as_str().unwrap().to_string();

    assert_eq!(c.code("staff_save", json!({ "set": { "name": "Desk", "role": "receptionist", "active": 1 } })), "bad_pin");
    assert_eq!(c.code("staff_save", json!({ "set": { "name": "Dr Two", "role": "doctor", "active": 1 }, "pin": "1111" })), "invalid");
    let desk = c.ok("staff_save", json!({ "set": { "name": "Desk", "role": "receptionist", "active": 1 }, "pin": "1111" }));
    // The only admin cannot shut everyone out.
    for set in [json!({ "active": 0 }), json!({ "role": "doctor" })] {
        assert_eq!(c.code("staff_save", json!({ "id": me, "set": set, "was": { "active": 1, "role": "admin_doctor" } })), "last_admin");
    }
    assert!(!c.ok("clinic", json!({})).to_string().contains("pbkdf2"));

    assert_eq!(c.code("login", json!({ "staffId": desk, "pin": PIN })), "wrong_pin");
    c.ok("login", json!({ "staffId": desk, "pin": "1111" }));
    assert_eq!(c.code("chart", json!({ "id": "x" })), "forbidden");
    // Everything a phone needs is there to be sent.
    assert_eq!(c.get("SELECT COUNT(*) FROM sync_rows WHERE table_name IN ('clinic_config', 'staff_members')"), "3");
}

#[test]
fn a_session_ends_when_idle_or_when_the_person_may_no_longer_sign_in() {
    let c = clinic();
    c.sql("UPDATE clinic_config SET auto_lock_minutes = 5");
    c.sign_in_as("doc2");
    c.be_idle_for(4 * 60_000);
    c.ok("pulse", json!({}));
    c.be_idle_for(61_000);
    // Asking for things did not keep it open.
    assert_eq!(c.code("chart", json!({ "id": "p1" })), "locked");
    c.sign_in_as("doc2");
    c.be_idle_for(4 * 60_000);
    c.ok("touch", json!({}));
    c.be_idle_for(4 * 60_000);
    c.ok("chart", json!({ "id": "p1" }));
    // A sync changes the role while signed in.
    c.sql("UPDATE staff_members SET role = 'receptionist' WHERE id = 'doc2'");
    assert_eq!(c.code("chart", json!({ "id": "p1" })), "forbidden");
    c.sql("UPDATE staff_members SET active = 0 WHERE id = 'doc2'");
    assert_eq!(c.code("patients", json!({})), "locked");
    // No hash means no way in, not no PIN.
    c.sql("UPDATE staff_members SET active = 1, pin_hash = '' WHERE id = 'doc2'");
    for pin in ["", PIN] {
        assert_eq!(c.code("login", json!({ "staffId": "doc2", "pin": pin })), "not_here");
    }
}

#[test]
fn wrong_pins_slow_down_and_old_hashes_are_renewed() {
    let c = clinic();
    let old = format!("sha256$aa${}", sha256_hex(b"aa:2580"));
    c.sql(&format!("UPDATE staff_members SET pin_hash = '{old}' WHERE id = 'desk1'"));
    let wrong = json!({ "staffId": "desk1", "pin": "0000" });
    for _ in 0..4 {
        assert_eq!(c.code("login", wrong.clone()), "wrong_pin");
    }
    assert_eq!(c.call("login", &wrong).unwrap_err().seconds, Some(30));
    // Not even the right PIN gets in now, and the count is on disk.
    assert_eq!(c.code("login", json!({ "staffId": "desk1", "pin": PIN })), "wait");
    assert_eq!(c.get("SELECT failed FROM login_attempts WHERE staff_id = 'desk1'"), "5");
    c.sql("UPDATE login_attempts SET locked_until = '0'");
    assert_eq!(c.call("login", &wrong).unwrap_err().seconds, Some(60));
    c.sql("UPDATE login_attempts SET locked_until = '0'");
    c.sign_in_as("desk1");
    assert_eq!(c.get("SELECT COUNT(*) FROM login_attempts"), "0");
    assert!(c.get("SELECT pin_hash FROM staff_members WHERE id = 'desk1'").starts_with("pbkdf2-sha256$200000$"));
    c.sign_in_as("desk1");
}

#[test]
fn an_edit_from_a_phone_is_not_lost_under_an_open_page() {
    let c = clinic();
    c.sign_in_as("doc1");
    // The page shows "SECRET". Meanwhile a phone changes the note and the diagnosis.
    let push = |set: Value| {
        let row = PushRow { id: "v-SECRET".into(), hlc: "1760000100000:0000:phone002".into(), updated_by: "doc2".into(), set: set.as_object().unwrap().clone(), was: Some(json!({ "progress_notes": "SECRET", "diagnosis": "SECRET" }).as_object().unwrap().clone()) };
        assert!(apply_push(&c.db().unwrap(), &HashMap::from([("visits".to_string(), vec![row])]), "doctor", crate::sync_server::now_ms()).is_empty());
    };
    push(json!({ "progress_notes": "from the phone", "diagnosis": "phone diagnosis" }));
    c.ok("visit_save", json!({ "id": "v-SECRET", "patientId": "p1", "set": { "progress_notes": "from the page" }, "was": { "progress_notes": "SECRET" } }));
    assert_eq!(c.get("SELECT progress_notes || '|' || diagnosis FROM visits WHERE id = 'v-SECRET'"), "from the page|phone diagnosis");

    let list = c.ok("conflicts", json!({}));
    let k = list.as_array().unwrap().iter().find(|k| k["losing_value"] == "from the phone").unwrap();
    assert_eq!((&k["current_value"], &k["patient_name"], &k["losing_name"], &k["current_name"]), (&json!("from the page"), &json!("मीरा Sample"), &json!("Dr Second"), &json!("Dr Sample")));
    c.ok("conflict_resolve", json!({ "id": k["id"], "value": "both together" }));
    assert_eq!(c.get("SELECT progress_notes FROM visits WHERE id = 'v-SECRET'"), "both together");
    assert_eq!(c.code("conflict_resolve", json!({ "id": k["id"], "value": "again" })), "gone");
    // Sorting it out made no new conflict.
    assert_eq!(c.ok("conflicts", json!({})).as_array().unwrap().len(), list.as_array().unwrap().len() - 1);
}

#[test]
fn a_day_at_the_clinic() {
    let c = clinic();
    c.sign_in_as("desk1");
    let new = |set: Value| c.call("patient_save", &json!({ "set": set }));
    assert_eq!(new(json!({ "full_name": "Asha Placeholder", "sex": "female" })).unwrap_err().code, "invalid");
    assert_eq!(new(json!({ "full_name": "Asha Placeholder", "dob_or_age": "34" })).unwrap_err().code, "invalid");
    let asha = new(json!({ "full_name": "Asha Placeholder", "dob_or_age": "34", "sex": "female" })).unwrap();
    assert_eq!(asha["clinic_uid"], "SIM-PC-0001");
    let asha = asha["id"].as_str().unwrap();
    assert_eq!(c.ok("patients", json!({ "query": "100%" }))["patients"], json!([]));

    let a = c.ok("appointment_book", json!({ "patientId": asha, "staffId": "doc1", "at": "2027-01-04T05:00:00.000Z", "minutes": 20, "reason": "headache" }));
    c.ok("appointment_move", json!({ "id": a, "at": "2027-01-04T06:00:00.000Z" }));
    let day = c.ok("appointments", json!({ "from": "2027-01-04", "to": "2027-01-05" }));
    assert_eq!((&day[0]["moved_from"], &day[0]["staff_name"]), (&json!("2027-01-04T05:00:00.000Z"), &json!("Dr Sample")));
    assert_eq!(c.code("appointment_status", json!({ "id": a, "to": "completed" })), "moved");
    c.ok("appointment_status", json!({ "id": a, "to": "checked_in" }));

    c.sign_in_as("doc1");
    c.ok("appointment_status", json!({ "id": a, "to": "in_consultation" }));
    assert_eq!(c.code("appointment_move", json!({ "id": a, "at": "2027-01-05T06:00:00.000Z" })), "started");
    let first = json!({ "id": "v-new", "patientId": asha, "set": { "visit_type": "initial_case", "appointment_id": a, "symptoms_json": "{}" } });
    c.ok("visit_save", first.clone());
    // The first line sent twice is still one visit, and nobody else's visit can be written into.
    c.ok("visit_save", first);
    assert_eq!(c.code("visit_save", json!({ "id": "v-SECRET", "patientId": asha, "set": { "diagnosis": "x" }, "was": {} })), "invalid");
    assert_eq!(c.code("visit_save", json!({ "id": "v-new", "patientId": asha, "set": { "doctor_id": "x" } })), "invalid");

    let due = |set: Value, was: Value| c.ok("visit_save", json!({ "id": "v-new", "patientId": asha, "set": set, "was": was }));
    due(json!({ "next_followup_at": "2027-01-11T06:30:00.000Z" }), json!({ "next_followup_at": null }));
    due(json!({ "next_followup_at": "2027-01-18T06:30:00.000Z" }), json!({ "next_followup_at": "2027-01-11T06:30:00.000Z" }));
    let list = c.ok("followups", json!({ "until": "2027-02-01" }));
    let mine: Vec<_> = list.as_array().unwrap().iter().filter(|r| r["patient_id"] == asha).collect();
    assert_eq!((mine.len(), &mine[0]["due_at"]), (1, &json!("2027-01-18T06:30:00.000Z")));
    c.ok("followup_status", json!({ "id": mine[0]["id"], "to": "done" }));
    // Saving something else does not bring the reminder back.
    let closed = due(json!({ "closed_at": "2027-01-04T06:20:00.000Z" }), json!({ "closed_at": null }));
    assert!(closed["closed_at"].is_string());
    assert_eq!(c.get(&format!("SELECT COUNT(*) FROM reminders WHERE patient_id = '{asha}' AND status = 'pending'")), "0");
    // An overdue follow-up is done once they have been seen again, and a visit left open ends.
    due(json!({ "closed_at": null, "next_followup_at": "2020-01-01T06:30:00.000Z" }), json!({ "closed_at": "2027-01-04T06:20:00.000Z", "next_followup_at": "2027-01-18T06:30:00.000Z" }));
    let pending = || c.get(&format!("SELECT COUNT(*) FROM reminders WHERE patient_id = '{asha}' AND status = 'pending'"));
    assert_eq!(pending(), "1");
    c.ok("visit_save", json!({ "id": "v-next", "patientId": asha, "set": { "visit_type": "follow_up" } }));
    assert_eq!(c.get("SELECT closed_at IS NOT NULL FROM visits WHERE id = 'v-new'"), "1");
    c.ok("visit_save", json!({ "id": "v-next", "patientId": asha, "set": { "closed_at": "2027-01-04T07:00:00.000Z" }, "was": { "closed_at": null } }));
    assert_eq!(pending(), "0");
    assert_eq!(c.get(&format!("SELECT status FROM appointments WHERE patient_id = '{asha}'")), "completed");

    c.ok("patient_archive", json!({ "id": asha, "archived": true }));
    assert_eq!(c.ok("patients", json!({ "query": "Asha" }))["patients"], json!([]));
    assert_eq!(c.ok("patients", json!({ "query": "Asha", "archived": true }))["patients"][0]["id"], asha);
    c.ok("patient_archive", json!({ "id": asha, "archived": false }));
    assert_eq!(c.ok("patients", json!({ "query": "Asha" }))["patients"][0]["id"], asha);
}

#[test]
fn prescriptions_are_replaced_and_fees_reversed_never_edited() {
    let c = clinic();
    c.sign_in_as("doc1");
    let item = |name: &str| json!({ "remedy_name": name, "remedy_id": null, "potency": "200", "dose": "4 globules", "frequency": "night", "duration_days": 7, "instructions": "" });
    let write = |items: Value| c.call("rx_save", &json!({ "visitId": "v-SECRET", "items": items }));
    assert_eq!(write(json!([])).unwrap_err().code, "invalid");
    let mut half = item("Test A");
    half["dose"] = json!(" ");
    assert_eq!(write(json!([item("Test A"), half])).unwrap_err().code, "invalid");
    assert_eq!(c.get("SELECT COUNT(*) FROM prescriptions WHERE visit_id = 'v-SECRET'"), "0");
    let first = write(json!([item("Test A"), item("Test B")])).unwrap();
    let second = write(json!([item("Test C")])).unwrap();
    let rx = c.ok("chart", json!({ "id": "p1" }))["prescriptions"].clone();
    let find = |id: &Value| rx.as_array().unwrap().iter().find(|p| p["id"] == *id).unwrap();
    assert_eq!((&find(&first)["replaced"], find(&first)["items"].as_array().unwrap().len()), (&json!(1), 2));
    assert_eq!((&find(&second)["replaced"], &find(&second)["amends_id"]), (&json!(0), &first));

    let pending = || c.ok("fees", json!({ "patientId": "p1" }))["pendingPaise"].as_i64().unwrap();
    assert_eq!(pending(), 30_050);
    let id = c.ok("fee_add", json!({ "patientId": "p1", "type": "charge", "amountPaise": 50_000, "mode": "" }));
    assert_eq!(c.code("fee_add", json!({ "patientId": "p1", "type": "payment", "amountPaise": 50_000, "mode": "" })), "invalid");
    assert_eq!(c.code("fee_add", json!({ "patientId": "p1", "type": "charge", "amountPaise": -5, "mode": "" })), "invalid");
    assert_eq!((pending(), c.ok("fees_pending", json!({}))[0]["pending_paise"].as_i64().unwrap()), (80_050, 80_050));
    let undo = c.ok("fee_reverse", json!({ "id": id }));
    assert_eq!(pending(), 30_050);
    assert_eq!(c.code("fee_reverse", json!({ "id": id })), "invalid");
    assert_eq!(c.code("fee_reverse", json!({ "id": undo })), "invalid");
}

#[test]
fn withdrawing_consent_deletes_the_sound_and_keeps_the_text() {
    let c = clinic();
    let sha = c.recording(2);
    let file = c.sync.audio_dir.join(format!("{sha}.sima"));
    c.sign_in_as("doc1");
    let r = c.ok("chart", json!({ "id": "p1" }))["recordings"][0].clone();
    assert_eq!((&r["audio_here"], file.exists()), (&json!(true), true));
    c.ok("consent_withdraw", json!({ "patientId": "p1" }));
    assert!(!file.exists());
    let r = c.ok("chart", json!({ "id": "p1" }))["recordings"][0].clone();
    assert_eq!((&r["status"], &r["audio_here"], &r["raw_transcript"]), (&json!("purged"), &json!(false), &json!("SECRET")));
    assert_eq!(c.audio("r1", 0, 10).unwrap_err().code, "no_audio");
}

#[test]
fn short_remedy_names_are_offered_from_the_books() {
    let c = clinic();
    if c.books.is_none() {
        return;
    }
    c.sign_in_as("doc1");
    let names = |t: &str| c.ok("remedy_suggest", json!({ "text": t })).as_array().unwrap().iter().map(|r| r["canonical_name"].as_str().unwrap().to_lowercase()).collect::<Vec<_>>();
    assert!(names("lyc").iter().any(|n| n.starts_with("lycopodium")), "{:?}", names("lyc"));
    assert!(names("nat mur").iter().any(|n| n.starts_with("natrum mur")), "{:?}", names("nat mur"));
    assert_eq!(names("zzzz"), Vec::<String>::new());
    assert!(c.ok("book_organon", json!({})).as_array().unwrap().len() > 280);
}

// ---- backup and restore ----

#[test]
fn a_backup_comes_back_on_a_new_computer_with_its_recordings() {
    let c = clinic();
    c.recording(3);
    c.sign_in_as("doc1");
    let sound = c.audio("r1", 0, 1 << 20).unwrap();
    let file = c.dir.join("b.simb").to_string_lossy().into_owned();
    assert!(c.ok("backup_make", json!({ "path": file, "passphrase": PASSPHRASE }))["bytes"].as_u64().unwrap() > 1000);
    assert!(c.ok("pulse", json!({}))["lastBackupAt"].is_string());

    let new = empty();
    // Another computer has another key.
    assert_eq!(new.code("restore", json!({ "path": file, "passphrase": "not that one" })), "failed");
    assert_eq!(new.ok("status", json!({}))["stage"], "new");
    let done = new.ok("restore", json!({ "path": file, "passphrase": PASSPHRASE }));
    assert_eq!(done["resetAdminPin"], false);
    new.sign_in_as("doc1");
    assert_eq!(new.ok("chart", json!({ "id": "p1" }))["patient"]["allergies"], "SECRET");
    assert_eq!(new.audio("r1", 0, 1 << 20).unwrap(), sound);
    // Phones have to pair again, and see that their place in the sync is gone.
    assert_eq!(new.get("SELECT COUNT(*) FROM sync_peers"), "0");
    assert_eq!(meta(&new.db().unwrap(), "hub_epoch"), None);
    assert!(!new.dir.join("restore-ready").exists() && !new.dir.join("restore-work").exists());
    // It opens again after a restart with this computer's own key.
    assert!(open_sqlcipher_db(&new.dir.join("similia.db"), &"33".repeat(32)).is_ok());
}

#[test]
fn a_clinic_without_an_admin_pin_is_not_ready() {
    let c = clinic();
    c.sql("UPDATE staff_members SET pin_hash = '' WHERE role = 'admin_doctor'");
    assert_eq!(c.ok("status", json!({}))["stage"], "waiting");
    // Signed out, a computer with records gives no admin's code, keeps what it has and takes no other clinic.
    assert_eq!(c.code("setup_code", json!({})), "forbidden");
    assert_eq!(c.code("setup_cancel", json!({})), "invalid");
    let other = empty();
    other.ok("setup_new", json!({ "clinicName": "Other", "name": "Dr Other", "regNo": "R", "pin": PIN }));
    let file = c.dir.join("o.simb").to_string_lossy().into_owned();
    other.ok("backup_make", json!({ "path": file, "passphrase": PASSPHRASE }));
    assert_eq!(c.code("restore", json!({ "path": file, "passphrase": PASSPHRASE })), "different_clinic");

    let (c, new) = (clinic(), empty());
    c.sql("UPDATE staff_members SET pin_hash = '' WHERE role = 'admin_doctor'");
    let file = c.dir.join("b.simb").to_string_lossy().into_owned();
    // As a doctor's phone would make it: nobody can sign in here to press the button.
    let doctor = Actor { id: "doc1".into(), name: "Dr".into(), role: "admin_doctor".into() };
    let make = commands().find(|x| x.name == "backup_make").unwrap();
    (make.run)(&c, &doctor, &json!({ "path": file, "passphrase": PASSPHRASE })).unwrap();
    assert_eq!(new.ok("restore", json!({ "path": file, "passphrase": PASSPHRASE }))["resetAdminPin"], true);
    new.ok("new_admin_pin", json!({ "staffId": "doc1", "pin": "7777" }));
    assert_eq!(new.ok("status", json!({}))["stage"], "ready");
}

#[test]
fn a_forgotten_admin_pin_is_reset_with_the_clinics_own_backup_only() {
    let c = clinic();
    c.sign_in_as("doc1");
    let file = c.dir.join("b.simb").to_string_lossy().into_owned();
    c.ok("backup_make", json!({ "path": file, "passphrase": PASSPHRASE }));
    let args = json!({ "path": file, "passphrase": PASSPHRASE });
    c.sign_in_as("desk1");
    assert_eq!(c.code("restore", args.clone()), "forbidden");
    c.sign_out();
    assert_eq!(c.code("new_admin_pin", json!({ "staffId": "doc1", "pin": "7777" })), "forbidden");

    let other = empty();
    other.ok("setup_new", json!({ "clinicName": "Other", "name": "Dr Other", "regNo": "R", "pin": PIN }));
    other.sign_out();
    assert_eq!(other.code("restore", args.clone()), "different_clinic");
    assert_eq!(other.ok("status", json!({}))["clinicName"], "Other");

    c.sql("UPDATE patients SET full_name = 'Changed later' WHERE id = 'p1'");
    assert_eq!(c.ok("restore", args)["resetAdminPin"], true);
    assert_eq!(c.code("new_admin_pin", json!({ "staffId": "desk1", "pin": "7777" })), "forbidden");
    c.ok("new_admin_pin", json!({ "staffId": "doc1", "pin": "7777" }));
    assert_eq!(c.ok("status", json!({}))["me"]["id"], "doc1");
    c.ok("login", json!({ "staffId": "doc1", "pin": "7777" }));
    assert_eq!(c.code("new_admin_pin", json!({ "staffId": "doc1", "pin": "8888" })), "forbidden");
    // What it replaced is kept, and opens with the same key.
    let kept = std::fs::read_dir(c.dir.join("replaced")).unwrap().next().unwrap().unwrap().path();
    let old = open_sqlcipher_db(&kept.join("similia.db"), &"33".repeat(32)).unwrap();
    assert_eq!(old.query_row("SELECT full_name FROM patients WHERE id = 'p1'", [], |r| r.get::<_, String>(0)).unwrap(), "Changed later");
}

#[test]
fn a_restore_cut_off_at_any_step_finishes_at_the_next_start() {
    let c = clinic();
    c.recording(1);
    c.sign_in_as("doc1");
    let file = c.dir.join("b.simb");
    c.ok("backup_make", json!({ "path": file.to_string_lossy(), "passphrase": PASSPHRASE }));
    let key = "33".repeat(32);
    for step in 0..4 {
        let new = empty();
        new.ok("setup_new", json!({ "clinicName": "Before", "name": "Dr B", "regNo": "R", "pin": PIN }));
        std::fs::create_dir_all(new.dir.join("audio")).unwrap();
        restore::stage(&file, PASSPHRASE, &new.dir, &key).unwrap().commit(&new.dir).unwrap();
        *new.db().unwrap() = rusqlite::Connection::open_in_memory().unwrap();
        // The moves of `finish`, stopped after `step` of them.
        let kept = new.dir.join("replaced/x");
        std::fs::create_dir_all(&kept).unwrap();
        let (d, r) = (&new.dir, new.dir.join("restore-ready"));
        let moves = [(d.join("audio"), kept.join("audio")), (r.join("audio"), d.join("audio")), (d.join("similia.db"), kept.join("similia.db"))];
        for (from, to) in moves.iter().take(step) {
            std::fs::rename(from, to).unwrap();
        }
        let again = App::open(&new.dir, key.clone(), None, "cd".repeat(32)).unwrap();
        again.call("login", &json!({ "staffId": "doc1", "pin": PIN })).unwrap();
        assert_eq!(again.audio("r1", 0, 10).unwrap().1, 44 + 32_000, "step {step}");
        assert!(!r.exists());
    }
}

#[test]
fn reads_the_first_desktop_builds_backup_and_refuses_a_file_without_a_clinic() {
    let c = clinic();
    let (dir, plain) = (c.dir.join("old"), c.dir.join("old/old.db"));
    std::fs::create_dir_all(&dir).unwrap();
    // The first builds sealed a copy of the database whose key was the passphrase.
    let pass = "it's an old passphrase";
    let quoted = pass.replace('\'', "''");
    c.sql(&format!("ATTACH DATABASE '{}' AS old KEY '{quoted}'; SELECT sqlcipher_export('old'); PRAGMA old.user_version = 3; DETACH DATABASE old;", plain.display()));
    let sealed = encrypt_simb_backup(&std::fs::read(&plain).unwrap(), pass, "Sample", false, vec![]).unwrap();
    std::fs::write(dir.join("v1.simb"), sealed).unwrap();
    let new = empty();
    new.ok("restore", json!({ "path": dir.join("v1.simb").to_string_lossy(), "passphrase": pass }));
    new.sign_in_as("doc1");

    // The shared fixture holds a bare table, not a clinic.
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../packages/core/fixtures/backup-phone.simb");
    assert_eq!(new.code("restore", json!({ "path": fixture.to_string_lossy(), "passphrase": PASSPHRASE })), "failed");
    new.sign_in_as("doc1");
    assert_eq!(new.ok("chart", json!({ "id": "p1" }))["patient"]["allergies"], "SECRET");
}

#[test]
fn every_synced_table_says_who_may_read_it() {
    for t in tables() {
        let desk = t.readable("receptionist");
        let clinical = ["recording_consents", "visits", "voice_recordings", "prescriptions", "prescription_items", "edit_conflicts", "audit_log"];
        assert_eq!(desk.is_none(), clinical.contains(&t.name.as_str()), "{}", t.name);
    }
}
