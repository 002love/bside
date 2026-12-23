use std::convert::Infallible;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::{self, Stream, StreamExt};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;

use super::SSE_KEEP_ALIVE_SECS;
use crate::web::live::LiveSnapshot;
use crate::web::router::AppState;

fn snapshot_to_sse_event(snapshot: &LiveSnapshot) -> Event {
    let data = serde_json::to_string(snapshot).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("snapshot").data(data)
}

pub(in crate::web) async fn api_live(State(state): State<AppState>) -> Json<LiveSnapshot> {
    Json(state.live.snapshot().await)
}

pub(in crate::web) async fn api_live_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = std::result::Result<Event, Infallible>>> {
    let rx = state.live.subscribe();
    let history_rx = state.live.subscribe_history_added();
    let initial = state.live.snapshot().await;

    let initial_stream = stream::once(async move {
        Ok::<Event, Infallible>(snapshot_to_sse_event(&initial))
    });

    let updates_stream = BroadcastStream::new(rx).filter_map(|item| async move {
        match item {
            Ok(snapshot) => Some(Ok::<Event, Infallible>(snapshot_to_sse_event(&snapshot))),
            Err(BroadcastStreamRecvError::Lagged(_)) => None,
        }
    });

    // Missing one while several pages arrive is fine: the next one loads everything anew.
    let history_stream = BroadcastStream::new(history_rx).filter_map(|item| async move {
        item.ok()
            .map(|()| Ok::<Event, Infallible>(Event::default().event("history_added").data("{}")))
    });

    let stream = initial_stream.chain(stream::select(updates_stream, history_stream));

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}

pub(in crate::web) async fn api_live_refresh(State(state): State<AppState>) -> Json<LiveSnapshot> {
    Json(state.live.request_refresh().await)
}
