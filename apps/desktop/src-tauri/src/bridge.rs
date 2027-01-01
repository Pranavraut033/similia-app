//! Development builds only: with SIMILIA_TEST_DIR and SIMILIA_TEST_PORT set, a browser on this computer
//! can show the same screens and reach the same commands, so they can be tried without the window.
//! It is not in a release build, and it never opens the real records.
use crate::{app::App, recording};
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::Value;
use std::sync::Arc;

const PAGE: &str = "http://localhost:1420";

pub fn start(app: &Arc<App>) {
    let port = std::env::var("SIMILIA_TEST_PORT").ok().and_then(|p| p.parse::<u16>().ok());
    let (Some(port), Some(_)) = (port, std::env::var_os("SIMILIA_TEST_DIR")) else { return };
    let router = Router::new().route("/call/:name", post(call)).route("/recording/:id", get(play)).with_state(Arc::clone(app));
    tauri::async_runtime::spawn(async move {
        let Ok(socket) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await else { return };
        println!("[similia] TEST BRIDGE on 127.0.0.1:{port}");
        let _ = axum::serve(socket, router).await;
    });
}

// text/plain keeps it a simple request, so the browser asks no permission first. Other pages are refused.
async fn call(State(app): State<Arc<App>>, Path(name): Path<String>, headers: HeaderMap, body: String) -> Response {
    if headers.get("origin").is_none_or(|o| o != PAGE) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let args: Value = serde_json::from_str(&body).unwrap_or_default();
    let done = tokio::task::spawn_blocking(move || app.call(&name, &args)).await;
    let answer = match done {
        Ok(Ok(v)) => (StatusCode::OK, Json(v)).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(e)).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    ([("access-control-allow-origin", PAGE)], answer).into_response()
}

async fn play(State(app): State<Arc<App>>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    let range = headers.get("range").and_then(|r| r.to_str().ok()).map(str::to_string);
    let answer = tokio::task::spawn_blocking(move || recording(&app, &id, range.as_deref())).await.unwrap_or_default();
    answer.map(axum::body::Body::from)
}
