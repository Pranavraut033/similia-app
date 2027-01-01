//! Drives the real router. The example messages are in packages/core/fixtures, where the phone's
//! code is tested against the same files.
use super::*;
use crate::db::open_sqlcipher_db;
use axum::{body::Body, http::Request};
use serde_json::{json, Value};
use tower::ServiceExt;

const EPOCH: &str = "0011223344556677";

struct Hub {
    state: SyncState,
    dir: PathBuf,
}

impl Drop for Hub {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn hub() -> Hub {
    let dir = std::env::temp_dir().join(format!("similia-hub-{}", uuid::Uuid::new_v4()));
    let conn = open_sqlcipher_db(&dir.join("clinic.db"), &"33".repeat(32)).unwrap();
    set_meta(&conn, "hub_epoch", EPOCH).unwrap();
    let state = SyncState {
        db: Arc::new(Mutex::new(conn)),
        audio_dir: dir.join("audio"),
        cert_sha256: "cd".repeat(32),
        pair_tokens: Arc::new(Mutex::new(HashMap::new())),
        seen: Default::default(),
    };
    Hub { state, dir }
}

fn fixture(name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../packages/core/fixtures").join(name);
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

impl Hub {
    fn sql(&self, sql: &str) {
        self.state.db.lock().unwrap().execute_batch(sql).unwrap();
    }

    /// The first column of the first row, as text.
    fn get(&self, sql: &str) -> String {
        let db = self.state.db.lock().unwrap();
        db.query_row(sql, [], |r| r.get::<_, rusqlite::types::Value>(0).map(|v| match v {
            rusqlite::types::Value::Text(s) => s,
            rusqlite::types::Value::Integer(n) => n.to_string(),
            other => format!("{other:?}"),
        }))
        .unwrap()
    }

    /// A paired device whose token is its own name.
    fn peer(&self, name: &str, role: &str) {
        self.sql(&format!(
            "INSERT INTO sync_peers (device_id, device_name, role, cert_sha256, token_hash, last_seen_at) VALUES ('{name}', '{name}', '{role}', '', '{}', '')",
            sha256_hex(name.as_bytes())
        ));
    }

    async fn call(&self, method: &str, path: &str, token: &str, body: Vec<u8>) -> (u16, axum::http::HeaderMap, Vec<u8>) {
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(Body::from(body))
            .unwrap();
        let res = build_router(self.state.clone()).oneshot(req).await.unwrap();
        let (parts, body) = res.into_parts();
        (parts.status.as_u16(), parts.headers, axum::body::to_bytes(body, usize::MAX).await.unwrap().to_vec())
    }

    async fn json(&self, path: &str, token: &str, body: &Value) -> (u16, Value) {
        let (status, _, body) = self.call("POST", path, token, body.to_string().into_bytes()).await;
        (status, serde_json::from_slice(&body).unwrap_or_else(|_| panic!("not JSON: {}", String::from_utf8_lossy(&body))))
    }

    async fn sync(&self, token: &str, cursor: i64, changes: Value) -> Value {
        let body = json!({ "v": 2, "schemaVersion": 3, "epoch": EPOCH, "cursor": cursor, "changes": changes });
        let (status, res) = self.json("/sync/delta", token, &body).await;
        assert_eq!(status, 200, "{res}");
        res
    }

    fn offer(&self, role: &str) -> Value {
        serde_json::from_str(&generate_pairing_qr(&self.state, 47821, role).unwrap().payload_json).unwrap()
    }

    /// A clinic with one patient, visit, consent, recording and payment.
    fn seed(&self) {
        self.sql(include_str!("../../../../packages/core/fixtures/rows-v1.sql"));
        self.sql("UPDATE voice_recordings SET audio_sha256 = '', audio_size_bytes = 0");
    }
}

fn expect_error(got: &(u16, Value), code: &str) {
    assert_eq!((got.0 as i64, got.1["code"].as_str()), (fixture("errors.json")["status"][code].as_i64().unwrap(), Some(code)), "{}", got.1);
}

fn row(id: &str, hlc: i64, set: Value, was: Value) -> Value {
    json!({ "id": id, "hlc": format!("{hlc:013}:0000:phone002"), "updated_by": "doc1", "set": set, "was": was })
}

const LATER: i64 = 1_760_000_100_000;

// ---- the shared example messages ----

#[tokio::test]
async fn answers_the_example_syncs_as_written() {
    let f = fixture("sync.json");
    let hub = hub();
    let run = |key: &str| f[key].as_array().unwrap().iter().for_each(|s| hub.sql(s.as_str().unwrap()));
    run("hubBefore");
    hub.peer("phone", "admin_doctor");
    for step in ["first", "second"] {
        if step == "second" {
            run("hubEdit");
        }
        let (status, mut res) = hub.json("/sync/delta", "phone", &f[step]["request"]).await;
        assert_eq!(status, 200, "{res}");
        assert!(res["serverTime"].as_u64().unwrap() > 1_760_000_000_000);
        res["serverTime"] = f[step]["response"]["serverTime"].clone();
        // The conflict row is stamped with the computer's own time.
        if let Some(c) = res["rows"].get_mut("edit_conflicts") {
            c[0]["hlc"] = f[step]["response"]["rows"]["edit_conflicts"][0]["hlc"].clone();
        }
        assert_eq!(res, f[step]["response"], "\n{step}: {}", serde_json::to_string_pretty(&res).unwrap());
    }
}

#[tokio::test]
async fn answers_the_example_pairings_as_written() {
    let f = fixture("pairing.json");
    for case in ["newPhone", "newComputer"] {
        let hub = hub();
        if case == "newPhone" {
            hub.sql("INSERT INTO clinic_config (id, clinic_name, hlc, updated_by) VALUES ('clinic1', 'Sample Clinic', '1', 'doc1')");
            hub.sql("INSERT INTO staff_members (id, name, role, pin_hash, hlc, updated_by) VALUES ('doc1', 'Dr Sample', 'admin_doctor', 'h', '1', 'doc1')");
            set_meta(&hub.state.db.lock().unwrap(), "audio_key", &"ab".repeat(32)).unwrap();
        }
        let qr = hub.offer("doctor");
        assert_eq!(qr.as_object().unwrap().keys().collect::<Vec<_>>(), f["qr"].as_object().unwrap().keys().collect::<Vec<_>>());
        assert_eq!(qr["clinicId"], if case == "newPhone" { "clinic1" } else { "" });
        let mut req = f[case]["request"].clone();
        req["pairToken"] = qr["pairToken"].clone();
        let (status, mut res) = hub.json("/pair", "", &req).await;
        assert_eq!(status, 200, "{res}");
        assert_eq!(res["peerToken"].as_str().unwrap().len(), 48);
        res["peerToken"] = "random".into();
        assert_eq!(res, f[case]["response"], "{case}");
        // Each code works once.
        expect_error(&hub.json("/pair", "", &req).await, "bad_code");
    }
}

// ---- S1 ----

/// The first sync brings an appointment together with the people it points at.
#[tokio::test]
async fn first_push_of_an_appointment_through_the_router() {
    let hub = hub();
    hub.peer("phone", "admin_doctor");
    hub.peer("other", "admin_doctor");
    let changes = json!({
        "appointments": [row("a1", LATER, json!({ "patient_id": "p1", "staff_id": "doc1", "scheduled_at": "2026-12-31T05:00:00Z", "status": "scheduled" }), Value::Null)],
        "patients": [row("p1", LATER, json!({ "clinic_uid": "SIM-AB12-0001", "full_name": "Meera Sample" }), Value::Null)],
        "staff_members": [row("doc1", LATER, json!({ "name": "Dr Sample", "role": "admin_doctor", "pin_hash": "h", "active": 1 }), Value::Null)],
    });
    let res = hub.sync("phone", 0, changes).await;
    assert_eq!(res["rejected"], json!([]));
    let seen = hub.sync("other", 0, json!({})).await;
    assert_eq!(seen["rows"]["appointments"][0]["patient_id"], "p1");
    assert_eq!(seen["rows"]["patients"][0]["full_name"], "Meera Sample");
    assert_eq!(seen["rows"]["staff_members"][0]["name"], "Dr Sample");
    // Nothing new: nothing comes.
    assert_eq!(hub.sync("other", seen["cursor"].as_i64().unwrap(), json!({})).await["rows"], json!({}));
}

// ---- pairing ----

fn pair(token: &Value, clinic: Value) -> Value {
    json!({ "v": 2, "schemaVersion": 3, "pairToken": token, "deviceId": "d", "deviceName": "D", "clinic": clinic })
}

#[tokio::test]
async fn pairing_refuses_what_it_should() {
    let hub = hub();
    let token = hub.offer("doctor")["pairToken"].clone();
    expect_error(&hub.json("/pair", "", &pair(&token, Value::Null)).await, "not_set_up");
    let mut old = pair(&token, Value::Null);
    old["schemaVersion"] = 2.into();
    expect_error(&hub.json("/pair", "", &old).await, "update_needed");
    expect_error(&hub.json("/pair", "", &pair(&json!("guess"), Value::Null)).await, "bad_code");

    hub.seed();
    set_meta(&hub.state.db.lock().unwrap(), "audio_key", &"ab".repeat(32)).unwrap();
    let theirs = |id: &str, key: &str| json!({ "id": id, "name": "N", "audioKey": key.repeat(32) });
    // A failed try does not use the code up.
    let token = hub.offer("receptionist")["pairToken"].clone();
    expect_error(&hub.json("/pair", "", &pair(&token, theirs("other", "ab"))).await, "different_clinic");
    expect_error(&hub.json("/pair", "", &pair(&token, theirs("clinic1", "00"))).await, "different_clinic");
    let (status, res) = hub.json("/pair", "", &pair(&token, theirs("clinic1", "ab"))).await;
    // The computer decides the role, and a front-desk phone never gets the audio key.
    assert_eq!((status, &res["role"], &res["audioKey"]), (200, &json!("receptionist"), &Value::Null));

    let first = hub.offer("doctor")["pairToken"].clone();
    let second = hub.offer("doctor")["pairToken"].clone();
    expect_error(&hub.json("/pair", "", &pair(&first, Value::Null)).await, "bad_code");
    hub.state.pair_tokens.lock().unwrap().values_mut().for_each(|o| o.expires_at = 1);
    expect_error(&hub.json("/pair", "", &pair(&second, Value::Null)).await, "bad_code");
    assert!(generate_pairing_qr(&hub.state, 1, "owner").is_err());
}

#[tokio::test]
async fn sync_refuses_removed_devices_and_old_epochs() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "doctor");
    let mut body = json!({ "v": 2, "schemaVersion": 3, "epoch": "older", "cursor": 9, "changes": {} });
    let res = hub.json("/sync/delta", "phone", &body).await;
    expect_error(&res, "new_epoch");
    assert_eq!(res.1["message"], EPOCH);
    body["epoch"] = EPOCH.into();
    body["v"] = 1.into();
    expect_error(&hub.json("/sync/delta", "phone", &body).await, "update_needed");
    hub.sql("UPDATE sync_peers SET revoked_at = 'x'");
    expect_error(&hub.json("/sync/delta", "phone", &body).await, "revoked");
    expect_error(&hub.json("/sync/delta", "stranger", &body).await, "revoked");
}

