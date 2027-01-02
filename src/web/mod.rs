mod api;
mod autostart;
mod discord;
pub mod embed;
mod error;
mod guard;
mod hotkeys;
mod live;
mod password;
mod play_order;
mod player_hub;
pub mod relay;
mod remote;
mod router;
mod server;
mod static_files;
#[cfg(test)]
mod tests;

pub use autostart::{Autostart, LoginItems};
pub use embed::{EMBED_SETTINGS_KEY, EmbedHub, EmbedSettings, LocalArtFuture, LocalArtResolver};
pub use guard::{AllowedHosts, ApiToken, ApiTokenSource, RequestGuard, normalize_allowed_host};
pub use hotkeys::{GlobalShortcutBackend, HotkeyAction, HotkeyBindings, HotkeyError, Hotkeys, HotkeysStatus};
pub use live::{AccountProfile, LiveFriendItem, LiveHub, LiveSnapshot};
pub use password::{DashboardPassword, reset_password};
pub use player_hub::PlayerHub;
pub use remote::ServerChoice;
pub use router::{
    RouterOptions, build_router, build_router_with_cache, build_router_with_hubs,
    build_router_with_options,
};
pub use server::{
    EmbeddedServerHandle, UiConfig, run_server, start_desktop_server,
    start_desktop_server_with_db, start_embedded_server,
};

// Reused by the synthetic `bside demo` backend, which drives the real hubs and router.
pub(crate) use api::jam::{JamCommands, player_commands_for_the_room};
pub(crate) use error::player_error_response;
pub(crate) use live::sort_live_friends;
pub(crate) use relay::read_capped;
pub(crate) use player_hub::{
    live_friend_to_observation, player_error_to_listen_along_error, player_snapshot_to_observation,
};
pub(crate) use server::{print_allowed_hosts, print_api_token_status, shutdown_signal};

const MIN_POLL_INTERVAL_SECS: u64 = 10;
