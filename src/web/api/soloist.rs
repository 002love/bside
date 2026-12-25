//! HTTP & SSE endpoints for the built-in Spotify Soloist player.
//!
//! Mounted inside `app_routes()`, so these endpoints are always handled locally
//! by the desktop app (both in local mode and when showing a remote bside server).

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::StreamExt;
use futures_util::stream::{self, Stream};
use serde::{Deserialize, Serialize};
use tokio_stream::wrappers::BroadcastStream;

use super::SSE_KEEP_ALIVE_SECS;
use crate::soloist::audio_devices::AudioOutputDevice;
use crate::soloist::{
    SOLOIST_DASHBOARD_URL, SoloistManager, SoloistSettingsPatch, SoloistStateSnapshot,
};
use crate::web::error::{ApiError, internal_error};

type AppSoloist = State<Option<Arc<SoloistManager>>>;
type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

#[derive(Deserialize)]
pub(in crate::web) struct SaveKeyRequest {
    api_key: String,
    #[serde(default = "default_enable")]
    enable: bool,
}

fn default_enable() -> bool {
    true
}

#[derive(Serialize)]
pub(in crate::web) struct AudioDevicesResponse {
    devices: Vec<AudioOutputDevice>,
}

#[derive(Serialize)]
pub(in crate::web) struct OpenDashboardResponse {
    url: &'static str,
    opened: bool,
}

fn not_the_app() -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::NOT_FOUND,
        Json(ApiError {
            error: "The built-in player is only available in the desktop app.".to_string(),
            code: Some("not_the_app".to_string()),
            retry_after_secs: None,
        }),
    )
}

pub(in crate::web) async fn api_soloist_status(
    State(soloist): AppSoloist,
) -> ApiResult<SoloistStateSnapshot> {
    let Some(soloist) = soloist else {
        return Ok(Json(SoloistStateSnapshot::unavailable()));
    };
    Ok(Json(soloist.snapshot().await))
}

