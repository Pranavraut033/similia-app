//! The computer's side of the sync: HTTPS, pairing and audio. Merging is in merge.rs, and the
//! messages are described in docs/sync-contract.md.
use crate::{
    crypto::{random_hex, sha256_hex},
    db::{meta, meta_secret, set_meta, SCHEMA_VERSION},
    merge::{apply_push, clinic_id, has_admin, is_clinical, rows_since, PushRow, Rejected, Rows},
};
use axum::{
    async_trait,
    body::Bytes,
    extract::{DefaultBodyLimit, FromRequestParts, Path as AxumPath, Query, State},
    http::{request::Parts, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use axum_server::tls_rustls::RustlsConfig;
use qrcode::{render::svg, QrCode};
use rcgen::{CertifiedKey, generate_simple_self_signed};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{Read, Seek, SeekFrom, Write},
    net::{SocketAddr, TcpListener},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

pub const DEFAULT_SYNC_PORT: u16 = 47821;
const PROTOCOL: i64 = 2;
const PAIR_TTL_MS: u64 = 120_000;
/// One sync is one message. shortcut: about 20,000 visits at once; send in parts if a clinic outgrows it.
const MAX_SYNC_BYTES: usize = 64 << 20;
pub const AUDIO_CHUNK: usize = 4 << 20;

pub struct PairOffer {
    role: String,
    expires_at: u64,
}

#[derive(Clone)]
pub struct SyncState {
    pub db: Arc<Mutex<Connection>>,
    /// Every recording is <audio_dir>/<sha256>.sima.
    pub audio_dir: PathBuf,
    pub cert_sha256: String,
    pub pair_tokens: Arc<Mutex<HashMap<String, PairOffer>>>,
    pub seen: Arc<Mutex<Seen>>,
}

/// What reached this computer since it started, so the pairing screen can tell "nothing arrives"
/// (firewall, guest Wi-Fi) from "it arrived and was refused".
#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub request_at: u64,
    pub pair_at: u64,
    /// "ok", the code of the refusal, or "no_admin_pin" when the first sync was refused.
    pub pair_result: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingQrResponse {
    pub payload_json: String,
    pub svg_markup: String,
    pub host: String,
    pub port: u16,
    pub cert_sha256: String,
    pub expires_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PhoneClinic {
    id: String,
    name: String,
    /// None when the device holds no recordings.
    audio_key: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest {
    v: i64,
    schema_version: i64,
    pair_token: String,
    device_id: String,
    device_name: String,
    clinic: Option<PhoneClinic>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairResponse {
    peer_token: String,
    role: String,
    clinic_id: String,
    clinic_name: String,
    audio_key: Option<String>,
    epoch: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncRequest {
    v: i64,
    schema_version: i64,
    epoch: String,
    cursor: i64,
    changes: HashMap<String, Vec<PushRow>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncResponse {
    epoch: String,
    cursor: i64,
    server_time: u64,
    rejected: Vec<Rejected>,
    rows: Rows,
    audio_wanted: Vec<String>,
}

#[derive(Debug, Serialize)]
struct AudioProgress {
    received: u64,
    complete: bool,
}

/// `code` is what the phone turns into a sentence (SYNC_ERROR_CODES in packages/core/src/sync.ts).
#[derive(Debug)]
struct ApiError(StatusCode, &'static str, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "code": self.1, "message": self.2 }))).into_response()
    }
}

fn failed(e: impl ToString) -> ApiError {
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "failed", e.to_string())
}

fn conflict(code: &'static str, message: impl ToString) -> ApiError {
    ApiError(StatusCode::CONFLICT, code, message.to_string())
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// The device a request comes from. Checked before the body is read.
struct Peer {
    device_id: String,
    role: String,
}

#[async_trait]
impl FromRequestParts<SyncState> for Peer {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &SyncState) -> Result<Self, ApiError> {
        let denied = || ApiError(StatusCode::UNAUTHORIZED, "revoked", "unknown or removed device".into());
        let token = parts
            .headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or_else(denied)?;
        state
            .db
            .lock()
            .map_err(failed)?
            .query_row(
                "SELECT device_id, role FROM sync_peers WHERE token_hash = ?1 AND revoked_at IS NULL",
                params![sha256_hex(token.as_bytes())],
                |r| Ok(Peer { device_id: r.get(0)?, role: r.get(1)? }),
            )
            .map_err(|_| denied())
    }
}

pub fn load_or_create_tls_cert(cert_dir: &PathBuf) -> Result<(Vec<u8>, Vec<u8>, String), String> {
    std::fs::create_dir_all(cert_dir).map_err(|e| e.to_string())?;
    let cert_path = cert_dir.join("hub.cert.pem");
    let key_path = cert_dir.join("hub.key.pem");
    let der_path = cert_dir.join("hub.cert.der");

    if cert_path.exists() && key_path.exists() && der_path.exists() {
        let cert_pem = std::fs::read(&cert_path).map_err(|e| e.to_string())?;
        let key_pem = std::fs::read(&key_path).map_err(|e| e.to_string())?;
        let cert_der = std::fs::read(&der_path).map_err(|e| e.to_string())?;
        let fp = sha256_hex(&cert_der);
        return Ok((cert_pem, key_pem, fp));
    }

    let mut sans = vec!["similia.local".to_string(), "localhost".to_string()];
    if let Ok(ip) = local_ip_address::local_ip() {
        sans.push(ip.to_string());
    }
    let CertifiedKey { cert, key_pair } =
        generate_simple_self_signed(sans).map_err(|e| format!("TLS cert gen failed: {e}"))?;
    let cert_pem = cert.pem().into_bytes();
    let key_pem = key_pair.serialize_pem().into_bytes();
    let cert_der = cert.der().to_vec();
    let fp = sha256_hex(&cert_der);

    std::fs::write(&cert_path, &cert_pem).map_err(|e| e.to_string())?;
    std::fs::write(&key_path, &key_pem).map_err(|e| e.to_string())?;
    std::fs::write(&der_path, &cert_der).map_err(|e| e.to_string())?;
    Ok((cert_pem, key_pem, fp))
}

/// The clinic's id and name, once there is one: set up here, or promised by a phone that paired first.
pub fn clinic_identity(db: &Connection) -> Option<(String, String)> {
    let id = clinic_id(db)?;
    let name = db
        .query_row("SELECT clinic_name FROM clinic_config WHERE id = ?1", [&id], |r| r.get(0))
        .ok()
        .or_else(|| meta(db, "clinic_name"))
        .unwrap_or_default();
    Some((id, name))
}

pub fn no_staff(db: &Connection) -> rusqlite::Result<bool> {
    db.query_row("SELECT NOT EXISTS (SELECT 1 FROM staff_members)", [], |r| r.get(0))
}

/// Forgets a clinic that was promised but never came.
pub fn forget_clinic(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("DELETE FROM schema_meta WHERE key IN ('clinic_id', 'clinic_name', 'audio_key', 'hub_epoch'); DELETE FROM sync_peers;")
}

/// Changes only when this computer is set up or restored, so phones know their place is no longer valid.
/// Whoever restores a database must delete the `hub_epoch` row in schema_meta and empty sync_peers.
fn epoch(db: &Connection) -> Result<String, ApiError> {
    meta_secret(db, "hub_epoch", 8).map_err(failed)
}

/// `role` is what the phone will be for: the highest role of the people who will use it.
pub fn generate_pairing_qr(state: &SyncState, port: u16, role: &str) -> Result<PairingQrResponse, String> {
    if !matches!(role, "admin_doctor" | "doctor" | "receptionist") {
        return Err("Choose who will use the phone".into());
    }
    let clinic = clinic_identity(&*state.db.lock().map_err(|e| e.to_string())?);
    // A new computer takes over a phone's whole clinic, which only the admin's phone holds.
    let role = if clinic.is_some() { role } else { "admin_doctor" };
    let (clinic_id, clinic_name) = clinic.unwrap_or_default();
    // 127.0.0.1 would send the phone to itself.
    let host = local_ip_address::local_ip()
        .map(|ip| ip.to_string())
        .map_err(|_| "This computer is not connected to a network")?;
    let token = random_hex(16);
    let expires_at = now_ms() + PAIR_TTL_MS;
    {
        let mut offers = state.pair_tokens.lock().map_err(|e| e.to_string())?;
        // Only the code on screen works.
        offers.clear();
        offers.insert(token.clone(), PairOffer { role: role.into(), expires_at });
    }

    let payload = serde_json::json!({
        "v": PROTOCOL,
        "host": host,
        "port": port,
        "certSha256": state.cert_sha256,
        "pairToken": token,
        "clinicId": clinic_id,
        "clinicName": clinic_name,
        "expiresAt": expires_at,
    });
    let payload_json = payload.to_string();
    let qr = QrCode::new(payload_json.as_bytes()).map_err(|e| e.to_string())?;
    let svg_markup = qr
        .render::<svg::Color>()
        .min_dimensions(220, 220)
        .dark_color(svg::Color("#16201D"))
        .light_color(svg::Color("#FFFFFF"))
        .build();

    Ok(PairingQrResponse {
        payload_json,
        svg_markup,
        host,
        port,
        cert_sha256: state.cert_sha256.clone(),
        expires_at,
    })
}

fn check_versions(v: i64, schema: i64) -> Result<(), ApiError> {
    if v == PROTOCOL && schema == SCHEMA_VERSION {
        return Ok(());
    }
    Err(conflict("update_needed", format!("computer: protocol {PROTOCOL}, schema {SCHEMA_VERSION}; phone: {v}, {schema}")))
}

async fn handle_pair(State(state): State<SyncState>, Json(req): Json<PairRequest>) -> Result<Json<PairResponse>, ApiError> {
    let result = pair(&state, req);
    if let Ok(mut seen) = state.seen.lock() {
        seen.pair_at = now_ms();
        seen.pair_result = result.as_ref().map_or_else(|e| e.1, |_| "ok").into();
    }
    result
}

fn pair(state: &SyncState, req: PairRequest) -> Result<Json<PairResponse>, ApiError> {
    check_versions(req.v, req.schema_version)?;
    let mut offers = state.pair_tokens.lock().map_err(failed)?;
    let role = match offers.get(&req.pair_token) {
        Some(o) if o.expires_at >= now_ms() => o.role.clone(),
        _ => return Err(ApiError(StatusCode::UNAUTHORIZED, "bad_code", "pairing code invalid or expired".into())),
    };
    if req.device_id.is_empty() {
        return Err(ApiError(StatusCode::BAD_REQUEST, "failed", "no device id".into()));
    }

    let mut db = state.db.lock().map_err(failed)?;
    let tx = db.transaction().map_err(failed)?;
    match (clinic_identity(&tx), &req.clinic) {
        (None, None) => return Err(conflict("not_set_up", "neither device has a clinic yet")),
        (None, Some(theirs)) => {
            if role != "admin_doctor" {
                return Err(ApiError(StatusCode::FORBIDDEN, "bad_code", "a new computer needs the admin's phone".into()));
            }
            if theirs.id.is_empty() || theirs.audio_key.as_ref().is_some_and(|k| k.len() != 64 || hex::decode(k).is_err()) {
                return Err(ApiError(StatusCode::BAD_REQUEST, "failed", "the phone sent no usable clinic".into()));
            }
            // The clinic's rows follow in the first sync.
            set_meta(&tx, "clinic_id", &theirs.id).map_err(failed)?;
            set_meta(&tx, "clinic_name", &theirs.name).map_err(failed)?;
            if let Some(key) = &theirs.audio_key {
                set_meta(&tx, "audio_key", key).map_err(failed)?;
            }
        }
        (Some((ours, _)), Some(theirs)) => {
            // A phone that holds another audio key could not read this clinic's recordings, nor we its own.
            let key = meta_secret(&tx, "audio_key", 32).map_err(failed)?;
            if ours != theirs.id || theirs.audio_key.as_ref().is_some_and(|k| *k != key) {
                return Err(conflict("different_clinic", "the two devices hold different clinics"));
            }
        }
        // Only while it is being set up: a phone with nothing on it would get an admin's place.
        (Some(_), None) if !no_staff(&tx).map_err(failed)? => {}
        (Some(_), None) => return Err(conflict("not_set_up", "this computer waits for the admin's phone")),
    }

    let peer_token = random_hex(24);
    tx.execute(
        "INSERT INTO sync_peers (device_id, device_name, role, cert_sha256, token_hash, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (device_id) DO UPDATE SET device_name = excluded.device_name, role = excluded.role,
           cert_sha256 = excluded.cert_sha256, token_hash = excluded.token_hash, last_seen_at = excluded.last_seen_at, revoked_at = NULL",
        params![req.device_id, req.device_name, role, state.cert_sha256, sha256_hex(peer_token.as_bytes()), chrono::Utc::now().to_rfc3339()],
    )
    .map_err(failed)?;
    let (clinic_id, clinic_name) = clinic_identity(&tx).ok_or_else(|| failed("no clinic"))?;
    let audio_key = if is_clinical(&role) { Some(meta_secret(&tx, "audio_key", 32).map_err(failed)?) } else { None };
    let epoch = epoch(&tx)?;
    tx.commit().map_err(failed)?;
    offers.remove(&req.pair_token);
    Ok(Json(PairResponse { peer_token, role, clinic_id, clinic_name, audio_key, epoch }))
}

/// Deletes the files of recordings whose consent was withdrawn. The list survives a crash.
pub fn empty_audio_trash(db: &Connection, audio_dir: &Path) -> Result<(), String> {
    let shas = db
        .prepare("SELECT audio_sha256 FROM audio_trash")
        .and_then(|mut s| s.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>())
        .map_err(|e| e.to_string())?;
    for sha in shas.iter().filter(|s| is_sha(s)) {
        for name in [format!("{sha}.sima"), format!("{sha}.part")] {
            match std::fs::remove_file(audio_dir.join(name)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
                _ => {}
            }
        }
        db.execute("DELETE FROM audio_trash WHERE audio_sha256 = ?1", [sha]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn is_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

async fn handle_sync(peer: Peer, State(state): State<SyncState>, Json(req): Json<SyncRequest>) -> Result<Json<SyncResponse>, ApiError> {
    check_versions(req.v, req.schema_version)?;
    let now = now_ms();
    let mut db = state.db.lock().map_err(failed)?;
    // Dropped without a commit, it rolls back.
    let tx = db.transaction().map_err(failed)?;
    let epoch = epoch(&tx)?;
    if req.epoch != epoch {
        return Err(conflict("new_epoch", epoch));
    }
    let new = no_staff(&tx).map_err(failed)?;
    let mut rejected = apply_push(&tx, &req.changes, &peer.role, now);
    if new && !has_admin(&tx).map_err(failed)? {
        // Another doctor's phone: it holds the records but not the admin's PIN, so nobody could manage
        // this computer. Take nothing, and wait for the right phone.
        tx.rollback().map_err(failed)?;
        forget_clinic(&db).map_err(failed)?;
        if let Ok(mut seen) = state.seen.lock() {
            seen.pair_result = "no_admin_pin".into();
        }
        return Err(conflict("not_set_up", "a new computer needs the admin's phone"));
    }
    rejected.sort_by(|a, b| (&a.table, &a.id).cmp(&(&b.table, &b.id)));
    let (rows, cursor) = rows_since(&tx, req.cursor, &peer.role).map_err(failed)?;
    tx.execute("UPDATE sync_peers SET last_seen_at = ?1 WHERE device_id = ?2", params![chrono::Utc::now().to_rfc3339(), peer.device_id])
        .map_err(failed)?;
    tx.commit().map_err(failed)?;

    if let Err(e) = empty_audio_trash(&db, &state.audio_dir) {
        eprintln!("[similia] a deleted recording is still on disk, will try again: {e}");
    }
    let audio_wanted = if is_clinical(&peer.role) { missing_audio(&db, &state.audio_dir).map_err(failed)? } else { Vec::new() };
    Ok(Json(SyncResponse { epoch, cursor, server_time: now, rejected, rows, audio_wanted }))
}

fn missing_audio(db: &Connection, audio_dir: &Path) -> rusqlite::Result<Vec<String>> {
    let mut stmt = db.prepare("SELECT DISTINCT audio_sha256 FROM voice_recordings WHERE audio_sha256 <> '' AND status <> 'purged' AND deleted_at IS NULL ORDER BY hlc")?;
    let all = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(all.into_iter().filter(|sha| is_sha(sha) && !audio_dir.join(format!("{sha}.sima")).exists()).collect())
}

#[derive(Debug, Deserialize)]
struct Offset {
    offset: u64,
}

/// The size of a recording this device may move, from its row. No row, or a purged one: no audio.
fn audio_size(state: &SyncState, peer: &Peer, sha: &str) -> Result<u64, ApiError> {
    if !is_clinical(&peer.role) {
        return Err(ApiError(StatusCode::FORBIDDEN, "failed", "this device holds no audio".into()));
    }
    state
        .db
        .lock()
        .map_err(failed)?
        .query_row(
            "SELECT audio_size_bytes FROM voice_recordings WHERE audio_sha256 = ?1 AND status <> 'purged' LIMIT 1",
            [sha],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(failed)?
        .filter(|size| is_sha(sha) && *size > 0)
        .map(|size| size as u64)
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "failed", "no such recording".into()))
}

/// Takes the next piece of a recording and says how much has arrived. A piece that does not start
/// where the last one ended is ignored, so an empty one asks where to go on.
async fn handle_put_audio(
    peer: Peer,
    State(state): State<SyncState>,
    AxumPath(sha): AxumPath<String>,
    Query(Offset { offset }): Query<Offset>,
    body: Bytes,
) -> Result<Json<AudioProgress>, ApiError> {
    let size = audio_size(&state, &peer, &sha)?;
    let done = state.audio_dir.join(format!("{sha}.sima"));
    if done.exists() {
        return Ok(Json(AudioProgress { received: size, complete: true }));
    }
    std::fs::create_dir_all(&state.audio_dir).map_err(failed)?;
    let part = state.audio_dir.join(format!("{sha}.part"));
    let mut file = std::fs::OpenOptions::new().create(true).append(true).read(true).open(&part).map_err(failed)?;
    let mut received = file.metadata().map_err(failed)?.len();
    if offset == received && !body.is_empty() && received + body.len() as u64 <= size {
        file.write_all(&body).map_err(failed)?;
        received += body.len() as u64;
    }
    if received < size {
        return Ok(Json(AudioProgress { received, complete: false }));
    }
    file.sync_all().map_err(failed)?;
    file.seek(SeekFrom::Start(0)).map_err(failed)?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(failed)?;
    if hex::encode(hash.finalize()) != sha {
        std::fs::remove_file(&part).map_err(failed)?;
        return Err(ApiError(StatusCode::UNPROCESSABLE_ENTITY, "failed", "the recording arrived damaged; send it again".into()));
    }
    std::fs::rename(&part, &done).map_err(failed)?;
    Ok(Json(AudioProgress { received, complete: true }))
}

/// Up to AUDIO_CHUNK bytes from `offset`. The header x-audio-size has the full size.
async fn handle_get_audio(
    peer: Peer,
    State(state): State<SyncState>,
    AxumPath(sha): AxumPath<String>,
    Query(Offset { offset }): Query<Offset>,
) -> Result<Response, ApiError> {
    audio_size(&state, &peer, &sha)?;
    let mut file = std::fs::File::open(state.audio_dir.join(format!("{sha}.sima")))
        .map_err(|_| ApiError(StatusCode::NOT_FOUND, "failed", "the computer does not have this audio yet".into()))?;
    let size = file.metadata().map_err(failed)?.len();
    file.seek(SeekFrom::Start(offset)).map_err(failed)?;
    let mut piece = Vec::new();
    file.take(AUDIO_CHUNK as u64).read_to_end(&mut piece).map_err(failed)?;
    Ok(([("x-audio-size", size.to_string())], piece).into_response())
}

async fn handle_health() -> &'static str {
    "similia-hub-ok"
}

async fn note_request(State(state): State<SyncState>, req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    if let Ok(mut seen) = state.seen.lock() {
        seen.request_at = now_ms();
    }
    next.run(req).await
}

pub fn build_router(state: SyncState) -> Router {
    Router::new()
        .route("/health", get(handle_health))
        .route("/pair", post(handle_pair))
        .route("/sync/delta", post(handle_sync).layer(DefaultBodyLimit::max(MAX_SYNC_BYTES)))
        .route("/sync/audio/:sha", get(handle_get_audio).put(handle_put_audio).layer(DefaultBodyLimit::max(AUDIO_CHUNK)))
        .layer(axum::middleware::from_fn_with_state(state.clone(), note_request))
        .with_state(state)
}

/// Takes a bound socket, so a port already in use is known before anything is advertised.
pub async fn serve_tls(state: SyncState, cert_pem: Vec<u8>, key_pem: Vec<u8>, socket: TcpListener) -> Result<(), String> {
    let config = RustlsConfig::from_pem(cert_pem, key_pem)
        .await
        .map_err(|e| format!("TLS config failed: {e}"))?;
    socket.set_nonblocking(true).map_err(|e| e.to_string())?;
    axum_server::from_tcp_rustls(socket, config)
        .serve(build_router(state).into_make_service())
        .await
        .map_err(|e| format!("Sync server failed: {e}"))
}

pub fn bind(port: u16) -> Result<TcpListener, String> {
    TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).map_err(|e| format!("Port {port} cannot be used: {e}"))
}

/// Lets a paired phone find this computer again after its address changed. `cert` holds the start of
/// the certificate's fingerprint; the phone still checks the whole certificate when it connects.
pub fn advertise_mdns(cert_sha256: &str, port: u16) -> Result<(), String> {
    let id = &cert_sha256[..16];
    let service = mdns_sd::ServiceInfo::new(
        "_similia._tcp.local.",
        &format!("Similia-{id}"),
        &format!("similia-{id}.local."),
        "",
        port,
        &[("cert", id)][..],
    )
    // Without this the record carries no address at all.
    .map(mdns_sd::ServiceInfo::enable_addr_auto)
    .map_err(|e| e.to_string())?;
    mdns_sd::ServiceDaemon::new().and_then(|d| d.register(service)).map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "sync_tests.rs"]
mod tests;
