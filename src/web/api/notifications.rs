use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde::Serialize;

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
