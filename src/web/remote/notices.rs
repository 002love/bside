//! Shows on this computer what the bside on the server has to tell.

use std::sync::Arc;
use std::time::Duration;

use axum::http::{StatusCode, header};
use reqwest::Response;
use tokio::sync::watch;

use super::proxy::Proxy;
use crate::notify::{Notification, NotificationHub};

const STREAM_PATH: &str = "/api/notifications/stream";
const FIRST_RETRY: Duration = Duration::from_secs(2);
const LAST_RETRY: Duration = Duration::from_secs(60);
const MAX_EVENT_BYTES: usize = 64 * 1024;

/// Hands on every notification of the server until `shutdown` turns `true`.
pub async fn pass_on_notices(
    proxy: Proxy,
    hub: Arc<NotificationHub>,
    mut shutdown: watch::Receiver<bool>,
) {
    let listen = async {
        let mut wait = FIRST_RETRY;
        let mut session_rx = proxy.choice().subscribe_session();
        loop {
            let _ = *session_rx.borrow_and_update();
            match proxy.get(STREAM_PATH).await {
                Ok(answer) if answer.status().is_success() => {
                    wait = FIRST_RETRY;
                    read_notices(answer, &hub).await;
                }
                Ok(answer) if answer.status() == StatusCode::UNAUTHORIZED => {
                    // Nothing to do before the person has entered the password.
                    let _ = tokio::time::timeout(LAST_RETRY, session_rx.changed()).await;
                    continue;
                }
                _ => {}
            }
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(LAST_RETRY);
        }
    };
    tokio::select! {
        () = listen => {}
        _ = shutdown.wait_for(|stopping| *stopping) => {}
    }
}

/// Reads an event stream until it ends.
async fn read_notices(mut answer: Response, hub: &NotificationHub) {
    let is_stream = answer
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|value| value.as_bytes().starts_with(b"text/event-stream"));
    if !is_stream {
        return;
    }
    let mut unread = Vec::new();
    while let Ok(Some(chunk)) = answer.chunk().await {
        unread.extend_from_slice(&chunk);
        while let Some(end) = unread.windows(2).position(|pair| pair == b"\n\n") {
            if let Some(notice) = parse_event(&unread[..end]) {
                hub.pass_on(notice);
            }
            unread.drain(..end + 2);
        }
        if unread.len() > MAX_EVENT_BYTES {
            return;
        }
    }
}

fn parse_event(event: &[u8]) -> Option<Notification> {
    let text = std::str::from_utf8(event).ok()?;
    let data = text.lines().find_map(|line| line.strip_prefix("data:"))?;
    serde_json::from_str(data.trim_start()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notify::NotificationKind;

    #[test]
    fn kinds_from_a_newer_server_are_shown_too() {
        let event = b"event: notification\ndata: {\"kind\":\"moon_landing\",\"title\":\"Ana\",\"body\":\"Song\"}";
        let notice = parse_event(event).expect("a notice");
        assert_eq!(notice.kind, NotificationKind::Other);
        assert_eq!((notice.title.as_str(), notice.body.as_str()), ("Ana", "Song"));
        assert!(parse_event(b": keep-alive").is_none());
    }
}
