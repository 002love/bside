//! Cards and parties for people whose bside has no public address.
//!
//! `bside relay` is a public server that keeps only the latest state each bside sent and draws the
//! README cards from it. It also lets the guests of a party reach the host, see [`party`]. It
//! shares the card renderer with the dashboard and nothing else: no Spotify session, no archive,
//! no dashboard routes.
//!
//! * [`wire`]: what a bside sends, how it is checked, and how it becomes a card again.
//! * [`store`]: one slot per bside, in SQLite.
//! * [`limits`]: whose request it is and how much they may do.
//! * [`covers`]: the only outgoing requests, album covers from Spotify's image hosts.
//! * [`server`]: the routes.
//! * [`client`]: the other end, which sends the owner's state from the dashboard process.
//! * [`party`]: everything about parties, both ends.

pub(in crate::web) mod client;
mod covers;
mod limits;
pub(crate) mod party;
mod server;
mod store;
#[cfg(test)]
mod tests;
mod wire;

pub use party::DEFAULT_MAX_ROOMS;
pub use server::{RelayConfig, run_relay};
pub use store::{Store, default_db_path};

/// Path of the cards on any relay. Card addresses stay in READMEs for years, so this must not
/// change, and it has no version.
const CARDS_PATH: &str = "/cards";

/// Path of what bside sends about its cards. People update bside when they like, so a relay keeps
/// answering old versions: a change that older ones would not understand gets a new number here.
const CARDS_API_PATH: &str = "/api/v1/cards";

/// Reads a response body, giving up as soon as it is longer than `max` bytes.
pub(crate) async fn read_capped(mut response: reqwest::Response, max: usize) -> Option<Vec<u8>> {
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
