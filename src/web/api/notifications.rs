use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::{Stream, StreamExt};
use serde::Serialize;
use tokio_stream::wrappers::BroadcastStream;

use super::SSE_KEEP_ALIVE_SECS;
use super::query::run_db;
use crate::notify::{
    LikedSyncStatus, NotificationHub, NotificationSettings, NotificationSettingsPatch, SETTINGS_KEY,
};
use crate::web::error::ApiError;
use crate::web::router::AppState;

#[derive(Debug, Serialize)]
pub(in crate::web) struct NotificationSettingsResponse {
    settings: NotificationSettings,
    delivery_available: bool,
    liked: LikedSyncStatus,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct TestNotificationResponse {
    delivered: bool,
}

fn notification_settings_response(hub: &NotificationHub) -> Json<NotificationSettingsResponse> {
    Json(NotificationSettingsResponse {
        settings: hub.settings(),
        delivery_available: hub.delivery_available(),
        liked: hub.liked_status(),
    })
}

pub(in crate::web) async fn api_notifications_settings(
    State(state): State<AppState>,
) -> Json<NotificationSettingsResponse> {
    notification_settings_response(&state.live.notifications())
}

pub(in crate::web) async fn api_notifications_update(
    State(state): State<AppState>,
    Json(patch): Json<NotificationSettingsPatch>,
) -> Result<Json<NotificationSettingsResponse>, (StatusCode, Json<ApiError>)> {
    let hub = state.live.notifications();
    let next = hub.settings().apply(patch);
    let to_store = next.clone();
    run_db(Arc::clone(&state.db_path), move |db| {
        db.set_setting_json(SETTINGS_KEY, &to_store)
    })
    .await?;
    hub.set_settings(next);
    Ok(notification_settings_response(&hub))
}

pub(in crate::web) async fn api_notifications_test(
    State(state): State<AppState>,
) -> Json<TestNotificationResponse> {
    Json(TestNotificationResponse {
        delivered: state.live.notifications().send_test(),
    })
}

pub(in crate::web) async fn api_notifications_liked_sync(
    State(state): State<AppState>,
) -> Json<NotificationSettingsResponse> {
    let hub = state.live.notifications();
    hub.request_liked_sync();
    notification_settings_response(&hub)
}

/// For a desktop app that shows this bside: every notification from now on. While it is open,
/// there is somebody to show them.
pub(in crate::web) async fn api_notifications_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let notifications = state.live.notifications().subscribe();
    let events = BroadcastStream::new(notifications).filter_map(|item| async move {
        let data = serde_json::to_string(&item.ok()?).ok()?;
        Some(Ok(Event::default().event("notification").data(data)))
    });
    Sse::new(events).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}
