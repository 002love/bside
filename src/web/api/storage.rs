//! What bside keeps on this computer only to be faster: songs of the built-in player, and
//! pictures. History, sign-in and settings are never touched here.
//!
//! Mounted inside `app_routes()`, so the desktop app answers for its own computer also while it
//! shows a bside elsewhere.

use std::sync::Arc;

use anyhow::Context;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};

use crate::pictures::{LIMITS_MB, PictureStore, picture_url};
use crate::soloist::{CACHE_LIMITS_MB, SoloistManager, SoloistSettingsPatch};
use crate::web::error::{ApiError, internal_error};

type AppSoloist = State<Option<Arc<SoloistManager>>>;
type AppPictures = State<Arc<PictureStore>>;
type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

/// Long enough that a page does not ask twice, short enough that a cleared picture is soon gone.
const PICTURE_CACHE: &str = "private, max-age=86400";

#[derive(Debug, Serialize)]
pub(in crate::web) struct Kept {
    bytes: u64,
    limit_mb: u32,
    limits_mb: &'static [u32],
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct Storage {
    /// `null` where there is no built-in player.
    songs: Option<Kept>,
    pictures: Kept,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct StorageLimits {
    songs_mb: Option<u32>,
    pictures_mb: Option<u32>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::web) enum StorageKind {
    Songs,
    Pictures,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct StorageClear {
    what: StorageKind,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct PictureQuery {
    url: String,
}

async fn look(
    soloist: Option<Arc<SoloistManager>>,
    pictures: Arc<PictureStore>,
) -> anyhow::Result<Storage> {
    let songs = match soloist {
        Some(soloist) => {
            let state = soloist.snapshot().await;
            let bytes = soloist.cache_bytes().await;
            (state.has_key || bytes > 0).then_some(Kept {
                bytes,
                limit_mb: state.settings.cache_limit_mb,
                limits_mb: &CACHE_LIMITS_MB,
            })
        }
        None => None,
    };
    let limit_mb = pictures.limit_mb();
    let bytes = tokio::task::spawn_blocking(move || pictures.size()).await?;
    Ok(Storage {
        songs,
        pictures: Kept {
            bytes,
            limit_mb,
            limits_mb: &LIMITS_MB,
        },
    })
}

pub(in crate::web) async fn api_storage(
    State(soloist): AppSoloist,
    State(pictures): AppPictures,
) -> ApiResult<Storage> {
    look(soloist, pictures).await.map(Json).map_err(internal_error)
}

pub(in crate::web) async fn api_storage_limits(
    State(soloist): AppSoloist,
    State(pictures): AppPictures,
    Json(limits): Json<StorageLimits>,
) -> ApiResult<Storage> {
    let unknown = limits.songs_mb.is_some_and(|limit| !CACHE_LIMITS_MB.contains(&limit))
        || limits.pictures_mb.is_some_and(|limit| !LIMITS_MB.contains(&limit));
    if unknown {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(ApiError {
                error: "This limit cannot be chosen".to_string(),
                code: Some("unknown_limit".to_string()),
                retry_after_secs: None,
            }),
        ));
    }
    // To the end, also when the page goes away meanwhile.
    let changed = tokio::spawn(async move {
        if let (Some(limit), Some(soloist)) = (limits.songs_mb, &soloist) {
            let patch = SoloistSettingsPatch {
                cache_limit_mb: Some(limit),
                ..Default::default()
            };
            soloist.update_settings(patch).await?;
        }
        if let Some(limit) = limits.pictures_mb {
            let pictures = Arc::clone(&pictures);
            tokio::task::spawn_blocking(move || pictures.set_limit_mb(limit)).await??;
        }
        look(soloist, pictures).await
    });
    let storage = changed
        .await
        .context("The limit could not be saved")
        .and_then(|storage| storage)
        .map_err(internal_error)?;
    Ok(Json(storage))
}

pub(in crate::web) async fn api_storage_clear(
    State(soloist): AppSoloist,
    State(pictures): AppPictures,
    Json(clear): Json<StorageClear>,
) -> ApiResult<Storage> {
    // To the end: a player that was stopped for this has to start again.
    let cleared = tokio::spawn(async move {
        match clear.what {
            StorageKind::Songs => {
                if let Some(soloist) = &soloist {
                    soloist.clear_cache().await?;
                }
            }
            StorageKind::Pictures => {
                let pictures = Arc::clone(&pictures);
                tokio::task::spawn_blocking(move || pictures.clear()).await??;
            }
        }
        look(soloist, pictures).await
    });
    let storage = cleared
        .await
        .context("This could not be cleared")
        .and_then(|storage| storage)
        .map_err(internal_error)?;
    Ok(Json(storage))
}

/// A picture from the disk. One that is not there yet comes straight from Spotify, so that a page
/// never waits for bside, and is kept for the next time.
pub(in crate::web) async fn api_picture(
    State(pictures): AppPictures,
    Query(query): Query<PictureQuery>,
) -> Response {
    let Some(url) = picture_url(&query.url) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if let Some(picture) = pictures.get(&url).await {
        let headers = [
            (header::CONTENT_TYPE, HeaderValue::from_static(picture.kind)),
            (header::CACHE_CONTROL, HeaderValue::from_static(PICTURE_CACHE)),
            (
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
        ];
        return (headers, picture.bytes).into_response();
    }
    let Ok(location) = HeaderValue::from_str(url.as_str()) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    pictures.fetch(url);
    let headers: [(HeaderName, HeaderValue); 2] = [
        (header::LOCATION, location),
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
    ];
    (StatusCode::TEMPORARY_REDIRECT, headers).into_response()
}

#[cfg(test)]
mod tests {
    use axum::Router;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use super::*;
    use crate::db::Database;
    use crate::web::{
        LiveHub, PlayerHub, RouterOptions, build_router, build_router_with_options,
        player_hub::HubPlayerAdapter,
    };

    fn test_db(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bside-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("history.db");
        Database::open(&path).unwrap();
        path
    }

    async fn ask(app: &Router, method: &str, uri: &str, body: Option<Value>) -> Response {
        let body = body.map_or(Body::empty(), |body| Body::from(body.to_string()));
        app.clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(uri)
                    .header("host", "127.0.0.1:8787")
                    .header("origin", "http://127.0.0.1:8787")
                    .header("content-type", "application/json")
                    .body(body)
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    async fn json_of(response: Response) -> Value {
        assert_eq!(response.status(), StatusCode::OK);
        serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap()
    }

    #[tokio::test]
    async fn limits_are_chosen_and_both_stores_cleared_on_their_own() {
        let db = test_db("storage-demo");
        let player = Arc::new(PlayerHub::new(true));
        let listen = Arc::new(crate::listen_along::ListenAlongManager::new(Arc::new(
            HubPlayerAdapter::new(Arc::clone(&player)),
        )));
        let app = build_router_with_options(
            db.clone(),
            db.parent().unwrap().join("cache"),
            Arc::new(LiveHub::new(15, true)),
            player,
            listen,
            RouterOptions {
                soloist: Some(SoloistManager::demo(db.clone())),
                pictures: Some(PictureStore::demo(&db)),
                ..Default::default()
            },
        );

        let storage = json_of(ask(&app, "GET", "/api/storage", None).await).await;
        assert_eq!(storage["songs"]["limit_mb"], 512);
        assert!(storage["songs"]["bytes"].as_u64().unwrap() > 0);
        assert!(storage["pictures"]["bytes"].as_u64().unwrap() > 0);

        let limits = json!({"songs_mb": 2048, "pictures_mb": 512});
        let storage = json_of(ask(&app, "PATCH", "/api/storage", Some(limits)).await).await;
        assert_eq!(storage["songs"]["limit_mb"], 2048);
        assert_eq!(storage["pictures"]["limit_mb"], 512);

        let odd = json!({"songs_mb": 7});
        let refused = ask(&app, "PATCH", "/api/storage", Some(odd)).await;
        assert_eq!(refused.status(), StatusCode::BAD_REQUEST);

        let cover = "/api/picture?url=https%3A%2F%2Fi.scdn.co%2Fimage%2Fab67";
        let elsewhere = ask(&app, "GET", cover, None).await;
        assert_eq!(elsewhere.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(elsewhere.headers()["location"], "https://i.scdn.co/image/ab67");
        assert_eq!(elsewhere.headers()["cache-control"], "no-store");

        let songs = json!({"what": "songs"});
        let storage = json_of(ask(&app, "POST", "/api/storage/clear", Some(songs)).await).await;
        assert_eq!(storage["songs"]["bytes"], 0);
        assert!(storage["pictures"]["bytes"].as_u64().unwrap() > 0);
        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }

    #[tokio::test]
    async fn only_pictures_of_spotify_are_passed_on() {
        let db = test_db("storage-picture");
        let live = Arc::new(LiveHub::new(15, true));
        let app = build_router(db.clone(), live);

        let storage = json_of(ask(&app, "GET", "/api/storage", None).await).await;
        assert_eq!(storage["songs"], Value::Null);

        let elsewhere = "/api/picture?url=https%3A%2F%2Fexample.org%2Fa.jpg";
        let refused = ask(&app, "GET", elsewhere, None).await;
        assert_eq!(refused.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(db.parent().unwrap());
    }
}