// ---- merging ----

#[tokio::test]
async fn edits_of_different_fields_both_land() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "doctor");
    // The computer changed the diagnosis later than the phone changed the notes.
    hub.sql("UPDATE visits SET diagnosis = 'dx', hlc = '1760000200000:0000:hub00001' WHERE id = 'v1'");
    let res = hub.sync("phone", 0, json!({ "visits": [row("v1", LATER, json!({ "progress_notes": "better" }), json!({ "progress_notes": "progress" }))] })).await;
    assert_eq!(res["rejected"], json!([]));
    let v = &res["rows"]["visits"][0];
    assert_eq!((&v["progress_notes"], &v["diagnosis"]), (&json!("better"), &json!("dx")));
    assert_eq!(hub.get("SELECT COUNT(*) FROM edit_conflicts"), "1", "only the one that was there");
}

#[tokio::test]
async fn two_edits_of_one_field_are_both_kept_whoever_is_later() {
    for (hub_hlc, shown, kept) in [("1760000050000", "phone", "hub"), ("1760000200000", "hub", "phone")] {
        let hub = hub();
        hub.seed();
        hub.peer("phone", "doctor");
        hub.sql(&format!("UPDATE visits SET progress_notes = 'hub', hlc = '{hub_hlc}:0000:hub00001' WHERE id = 'v1'"));
        let push = json!({ "visits": [row("v1", LATER, json!({ "progress_notes": "phone" }), json!({ "progress_notes": "progress" }))] });
        let res = hub.sync("phone", 0, push.clone()).await;
        assert_eq!(res["rows"]["visits"][0]["progress_notes"], shown);
        // The answer was lost, so the phone sends it again: nothing doubles.
        hub.sync("phone", 0, push).await;
        assert_eq!(hub.get("SELECT group_concat(losing_value) FROM edit_conflicts WHERE id <> 'e1'"), kept);
        assert_eq!(hub.get("SELECT progress_notes FROM visits"), shown);
    }
}

