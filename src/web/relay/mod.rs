//! Cards for people whose bside has no public address.
//!
//! `bside relay` is a public server that keeps only the latest state each bside sent and draws the
//! README cards from it. It shares the card renderer with the dashboard and nothing else: no
//! Spotify session, no archive, no dashboard routes.
//!
//! * [`wire`]: what a bside sends, how it is checked, and how it becomes a card again.
//! * [`store`]: one slot per bside, in SQLite.
//! * [`limits`]: whose request it is and how often they may register.
//! * [`covers`]: the only outgoing requests, album covers from Spotify's image hosts.
//! * [`server`]: the routes.
//! * [`client`]: the other end, which sends the owner's state from the dashboard process.

pub(in crate::web) mod client;
mod covers;
mod limits;
mod server;
mod store;
#[cfg(test)]
mod tests;
mod wire;

pub use server::{RelayConfig, run_relay};
pub use store::{Store, default_db_path};

/// Path under which everything about cards lives, on any relay. Card URLs stay in READMEs for
/// years, so this must not change.
const CARDS_PATH: &str = "/cards";

/// Reads a response body, giving up as soon as it is longer than `max` bytes.
async fn read_capped(mut response: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    if response.content_length().is_some_and(|n| n > max as u64) {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > max {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}