pub(in crate::web) async fn api_soloist_stream(
    State(soloist): AppSoloist,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    // Subscribe before taking the initial snapshot so no transition between the two is missed.
    let rx = soloist.as_ref().map(|s| s.subscribe());
    let initial = match &soloist {
        Some(s) => s.snapshot().await,
        None => SoloistStateSnapshot::unavailable(),
    };
    let initial_stream = stream::once(async move {
        let data = serde_json::to_string(&initial).unwrap_or_else(|_| "{}".to_string());
        Ok(Event::default().event("soloist").data(data))
    });

    let live_stream = match rx {
        Some(rx) => StreamExt::boxed(BroadcastStream::new(rx).filter_map(|item| {
            let out = item
                .ok()
                .and_then(|snap| serde_json::to_string(&snap).ok())
                .map(|data| Ok(Event::default().event("soloist").data(data)));
            std::future::ready(out)
        })),
        None => StreamExt::boxed(stream::pending()),
    };

    Sse::new(initial_stream.chain(live_stream)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}

pub(in crate::web) async fn api_soloist_devices(
    State(soloist): AppSoloist,
) -> ApiResult<AudioDevicesResponse> {
    let Some(soloist) = soloist else {
        return Ok(Json(AudioDevicesResponse {
            devices: Vec::new(),
        }));
    };
    let devices = tokio::task::spawn_blocking(move || soloist.list_audio_devices())
        .await
        .map_err(|err| internal_error(err.into()))?;
    Ok(Json(AudioDevicesResponse { devices }))
}

pub(in crate::web) async fn api_soloist_settings(
    State(soloist): AppSoloist,
    Json(patch): Json<SoloistSettingsPatch>,
) -> ApiResult<SoloistStateSnapshot> {
    let Some(soloist) = soloist else {
        return Err(not_the_app());
    };
    let snap = soloist
        .update_settings(patch)
        .await
        .map_err(internal_error)?;
    Ok(Json(snap))
}

pub(in crate::web) async fn api_soloist_save_key(
    State(soloist): AppSoloist,
    Json(req): Json<SaveKeyRequest>,
) -> ApiResult<SoloistStateSnapshot> {
    let Some(soloist) = soloist else {
        return Err(not_the_app());
    };
    let snap = soloist
        .save_key(req.api_key, req.enable)
        .await
        .map_err(|err| {
            (
                StatusCode::BAD_REQUEST,
                Json(ApiError {
                    error: err.to_string(),
                    code: Some("invalid_api_key".to_string()),
                    retry_after_secs: None,
                }),
            )
        })?;
    Ok(Json(snap))
}

pub(in crate::web) async fn api_soloist_remove_key(
    State(soloist): AppSoloist,
) -> ApiResult<SoloistStateSnapshot> {
    let Some(soloist) = soloist else {
        return Err(not_the_app());
    };
    let snap = soloist.remove_key().await.map_err(internal_error)?;
    Ok(Json(snap))
}

pub(in crate::web) async fn api_soloist_activate(
    State(soloist): AppSoloist,
) -> ApiResult<SoloistStateSnapshot> {
    let Some(soloist) = soloist else {
        return Err(not_the_app());
    };
    let snap = soloist.activate().await.map_err(internal_error)?;
    Ok(Json(snap))
}

pub(in crate::web) async fn api_soloist_repair(
    State(soloist): AppSoloist,
) -> ApiResult<SoloistStateSnapshot> {
    let Some(soloist) = soloist else {
        return Err(not_the_app());
    };
    let snap = soloist.re_pair().await.map_err(internal_error)?;
    Ok(Json(snap))
}

pub(in crate::web) async fn api_soloist_update(
    State(soloist): AppSoloist,
) -> ApiResult<SoloistStateSnapshot> {
    let Some(soloist) = soloist else {
        return Err(not_the_app());
    };
    let snap = soloist.check_update().await.map_err(internal_error)?;
    Ok(Json(snap))
}

pub(in crate::web) async fn api_soloist_open_dashboard(
    State(soloist): AppSoloist,
) -> ApiResult<OpenDashboardResponse> {
    let Some(soloist) = soloist else {
        return Err(not_the_app());
    };
    // Never spawn a browser on the demo server host; the frontend falls back to `window.open`.
    if soloist.is_demo() {
        return Ok(Json(OpenDashboardResponse {
            url: SOLOIST_DASHBOARD_URL,
            opened: false,
        }));
    }
    let opened = tokio::task::spawn_blocking(|| open::that(SOLOIST_DASHBOARD_URL).is_ok())
        .await
        .unwrap_or(false);
    Ok(Json(OpenDashboardResponse {
        url: SOLOIST_DASHBOARD_URL,
        opened,
    }))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::soloist::SoloistManager;
    use crate::web::{LiveHub, PlayerHub, RouterOptions, build_router_with_options};

    fn test_db() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bside-soloist-api-{}", rand::random::<u64>()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("history.db")
    }

    #[tokio::test]
    async fn soloist_routes_report_unavailable_outside_desktop() {
        let db = test_db();
        let live = Arc::new(LiveHub::new(15, true));
        let player = Arc::new(PlayerHub::new(true));
        let listen = Arc::new(crate::listen_along::ListenAlongManager::new(Arc::new(
            crate::web::player_hub::HubPlayerAdapter::new(Arc::clone(&player)),
        )));
        let app = build_router_with_options(
            db.clone(),
            db.parent().unwrap().join("cache"),
            live,
            player,
            listen,
            RouterOptions::default(),
        );

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/soloist")
                    .header("host", "127.0.0.1:8787")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body: serde_json::Value =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["available"], false);

        let put_res = app
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri("/api/soloist/settings")
                    .header("host", "127.0.0.1:8787")
                    .header("origin", "http://127.0.0.1:8787")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"quality":"lossless"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_res.status(), StatusCode::NOT_FOUND);
        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[tokio::test]
    async fn demo_soloist_updates_quality_and_validates_key() {
        let db = test_db();
        let live = Arc::new(LiveHub::new(15, true));
        let player = Arc::new(PlayerHub::new(true));
        let listen = Arc::new(crate::listen_along::ListenAlongManager::new(Arc::new(
            crate::web::player_hub::HubPlayerAdapter::new(Arc::clone(&player)),
        )));
        let soloist = SoloistManager::demo(db.clone());
        let app = build_router_with_options(
            db.clone(),
            db.parent().unwrap().join("cache"),
            live,
            player,
            listen,
            RouterOptions {
                soloist: Some(soloist),
                ..Default::default()
            },
        );

        let patch_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri("/api/soloist/settings")
                    .header("host", "127.0.0.1:8787")
                    .header("origin", "http://127.0.0.1:8787")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"quality":"very_high","exclusive":true}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(patch_res.status(), StatusCode::OK);
        let body: serde_json::Value =
            serde_json::from_slice(&patch_res.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(body["available"], true);
        assert_eq!(body["settings"]["quality"], "very_high");
        assert_eq!(body["settings"]["exclusive"], true);
        assert_eq!(body["playback"]["stream"]["label"], "Vorbis 320 kbps");

        // Invalid key containing whitespace is rejected with 400.
        let bad_key = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/soloist/key")
                    .header("host", "127.0.0.1:8787")
                    .header("origin", "http://127.0.0.1:8787")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"api_key":"not a valid key"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_key.status(), StatusCode::BAD_REQUEST);

        // Demo mode never spawns a browser on the server host.
        let open_dash = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/soloist/open-dashboard")
                    .header("host", "127.0.0.1:8787")
                    .header("origin", "http://127.0.0.1:8787")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(open_dash.status(), StatusCode::OK);
        let dash_body: serde_json::Value =
            serde_json::from_slice(&open_dash.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(dash_body["opened"], false);
        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }
}