#[tokio::test]
async fn a_clock_that_runs_ahead_does_not_win_for_ever() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "doctor");
    hub.sync("phone", 0, json!({ "visits": [row("v1", 9_000_000_000_000, json!({ "diagnosis": "x" }), json!({ "diagnosis": "" }))] })).await;
    assert!(hub.get("SELECT hlc FROM visits") < format!("{:013}", now_ms() + 1000));
}

#[tokio::test]
async fn money_and_prescriptions_never_change() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "admin_doctor");
    let res = hub
        .sync("phone", 0, json!({
            "fee_ledger": [row("f2", LATER, json!({ "amount_paise": 1 }), json!({ "amount_paise": 20000 }))],
            "prescription_items": [row("i1", LATER, json!({ "potency": "1M" }), json!({ "potency": "30C" }))],
        }))
        .await;
    assert_eq!(res["rejected"], json!([]));
    assert_eq!(hub.get("SELECT amount_paise FROM fee_ledger WHERE id = 'f2'"), "20000");
    assert_eq!(hub.get("SELECT potency FROM prescription_items"), "30C");
}

#[tokio::test]
async fn withdrawn_consent_sticks_and_removes_the_audio() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "doctor");
    let sha = "ab".repeat(32);
    hub.sql(&format!("UPDATE voice_recordings SET audio_sha256 = '{sha}', audio_size_bytes = 4"));
    std::fs::create_dir_all(&hub.state.audio_dir).unwrap();
    let file = hub.state.audio_dir.join(format!("{sha}.sima"));
    std::fs::write(&file, b"SIMA").unwrap();

    // Even from a clock far behind.
    let res = hub.sync("phone", 0, json!({ "recording_consents": [row("c1", 1_600_000_000_000, json!({ "revoked_at": "2026-01-03" }), json!({ "revoked_at": null }))] })).await;
    assert_eq!(res["rows"]["voice_recordings"][0]["status"], "purged");
    assert_eq!(res["audioWanted"], json!([]));
    assert!(!file.exists());
    assert_eq!(hub.get("SELECT COUNT(*) FROM audio_trash"), "0");

    // A device that has not heard yet cannot bring either back.
    hub.sync("phone", 0, json!({
        "recording_consents": [row("c1", LATER, json!({ "revoked_at": null }), json!({ "revoked_at": "2026-01-03" }))],
        "voice_recordings": [row("r1", LATER, json!({ "status": "ready", "audio_sha256": sha, "edited_transcript": "new" }), json!({ "status": "ready", "audio_sha256": sha, "edited_transcript": "edited" }))],
    }))
    .await;
    assert_eq!(hub.get("SELECT revoked_at FROM recording_consents"), "2026-01-03");
    assert_eq!(hub.get("SELECT status || audio_sha256 FROM voice_recordings"), "purged");
}

