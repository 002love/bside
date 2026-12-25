use std::convert::Infallible;

use axum::Json;
use axum::extract::State;
use axum::response::sse::{Event, Sse};
use futures_util::stream::{self, Stream, StreamExt};
use tokio_stream::wrappers::BroadcastStream;

use super::stream::{Events, answer, now_and_changes};
use crate::web::live::LiveSnapshot;
use crate::web::router::AppState;

fn snapshot_to_sse_event(snapshot: &LiveSnapshot) -> Event {
    let data = serde_json::to_string(snapshot).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("snapshot").data(data)
}

pub(in crate::web) async fn api_live(State(state): State<AppState>) -> Json<LiveSnapshot> {
    Json(state.live.snapshot().await)
}

pub(super) async fn events(state: &AppState) -> Events {
    let changes = state.live.subscribe();
    let history_rx = state.live.subscribe_history_added();
    let now = snapshot_to_sse_event(&state.live.snapshot().await);
    // Missing one while several pages arrive is fine: the next one loads everything anew.
    let history = BroadcastStream::new(history_rx).filter_map(|item| async move {
        item.ok()
            .map(|()| Ok(Event::default().event("history_added").data("{}")))
    });
    stream::select(now_and_changes(now, changes, snapshot_to_sse_event), history).boxed()
}

pub(in crate::web) async fn api_live_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    answer(events(&state).await)
}

pub(in crate::web) async fn api_live_refresh(State(state): State<AppState>) -> Json<LiveSnapshot> {
    Json(state.live.request_refresh().await)
}
