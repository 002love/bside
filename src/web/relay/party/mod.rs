//! Party queues for guests who cannot reach the host's bside.
//!
//! The host's bside opens a WebSocket to the relay and keeps it open for as long as the party is
//! on. The relay serves the guest page, hands on what guests do and shows them what the host sent
//! last.
//!
//! * [`wire`]: everything the two can say to each other.
//! * [`rooms`]: the parties that are on, in memory only.
//! * [`server`]: the routes, for the host and for the guests.
//! * [`host`]: the other end, which runs in the dashboard process of the host.
//! * [`member`]: a guest of a Jam who comes with a bside instead of a browser.
//! * [`clock`]: what a time on the relay means here.
//! * [`local`]: a relay of its own for the demo.

mod clock;
pub(in crate::web) mod host;
mod local;
pub(crate) mod member;
mod rooms;
mod server;
#[cfg(test)]
mod tests;
mod wire;

pub(crate) use wire::Control;

use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::watch;

pub(crate) use local::run_own_relay;
pub use rooms::DEFAULT_MAX_ROOMS;
pub(super) use rooms::Parties;
pub(super) use server::party_router;

/// Path of the guest page and everything it loads and calls. It has no version, because the page
/// comes from the same relay as the rest. `/party` is taken on the shared relay's host.
const GUEST_PATH: &str = "/p";

/// Path of what a host's bside connects to. People update bside when they like, so a relay keeps
/// answering old versions: a change that older ones would not understand gets a new number here.
const PARTY_API_PATH: &str = "/api/v1/party";

const CLEANUP_INTERVAL: Duration = Duration::from_secs(30);

/// Ends parties whose hosts are gone for good, all the time.
pub(super) async fn keep_swept(parties: Arc<Parties>) {
    let mut timer = tokio::time::interval(CLEANUP_INTERVAL);
    loop {
        timer.tick().await;
        parties.sweep(Instant::now());
    }
}

/// Waits for the flag, or until nobody can raise it anymore.
async fn until_true(flag: &mut watch::Receiver<bool>) {
    let _ = flag.wait_for(|is_raised| *is_raised).await;
}