#[tokio::test]
async fn a_bad_row_is_reported_and_the_rest_land() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "doctor");
    let res = hub
        .sync("phone", 0, json!({
            "patients": [
                row("p8", LATER, json!({ "clinic_uid": "SIM-8", "full_name": "Good Row" }), Value::Null),
                row("p9", LATER, json!({ "clinic_uid": "SIM-9", "full_name": "Bad Row", "sex": "?" }), Value::Null),
                row("gone", LATER, json!({ "phone": "1" }), json!({ "phone": "" })),
                row("p1", LATER, json!({ "id = 'p2' --": "x" }), Value::Null),
            ],
            // The first one points at the second.
            "prescriptions": [
                row("n1", LATER, json!({ "visit_id": "v1", "patient_id": "p1", "doctor_id": "doc1", "issued_at": "x", "amends_id": "n2" }), Value::Null),
                row("n2", LATER, json!({ "visit_id": "v1", "patient_id": "p1", "doctor_id": "doc1", "issued_at": "x" }), Value::Null),
            ],
            "sync_peers": [row("x", LATER, json!({}), Value::Null)],
        }))
        .await;
    let why: Vec<String> = res["rejected"].as_array().unwrap().iter().map(|r| format!("{} {}", r["id"].as_str().unwrap(), r["reason"].as_str().unwrap())).collect();
    assert_eq!(why, ["gone send_whole_row", "p1 invalid", "p9 invalid", "x invalid"]);
    assert_eq!(hub.get("SELECT full_name FROM patients WHERE id = 'p8'"), "Good Row");
    assert_eq!(hub.get("SELECT COUNT(*) FROM prescriptions WHERE id IN ('n1', 'n2')"), "2");
}

