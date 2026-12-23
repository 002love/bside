//! A relay inside this process, so the demo can show a Jam without calling anybody.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;

use anyhow::{Context, Result};
use tokio::net::TcpListener;
use tokio::sync::watch;

use super::rooms::Parties;
use super::server::party_router;
use super::{keep_swept, until_true};
use crate::web::relay::limits::ClientIp;
use crate::web::relay::store::random_key;

/// The demo has one Jam at a time. The others are for those that were just ended.
const MAX_ROOMS: usize = 4;

/// Starts the relay on a free port that only this computer can reach. Returns its address.
pub async fn run_own_relay(mut shutdown: watch::Receiver<bool>) -> Result<String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .context("Failed to bind the demo's relay")?;
    let url = format!("http://{}", listener.local_addr()?);
    let parties = Arc::new(Parties::new(random_key(), MAX_ROOMS));
    let app = party_router(Arc::clone(&parties), ClientIp::default())
        .into_make_service_with_connect_info::<SocketAddr>();
    let cleanup = tokio::spawn(keep_swept(Arc::clone(&parties)));
    tokio::spawn(async move {
        let server = axum::serve(listener, app).with_graceful_shutdown(async move {
            until_true(&mut shutdown).await;
            parties.stop();
        });
        if let Err(err) = server.await {
            eprintln!("[error] the demo's relay stopped: {err:#}");
        }
        cleanup.abort();
    });
    Ok(url)
}
