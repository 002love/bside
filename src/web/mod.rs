mod api;
mod error;
mod guard;
mod live;
mod player_hub;
mod router;
mod server;
mod static_files;
#[cfg(test)]
mod tests;

pub use live::{AccountProfile, LiveFriendItem, LiveHub, LiveSnapshot};
pub use player_hub::PlayerHub;
pub use router::{build_router, build_router_with_cache, build_router_with_hubs};
pub use server::{EmbeddedServerHandle, UiConfig, run_server, start_embedded_server};

const MIN_POLL_INTERVAL_SECS: u64 = 10;