// ---- who may see and do what ----

#[tokio::test]
async fn the_front_desk_gets_no_clinical_data_and_cannot_write_it() {
    let hub = hub();
    hub.seed();
    hub.sql("INSERT INTO staff_members (id, name, role, pin_hash, hlc, updated_by) VALUES ('desk2', 'Desk', 'receptionist', 'deskhash', '1', 'doc1')");
    hub.peer("desk", "receptionist");
    let res = hub.sync("desk", 0, json!({})).await;
    let mut tables: Vec<&String> = res["rows"].as_object().unwrap().keys().collect();
    tables.sort();
    assert_eq!(tables, ["appointments", "clinic_config", "fee_ledger", "patients", "reminders", "staff_members"]);
    let text = res["rows"].to_string();
    for secret in ["allergies", "medical_history", "family_history", "past_treatment", "visit_id", "dust", "sha256$00$00"] {
        assert!(!text.contains(secret), "{secret}");
    }
    assert!(text.contains("deskhash"));

    let res = hub
        .sync("desk", 0, json!({
            "patients": [
                row("p1", LATER, json!({ "phone": "0000000009" }), json!({ "phone": "0000000002" })),
                row("p2", LATER, json!({ "allergies": "none" }), json!({ "allergies": "" })),
                // A new patient from the desk carries the empty clinical columns of its own table.
                row("p7", LATER, json!({ "clinic_uid": "SIM-7", "full_name": "New Row", "allergies": "" }), Value::Null),
            ],
            "visits": [row("v1", LATER, json!({ "diagnosis": "x" }), json!({ "diagnosis": "" }))],
            "staff_members": [row("desk2", LATER, json!({ "role": "admin_doctor" }), json!({ "role": "receptionist" }))],
            "fee_ledger": [
                row("w", LATER, json!({ "patient_id": "p1", "entry_type": "waiver", "amount_paise": 1, "recorded_by": "desk2", "recorded_at": "x" }), Value::Null),
                row("ok", LATER, json!({ "patient_id": "p1", "entry_type": "payment", "payment_mode": "cash", "amount_paise": 1, "recorded_by": "desk2", "recorded_at": "x" }), Value::Null),
            ],
        }))
        .await;
    let why: Vec<String> = res["rejected"].as_array().unwrap().iter().map(|r| format!("{} {}", r["id"].as_str().unwrap(), r["reason"].as_str().unwrap())).collect();
    assert_eq!(why, ["w forbidden", "p2 forbidden", "desk2 forbidden", "v1 forbidden"]);
    assert_eq!(hub.get("SELECT phone || allergies FROM patients WHERE id = 'p1'"), "0000000009dust");
    assert_eq!(hub.get("SELECT COUNT(*) FROM fee_ledger WHERE id = 'ok'"), "1");
}

