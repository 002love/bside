//! What the server tells an open page by itself.
//!
//! A browser opens no more than six connections to a server, for all tabs together, and an event
//! stream keeps its one for good. So a page has a single stream with everything in it. The others,
//! with one kind of news each, are for programs that only want that.

use std::convert::Infallible;
use std::time::Duration;

use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::{self, BoxStream, Stream, StreamExt};
use tokio::sync::broadcast;
use tokio_stream::wrappers::BroadcastStream;

use super::{SSE_KEEP_ALIVE_SECS, dj, jam, listen_along, live, party, player};
use crate::web::router::AppState;

pub(super) type Events = BoxStream<'static, Result<Event, Infallible>>;

/// What is true now, then every change. Whoever was too slow for one gets the next.
pub(super) fn now_and_changes<T: Clone + Send + 'static>(
    now: Event,
    changes: broadcast::Receiver<T>,
    to_event: impl Fn(&T) -> Event + Send + 'static,
) -> Events {
    let changes = BroadcastStream::new(changes)
        .filter_map(move |item| std::future::ready(item.ok().map(|item| Ok(to_event(&item)))));
    stream::once(std::future::ready(Ok(now))).chain(changes).boxed()
}

pub(super) fn answer(events: Events) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    Sse::new(events).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(SSE_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    )
}

pub(in crate::web) async fn api_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    answer(
        stream::select_all([
            live::events(&state).await,
            player::events(&state).await,
            player::sleep_timer_events(&state),
            listen_along::events(&state).await,
            party::host_events(&state).await,
            jam::events(&state),
            dj::events(&state).await,
        ])
        .boxed(),
    )
}
