mod app;
mod backup;
#[cfg(debug_assertions)]
mod bridge;
mod clinic;
mod crypto;
mod db;
mod hub;
mod merge;
mod restore;
mod sync_server;

use app::{App, Fail};
use serde_json::Value;
use std::{path::PathBuf, sync::Arc};
use sync_server::{advertise_mdns, bind, load_or_create_tls_cert, serve_tls, DEFAULT_SYNC_PORT};
use tauri::{http, menu::Menu, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// The one command the window has. Off the main thread: PINs, backups and restores take their time.
#[tauri::command(async)]
fn call(app: State<'_, Arc<App>>, name: String, args: Value) -> Result<Value, Fail> {
    app.call(&name, &args)
}

/// Longest piece of a recording sent at once.
const AUDIO_PIECE: u64 = 1 << 20;

/// Answers the player's requests for `recording://localhost/<id>`, a piece at a time.
fn recording(app: &App, id: &str, range: Option<&str>) -> http::Response<Vec<u8>> {
    let start = range
        .and_then(|r| r.strip_prefix("bytes="))
        .and_then(|r| r.split_once('-'))
        .map(|(from, to)| (from.parse::<u64>().unwrap_or(0), to.parse::<u64>().ok()));
    let (from, to) = start.unwrap_or((0, None));
    let most = to.map_or(AUDIO_PIECE, |to| (to + 1).saturating_sub(from).min(AUDIO_PIECE));
    let answer = http::Response::builder().header("content-type", "audio/wav").header("accept-ranges", "bytes").header("cache-control", "no-store");
    let built = match app.audio(id, from, most) {
        Ok((_, len)) if from >= len => answer.status(416).header("content-range", format!("bytes */{len}")).body(Vec::new()),
        Ok((piece, len)) => answer
            .status(206)
            .header("content-range", format!("bytes {from}-{}/{len}", from + piece.len() as u64 - 1))
            .body(piece),
        Err(e) => http::Response::builder().status(if e.code == "no_audio" { 404 } else { 403 }).body(Vec::new()),
    };
    built.unwrap_or_default()
}

/// The records, or why they cannot be opened.
fn open(handle: &tauri::AppHandle) -> Result<(App, Vec<u8>, Vec<u8>), String> {
    let normal = handle.path().app_data_dir().map_err(|e| e.to_string())?;
    let (data_dir, test) = match test_dir() {
        Some(dir) => (dir, true),
        None => (normal, false),
    };
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let run = || {
        let key = if test {
            test_key(&data_dir)?
        } else {
            let fresh = !data_dir.join("similia.db").exists() && !data_dir.join("restore-ready").exists();
            crypto::get_or_create_keychain_secret("com.similia.desktop", "sqlcipher_key_v1", 32, fresh)?
        };
        let books = handle.path().resource_dir().ok().map(|p| p.join("resources/books.db"));
        let books = books.and_then(|p| db::open_books_db(&p).map_err(|e| eprintln!("[similia] {e}")).ok());
        let (cert, tls_key, sha) = load_or_create_tls_cert(&data_dir.join("tls"))?;
        Ok((App::open(&data_dir, key, books, sha)?, cert, tls_key))
    };
    run().map_err(|e: String| format!("{e}\n\nYour records are in {}. Do not delete that folder.", data_dir.display()))
}

/// Development only: SIMILIA_TEST_DIR keeps invented patients away from the real records and keychain.
fn test_dir() -> Option<PathBuf> {
    if cfg!(debug_assertions) { std::env::var_os("SIMILIA_TEST_DIR").map(PathBuf::from) } else { None }
}

fn test_key(dir: &std::path::Path) -> Result<String, String> {
    let file = dir.join("test-key.txt");
    if let Ok(key) = std::fs::read_to_string(&file) {
        return Ok(key);
    }
    let key = crypto::random_hex(32);
    std::fs::write(file, &key).map_err(|e| e.to_string())?;
    Ok(key)
}

fn start_hub(app: &Arc<App>, cert: Vec<u8>, key: Vec<u8>) {
    let app = Arc::clone(app);
    tauri::async_runtime::spawn(async move {
        let run = async {
            let socket = bind(DEFAULT_SYNC_PORT)?;
            if let Err(e) = advertise_mdns(&app.sync.cert_sha256, DEFAULT_SYNC_PORT) {
                eprintln!("[similia] phones cannot find this computer by themselves: {e}");
            }
            serve_tls(app.sync.clone(), cert, key, socket).await
        };
        if let Err(e) = run.await {
            eprintln!("[similia] sync is off: {e}");
            if let Ok(mut error) = app.hub_error.lock() {
                *error = Some(e);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // axum-server brings no crypto of its own, so rustls is told to use ring.
    let _ = rustls::crypto::ring::default_provider().install_default();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("recording", |ctx, request, responder| {
            let app = ctx.app_handle().try_state::<Arc<App>>().map(|s| Arc::clone(&s));
            let id = request.uri().path().trim_start_matches('/').to_string();
            let range = request.headers().get("range").and_then(|r| r.to_str().ok()).map(str::to_string);
            std::thread::spawn(move || {
                responder.respond(app.map(|a| recording(&a, &id, range.as_deref())).unwrap_or_default());
            });
        })
        .setup(|tauri_app| {
            // The Mac needs its Edit menu for copy, paste and undo. On Windows it would only be a stray bar.
            #[cfg(target_os = "macos")]
            if let Ok(menu) = Menu::default(tauri_app.handle()) {
                let _ = tauri_app.set_menu(menu);
            }
            match open(tauri_app.handle()) {
                Ok((app, cert, key)) => {
                    let app = Arc::new(app);
                    start_hub(&app, cert, key);
                    #[cfg(debug_assertions)]
                    bridge::start(&app);
                    tauri_app.manage(app);
                    if let Some(win) = tauri_app.get_webview_window("main") {
                        let _ = win.show();
                    }
                }
                Err(e) => {
                    // Say what happened: returning the error from setup would only panic, unseen.
                    let handle = tauri_app.handle().clone();
                    tauri_app
                        .dialog()
                        .message(format!("Similia cannot open its records.\n\n{e}"))
                        .title("Similia")
                        .kind(MessageDialogKind::Error)
                        .show(move |_| handle.exit(1));
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![call])
        .run(tauri::generate_context!())
        .expect("error while running Similia desktop application");
}

#[cfg(test)]
#[path = "app_tests.rs"]
mod app_tests;