#[tokio::test]
async fn only_the_admins_phone_changes_staff() {
    let hub = hub();
    hub.seed();
    hub.peer("doctor", "doctor");
    hub.peer("admin", "admin_doctor");
    let push = json!({ "staff_members": [row("desk1", LATER, json!({ "active": 1 }), json!({ "active": 0 }))] });
    let res = hub.sync("doctor", 0, push.clone()).await;
    assert_eq!(res["rejected"][0]["reason"], "forbidden");
    assert_eq!(res["rows"]["staff_members"][0]["pin_hash"], "", "the admin's PIN hash stays off a doctor's phone");
    assert!(res["rows"].get("audit_log").is_none());
    assert_eq!(hub.sync("admin", 0, push).await["rejected"], json!([]));
    assert_eq!(hub.get("SELECT active FROM staff_members WHERE id = 'desk1'"), "1");
}

#[tokio::test]
async fn a_new_computer_takes_a_clinic_only_from_the_admins_phone() {
    let hub = hub();
    let clinic = json!({ "id": "clinic1", "name": "N", "audioKey": null });
    let staff = |hash: &str| {
        json!({
            "clinic_config": [row("clinic1", LATER, json!({ "clinic_name": "N" }), Value::Null)],
            "staff_members": [row("doc1", LATER, json!({ "name": "Dr", "role": "admin_doctor", "pin_hash": hash, "active": 1 }), Value::Null)],
        })
    };
    let bring = async |hash: &str| {
        let (status, res) = hub.json("/pair", "", &pair(&hub.offer("admin_doctor")["pairToken"], clinic.clone())).await;
        assert_eq!(status, 200, "{res}");
        // An empty phone cannot slip in between.
        expect_error(&hub.json("/pair", "", &pair(&hub.offer("admin_doctor")["pairToken"], Value::Null)).await, "not_set_up");
        let token = res["peerToken"].as_str().unwrap().to_string();
        let body = json!({ "v": 2, "schemaVersion": 3, "epoch": res["epoch"], "cursor": 0, "changes": staff(hash) });
        (hub.json("/sync/delta", &token, &body).await, token, body)
    };
    let (res, token, body) = bring("").await;
    expect_error(&res, "not_set_up");
    assert_eq!(hub.get("SELECT (SELECT COUNT(*) FROM staff_members) + (SELECT COUNT(*) FROM sync_peers) + (SELECT COUNT(*) FROM schema_meta WHERE key = 'clinic_id')"), "0");
    assert_eq!(hub.state.seen.lock().unwrap().pair_result, "no_admin_pin");
    expect_error(&hub.json("/sync/delta", &token, &body).await, "revoked");
    // The same computer then takes the admin's phone.
    let (res, token, _) = bring("h").await;
    assert_eq!(res.0, 200, "{}", res.1);
    assert_eq!(hub.get("SELECT pin_hash FROM staff_members"), "h");

    // An empty PIN from a device that never had it changes nothing, even when it is newer.
    let epoch = hub.get("SELECT value FROM schema_meta WHERE key = 'hub_epoch'");
    let send = async |set: Value, was: Value| {
        let body = json!({ "v": 2, "schemaVersion": 3, "epoch": epoch, "cursor": 0, "changes": { "staff_members": [row("doc1", LATER + 9, set, was)] } });
        hub.json("/sync/delta", &token, &body).await.1
    };
    assert_eq!(send(json!({ "pin_hash": "" }), Value::Null).await["rejected"], json!([]));
    // And no phone takes the last admin away.
    for (set, was) in [(json!({ "active": 0 }), json!({ "active": 1 })), (json!({ "role": "doctor" }), json!({ "role": "admin_doctor" })), (json!({ "deleted_at": "x" }), json!({ "deleted_at": null }))] {
        let res = send(set, was).await;
        assert_eq!(res["rejected"][0]["reason"], "forbidden");
        assert_eq!(res["rows"]["staff_members"][0]["active"], 1);
    }
    assert_eq!(hub.get("SELECT pin_hash || role || active || COALESCE(deleted_at, '') FROM staff_members"), "hadmin_doctor1");
}

// ---- audio ----

#[tokio::test]
async fn audio_resumes_and_is_checked() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "doctor");
    hub.peer("desk", "receptionist");
    // Larger than axum's own 2 MB limit (S8), and than one piece.
    let audio: Vec<u8> = (0..9_000_000u32).map(|i| (i * 7 % 251) as u8).collect();
    let sha = sha256_hex(&audio);
    hub.sql(&format!("UPDATE voice_recordings SET audio_sha256 = '{sha}', audio_size_bytes = {}", audio.len()));
    assert_eq!(hub.sync("phone", 0, json!({})).await["audioWanted"], json!([sha]));

    let at = |offset: usize| format!("/sync/audio/{sha}?offset={offset}");
    let progress = |r: (u16, axum::http::HeaderMap, Vec<u8>)| (r.0, serde_json::from_slice::<Value>(&r.2).unwrap());
    assert_eq!(hub.call("PUT", &at(0), "desk", vec![1]).await.0, 403);
    assert_eq!(progress(hub.call("PUT", &at(0), "phone", audio[..AUDIO_CHUNK].to_vec()).await), (200, json!({ "received": AUDIO_CHUNK, "complete": false })));
    // The answer was lost: the same piece again changes nothing, and an empty one asks where to go on.
    assert_eq!(progress(hub.call("PUT", &at(0), "phone", audio[..AUDIO_CHUNK].to_vec()).await).1["received"], AUDIO_CHUNK);
    assert_eq!(progress(hub.call("PUT", &at(0), "phone", vec![]).await).1["received"], AUDIO_CHUNK);
    assert_eq!(hub.call("GET", &at(0), "phone", vec![]).await.0, 404, "not before it is whole");
    hub.call("PUT", &at(AUDIO_CHUNK), "phone", audio[AUDIO_CHUNK..2 * AUDIO_CHUNK].to_vec()).await;
    let end = progress(hub.call("PUT", &at(2 * AUDIO_CHUNK), "phone", audio[2 * AUDIO_CHUNK..].to_vec()).await);
    assert_eq!(end, (200, json!({ "received": audio.len(), "complete": true })));
    assert_eq!(hub.sync("phone", 0, json!({})).await["audioWanted"], json!([]));

    let mut back = Vec::new();
    while back.len() < audio.len() {
        let (status, headers, piece) = hub.call("GET", &at(back.len()), "phone", vec![]).await;
        assert_eq!((status, headers["x-audio-size"].to_str().unwrap()), (200, audio.len().to_string().as_str()));
        back.extend(piece);
    }
    assert_eq!(sha256_hex(&back), sha);
    assert_eq!(hub.call("GET", &at(0), "desk", vec![]).await.0, 403);
    assert_eq!(hub.call("GET", "/sync/audio/..%2Fclinic.db?offset=0", "phone", vec![]).await.0, 404);
}

#[tokio::test]
async fn damaged_audio_is_thrown_away() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "doctor");
    let sha = sha256_hex(b"right");
    hub.sql(&format!("UPDATE voice_recordings SET audio_sha256 = '{sha}', audio_size_bytes = 5"));
    let path = format!("/sync/audio/{sha}?offset=0");
    assert_eq!(hub.call("PUT", &path, "phone", b"wrong".to_vec()).await.0, 422);
    assert_eq!(hub.call("PUT", &path, "phone", b"right".to_vec()).await.0, 200);
    assert_eq!(std::fs::read(hub.state.audio_dir.join(format!("{sha}.sima"))).unwrap(), b"right");
}

// ---- the thin slice ----

/// Two phones and this computer, over real TLS, with the phone's real sync code (packages/core).
#[tokio::test(flavor = "multi_thread")]
async fn one_phone_sends_and_another_receives() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut hub = hub();
    let (cert, key, fingerprint) = load_or_create_tls_cert(&hub.dir.join("tls")).unwrap();
    hub.state.cert_sha256 = fingerprint;
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = socket.local_addr().unwrap().port();
    let server = tokio::spawn(serve_tls(hub.state.clone(), cert, key, socket));
    let client = |step: &'static str| {
        let mut qr: Value = serde_json::from_str(&generate_pairing_qr(&hub.state, port, "doctor").unwrap().payload_json).unwrap();
        qr["host"] = "127.0.0.1".into();
        async move {
            let out = tokio::task::spawn_blocking(move || {
                std::process::Command::new("node")
                    .args(["--experimental-strip-types", "--no-warnings", "test/slice-client.ts", step, &qr.to_string()])
                    .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../packages/core"))
                    .output()
                    .expect("this test needs node 24 in PATH")
            })
            .await
            .unwrap();
            assert!(out.status.success(), "{step}: {}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        }
    };
    client("push").await;
    assert_eq!(hub.get("SELECT p.full_name || s.name FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN staff_members s ON s.id = a.staff_id"), "Meera SampleDr Sample");
    client("pull").await;
    server.abort();
}

// ---- found in review ----

#[tokio::test]
async fn a_front_desk_phone_can_pair_again() {
    let hub = hub();
    hub.seed();
    set_meta(&hub.state.db.lock().unwrap(), "audio_key", &"ab".repeat(32)).unwrap();
    let again = pair(&hub.offer("receptionist")["pairToken"], json!({ "id": "clinic1", "name": "N", "audioKey": null }));
    let (status, res) = hub.json("/pair", "", &again).await;
    assert_eq!((status, &res["audioKey"]), (200, &Value::Null), "{res}");
    // The same phone, now for a doctor, gets the clinic's key.
    let doctor = pair(&hub.offer("doctor")["pairToken"], json!({ "id": "clinic1", "name": "N", "audioKey": null }));
    assert_eq!(hub.json("/pair", "", &doctor).await.1["audioKey"], "ab".repeat(32));
}

#[tokio::test]
async fn a_new_computer_makes_the_audio_key_when_the_phone_has_no_recordings() {
    let hub = hub();
    let req = pair(&hub.offer("doctor")["pairToken"], json!({ "id": "clinic1", "name": "N", "audioKey": null }));
    let (status, res) = hub.json("/pair", "", &req).await;
    assert_eq!((status, res["audioKey"].as_str().map(str::len)), (200, Some(64)), "{res}");
}

#[tokio::test]
async fn a_forbidden_change_is_answered_with_the_real_row() {
    let hub = hub();
    hub.seed();
    hub.peer("doctor", "doctor");
    hub.peer("desk", "receptionist");
    let cursor = hub.sync("doctor", 0, json!({})).await["cursor"].as_i64().unwrap();
    let res = hub.sync("doctor", cursor, json!({ "staff_members": [row("desk1", LATER, json!({ "name": "X" }), json!({ "name": "Desk Sample" }))] })).await;
    assert_eq!(res["rejected"][0]["reason"], "forbidden");
    assert_eq!(res["rows"]["staff_members"][0]["name"], "Desk Sample");
    // From the desk, the part it may change lands and the rest is reported.
    let set = json!({ "phone": "0000000009", "allergies": "x" });
    let res = hub.sync("desk", cursor, json!({ "patients": [row("p1", LATER, set, json!({ "phone": "0000000002", "allergies": "" }))] })).await;
    assert_eq!(res["rejected"][0]["reason"], "forbidden");
    assert_eq!(hub.get("SELECT phone || allergies FROM patients WHERE id = 'p1'"), "0000000009dust");
}

#[tokio::test]
async fn a_patient_number_used_twice_gets_a_new_one() {
    let hub = hub();
    hub.seed();
    hub.peer("phone", "doctor");
    let push = json!({ "patients": [row("p5", LATER, json!({ "clinic_uid": "SIM-0001", "full_name": "Asha Example" }), Value::Null)] });
    for _ in 0..2 {
        let res = hub.sync("phone", 0, push.clone()).await;
        assert_eq!(res["rejected"], json!([]));
        assert_eq!(hub.get("SELECT group_concat(clinic_uid, ' ') FROM (SELECT clinic_uid FROM patients WHERE id IN ('p1', 'p5') ORDER BY id)"), "SIM-0001 SIM-0001-2");
    }
}
