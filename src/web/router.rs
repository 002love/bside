use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use axum::Router;
use axum::extract::{DefaultBodyLimit, FromRef};
use axum::routing::{get, patch, post};
use tokio::sync::{Mutex, RwLock, Semaphore, watch};
use tower_http::compression::CompressionLayer;

use super::api::auth::{
    PendingAuthFlow, api_auth_cancel, api_auth_complete, api_auth_login, api_auth_logout,
    api_auth_status,
};
use super::api::autostart::{api_autostart_change, api_autostart_status};
use super::api::dj::{
    api_dj, api_dj_ask, api_dj_clear, api_dj_ideas, api_dj_jump, api_dj_talks, api_dj_voice,
    api_dj_voices, api_mood_delete, api_mood_picture, api_mood_save,
};
use super::api::history_import::api_history_import;
use super::api::hotkeys::{api_hotkeys_recording, api_hotkeys_status, api_hotkeys_update};
use super::api::jam::{
    JamCommands, api_jam_clear_queue, api_jam_join, api_jam_leave, api_jam_look,
    api_jam_move_song, api_jam_play_queue_item, api_jam_queue, api_jam_rejoin,
    api_jam_remove_person, api_jam_remove_song, api_jam_search, api_jam_settings, api_jam_start,
    api_jam_state, api_jam_stream, load_jam_protocol, load_jam_protocol_from_db,
    player_commands_for_the_room,
};
use super::api::library::{
    api_album, api_artist, api_artist_releases, api_discovery, api_friends_songs, api_library,
    api_library_saved, api_playlist, api_podcasts,
    api_playlist_blend, api_playlist_songs, api_radio, api_search,
};
use super::api::library_edits::{
    api_add_songs, api_create_folder, api_create_playlist, api_delete_folder, api_delete_playlist,
    api_held, api_holding, api_keep, api_liked, api_move_entry, api_arrange_songs, api_move_song, api_pin, api_remove_song,
    api_mix_playlist, api_rename_folder, api_rename_playlist, api_save_songs, api_unpin,
};
use super::api::listen_along::{
    api_listen_along_resync, api_listen_along_settings, api_listen_along_start,
    api_listen_along_state, api_listen_along_stop, api_listen_along_stream,
};
use super::api::live::{api_live, api_live_refresh, api_live_stream};
use super::api::notifications::{
    api_notifications_liked_sync, api_notifications_settings, api_notifications_stream,
    api_notifications_test, api_notifications_update,
};
use super::api::party::{
    api_party_block_guest, api_party_dismiss_request, api_party_guest_control,
    api_party_guest_join, api_party_guest_lyrics, api_party_guest_queue, api_party_guest_room,
    api_party_guest_search, api_party_guest_stream, api_party_pause, api_party_regenerate,
    api_party_resume, api_party_settings, api_party_start, api_party_state, api_party_stop,
    api_party_stream, api_party_unblock_guest,
};
use super::api::password::{
    api_password_change, api_password_lock, api_password_status, api_password_unlock,
};
use super::api::player::{
    api_player_clock, api_player_devices, api_player_lyrics, api_player_mood, api_player_next, api_player_order, api_player_pause, api_player_play,
    api_player_previous, api_player_queue, api_player_queue_all, api_player_queue_clear,
    api_player_queue_move, api_player_queue_remove, api_player_repeat, api_player_resume,
    api_player_seek, api_player_shuffle, api_player_sleep_timer_cancel,
    api_player_sleep_timer_set, api_player_sleep_timer_state, api_player_state,
    api_player_stream, api_player_toggle, api_player_transfer, api_player_volume,
};
use super::api::query::ReadPool;
use super::api::server::{api_server_connect, api_server_disconnect, api_server_status};
use super::api::social::{api_social, api_social_network};
use super::api::soloist::{
    api_soloist_activate, api_soloist_devices, api_soloist_open_dashboard, api_soloist_pair_code,
    api_soloist_remove_key, api_soloist_repair, api_soloist_save_key, api_soloist_settings,
    api_soloist_status, api_soloist_update,
};
use super::api::stats::{
    api_changes, api_contexts, api_feed, api_friends, api_history, api_overlap, api_overlap_bridge,
    api_overview, api_profiles, api_public_profile, api_rebuild,
};
use super::api::storage::{api_picture, api_storage, api_storage_clear, api_storage_limits};
use super::api::stream::api_stream;
use super::api::update::{
    api_update_check, api_update_install, api_update_notes, api_update_settings,
    api_update_status,
};
use super::autostart::Autostart;
use super::embed::{
    EmbedHub, api_embeds_generate_token, api_embeds_revoke_token, api_embeds_settings,
    api_embeds_update, embed_now_playing_link, embed_now_playing_svg, embed_overlay_html,
    embed_player_stream, embed_stats_svg, preview_now_playing_svg, preview_overlay_html,
    preview_player_stream, preview_stats_svg,
};
use super::error::api_not_found;
use super::guard::{AllowedHosts, ApiToken, RequestGuard, local_request_guard};
use super::hotkeys::Hotkeys;
use super::live::{AccountProfile, LiveHub};
use super::password::DashboardPassword;
use super::player_hub::{HubPartyAdapter, HubPlayerAdapter, PlayerHub};
use super::relay;
use super::remote::ServerChoice;
use super::static_files::serve_static;
use crate::dj::{DjHub, DjSource, SpotifyDj};
use crate::jam::JamManager;
use crate::library::{LibraryHub, LibrarySource, SpotifySource};
use crate::listen_along::ListenAlongManager;
use crate::party::{PartyManager, PartyNetworkInfo};
use crate::pictures::PictureStore;
use crate::sleep_timer::SleepTimerManager;
use crate::soloist::SoloistManager;
use crate::update::UpdateHub;

#[derive(Clone)]
pub(super) struct AppState {
    pub(super) readers: Arc<ReadPool>,
    pub(super) db_path: Arc<PathBuf>,
    pub(super) cache_dir: Arc<PathBuf>,
    pub(super) live: Arc<LiveHub>,
    pub(super) player: Arc<PlayerHub>,
    pub(super) sleep_timer: Arc<SleepTimerManager>,
    pub(super) listen_along: Arc<ListenAlongManager>,
    pub(super) party: Arc<PartyManager>,
    pub(super) jam: Arc<JamManager>,
    pub(super) embeds: Arc<EmbedHub>,
    pub(super) updates: Arc<UpdateHub>,
    pub(super) server_choice: Option<Arc<ServerChoice>>,
    pub(super) autostart: Option<Arc<Autostart>>,
    pub(super) hotkeys: Option<Arc<Hotkeys>>,
    pub(super) soloist: Option<Arc<SoloistManager>>,
    pub(super) pictures: Arc<PictureStore>,
    pub(super) api_token: ApiToken,
    pub(super) password: Option<Arc<DashboardPassword>>,
    pub(super) account_profile: Arc<RwLock<Option<AccountProfile>>>,
    pub(super) auth_in_progress: Arc<AtomicBool>,
    pub(super) pending_auth: Arc<Mutex<Option<PendingAuthFlow>>>,
    pub(super) library: Arc<LibraryHub>,
    pub(super) dj: Arc<DjHub>,
    pub(super) history_import_lock: Arc<Semaphore>,
    pub(super) http: reqwest::Client,
}

impl FromRef<AppState> for Arc<UpdateHub> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.updates)
    }
}

impl FromRef<AppState> for Option<Arc<ServerChoice>> {
    fn from_ref(state: &AppState) -> Self {
        state.server_choice.clone()
    }
}

impl FromRef<AppState> for Option<Arc<Autostart>> {
    fn from_ref(state: &AppState) -> Self {
        state.autostart.clone()
    }
}

impl FromRef<AppState> for Option<Arc<Hotkeys>> {
    fn from_ref(state: &AppState) -> Self {
        state.hotkeys.clone()
    }
}

impl FromRef<AppState> for Option<Arc<SoloistManager>> {
    fn from_ref(state: &AppState) -> Self {
        state.soloist.clone()
    }
}

impl FromRef<AppState> for Arc<PictureStore> {
    fn from_ref(state: &AppState) -> Self {
        Arc::clone(&state.pictures)
    }
}

/// What the desktop app answers itself, whichever bside it shows.
pub(super) fn app_routes<S>() -> Router<S>
where
    S: Clone + Send + Sync + 'static,
    Arc<UpdateHub>: FromRef<S>,
    Option<Arc<ServerChoice>>: FromRef<S>,
    Option<Arc<Autostart>>: FromRef<S>,
    Option<Arc<Hotkeys>>: FromRef<S>,
    Option<Arc<SoloistManager>>: FromRef<S>,
    Arc<PictureStore>: FromRef<S>,
{
    Router::new()
        .route("/picture", get(api_picture))
        .route("/storage", get(api_storage).patch(api_storage_limits))
        .route("/storage/clear", post(api_storage_clear))
        .route(
            "/server",
            get(api_server_status)
                .put(api_server_connect)
                .delete(api_server_disconnect),
        )
        .route(
            "/autostart",
            get(api_autostart_status).put(api_autostart_change),
        )
        .route(
            "/hotkeys",
            get(api_hotkeys_status).put(api_hotkeys_update),
        )
        .route("/hotkeys/recording", post(api_hotkeys_recording))
        .route("/soloist", get(api_soloist_status))
        .route("/soloist/devices", get(api_soloist_devices))
        .route(
            "/soloist/settings",
            patch(api_soloist_settings).put(api_soloist_settings),
        )
        .route(
            "/soloist/key",
            post(api_soloist_save_key).delete(api_soloist_remove_key),
        )
        .route("/soloist/activate", post(api_soloist_activate))
        .route("/soloist/repair", post(api_soloist_repair))
        .route("/soloist/update", post(api_soloist_update))
        .route("/soloist/open-dashboard", post(api_soloist_open_dashboard))
        .route("/update", get(api_update_status))
        .route("/update/settings", patch(api_update_settings))
        .route("/update/check", post(api_update_check))
        .route("/update/install", post(api_update_install))
        .route("/update/notes", get(api_update_notes))
}

impl AppState {
    /// Parties use the addresses from the settings. Call this after those have changed.
    pub(super) async fn pass_addresses_to_party(&self) {
        let own_address = self.embeds.settings().public_base_url;
        self.party
            .set_addresses(self.room_relay(), own_address)
            .await;
    }

    /// The relay for the party or the Jam that is on.
    pub(super) fn room_relay(&self) -> Option<String> {
        match self.party.is_jam() {
            true => self.embeds.jam_relay_server(),
            false => self.embeds.relay_server(),
        }
    }
}

#[derive(Default)]
pub struct RouterOptions {
    pub allowed_hosts: AllowedHosts,
    pub api_token: Option<ApiToken>,
    pub embeds: Option<Arc<EmbedHub>>,
    pub party: Option<Arc<PartyManager>>,
    /// Has to be about the same party.
    pub jam: Option<Arc<JamManager>>,
    /// Optional custom sleep timer manager (e.g. wired to the demo player).
    pub sleep_timer: Option<Arc<SleepTimerManager>>,
    /// Without one, bside does not look for updates.
    pub updates: Option<Arc<UpdateHub>>,
    /// Lets the desktop app show the bside of a server instead. `None` for every other bside.
    pub server_choice: Option<Arc<ServerChoice>>,
    /// Lets the desktop app start with the computer. `None` for every other bside.
    pub autostart: Option<Arc<Autostart>>,
    /// System-wide keyboard shortcuts for the desktop app. `None` for every other bside.
    pub hotkeys: Option<Arc<Hotkeys>>,
    /// Built-in Spotify Soloist player for the desktop app (and demo simulation).
    pub soloist: Option<Arc<SoloistManager>>,
    /// Without one, the pictures are kept next to the database.
    pub pictures: Option<Arc<PictureStore>>,
    /// Lets people protect the dashboard with a password. `None` for the demo, where a visitor
    /// could lock out everyone else, and for the desktop app.
    pub password: Option<Arc<DashboardPassword>>,
    /// Where playlists, artists and search come from. Without one it is the connected Spotify
    /// account.
    pub library: Option<Arc<dyn LibrarySource>>,
    /// Who talks to the DJ. Without one it is the connected Spotify account.
    pub dj: Option<Arc<dyn DjSource>>,
    /// Starts the tasks that send cards to a relay, keep a party open there and look after a Jam,
    /// until this turns `true`.
    pub relay_until: Option<watch::Receiver<bool>>,
}

pub fn build_router(db_path: PathBuf, live: Arc<LiveHub>) -> Router {
    let cache_dir = db_path
        .parent()
        .map(|p| p.join("cache"))
        .unwrap_or_else(|| PathBuf::from("cache"));
    build_router_with_cache(db_path, cache_dir, live)
}

pub fn build_router_with_cache(db_path: PathBuf, cache_dir: PathBuf, live: Arc<LiveHub>) -> Router {
    let player = Arc::new(PlayerHub::new(live.is_offline()));
    let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
        Arc::clone(&player),
    ))));
    build_router_with_hubs(
        db_path,
        cache_dir,
        live,
        player,
        listen_along,
        AllowedHosts::default(),
    )
}

pub fn build_router_with_hubs(
    db_path: PathBuf,
    cache_dir: PathBuf,
    live: Arc<LiveHub>,
    player: Arc<PlayerHub>,
    listen_along: Arc<ListenAlongManager>,
    allowed_hosts: AllowedHosts,
) -> Router {
    build_router_with_options(
        db_path,
        cache_dir,
        live,
        player,
        listen_along,
        RouterOptions {
            allowed_hosts,
            ..Default::default()
        },
    )
}

pub fn build_router_with_options(
    db_path: PathBuf,
    cache_dir: PathBuf,
    live: Arc<LiveHub>,
    player: Arc<PlayerHub>,
    listen_along: Arc<ListenAlongManager>,
    options: RouterOptions,
) -> Router {
    let startup_db = crate::db::Database::open(&db_path).ok();
    build_router_with_options_and_db(
        db_path,
        cache_dir,
        live,
        player,
        listen_along,
        options,
        startup_db.as_ref(),
    )
}

pub(super) fn build_router_with_options_and_db(
    db_path: PathBuf,
    cache_dir: PathBuf,
    live: Arc<LiveHub>,
    player: Arc<PlayerHub>,
    listen_along: Arc<ListenAlongManager>,
    options: RouterOptions,
    startup_db: Option<&crate::db::Database>,
) -> Router {
    let embeds = options.embeds.unwrap_or_else(|| {
        Arc::new(match startup_db {
            Some(db) => EmbedHub::load_from_database(db),
            None => EmbedHub::load_from_db(&db_path),
        })
    });
    let api_token = options.api_token.unwrap_or_else(|| match startup_db {
        Some(db) => ApiToken::load_from_database(None, db),
        None => ApiToken::load_with_db(None, &db_path),
    });
    let party = options.party.unwrap_or_else(|| {
        Arc::new(PartyManager::new(
            Arc::new(HubPartyAdapter::new(Arc::clone(&player))),
            PartyNetworkInfo::default(),
        ))
    });
    let jam = options.jam.unwrap_or_else(|| {
        let adapter = HubPlayerAdapter::new(Arc::clone(&player));
        Arc::new(JamManager::new(Arc::clone(&party), Arc::new(adapter)))
    });
    jam.attach_player_hub(Arc::clone(&player));
    jam.set_preferred_protocol(match startup_db {
        Some(db) => load_jam_protocol_from_db(db),
        None => load_jam_protocol(&db_path),
    });
    let sleep_timer = options.sleep_timer.unwrap_or_else(|| {
        Arc::new(SleepTimerManager::new(Arc::new(HubPlayerAdapter::new(
            Arc::clone(&player),
        ))))
    });
    let request_guard = RequestGuard {
        allowed_hosts: options.allowed_hosts,
        api_token: api_token.clone(),
        embeds_enabled: embeds.enabled_flag(),
        party: Some(Arc::clone(&party)),
        password: options.password.clone(),
    };
    let library_source = options
        .library
        .unwrap_or_else(|| Arc::new(SpotifySource::new(Arc::clone(&player))));
    let library = Arc::new(LibraryHub::new(library_source, db_path.clone()));
    party.attach_library(Arc::clone(&library));
    let dj_source = options
        .dj
        .unwrap_or_else(|| Arc::new(SpotifyDj::new(Arc::clone(&player))));
    let dj = DjHub::new(dj_source, db_path.clone());
    let account_profile = live.account_profile_handle();
    let auth_in_progress = live.auth_in_progress_handle();
    let pictures = options.pictures.unwrap_or_else(|| match startup_db {
        Some(db) => PictureStore::beside_with_db(db, &db_path),
        None => PictureStore::beside(&db_path),
    });
    let http = reqwest::Client::builder()
        .user_agent(format!("bside/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let readers = Arc::new(if startup_db.is_some() {
        ReadPool::new_initialized(&db_path)
    } else {
        ReadPool::new(&db_path)
    });
    let state = AppState {
        readers,
        db_path: Arc::new(db_path),
        cache_dir: Arc::new(cache_dir),
        live,
        player,
        sleep_timer,
        listen_along,
        party,
        jam,
        embeds,
        updates: options
            .updates
            .unwrap_or_else(|| Arc::new(UpdateHub::disabled())),
        server_choice: options.server_choice,
        autostart: options.autostart,
        hotkeys: options.hotkeys,
        soloist: options.soloist,
        pictures,
        api_token,
        password: options.password,
        account_profile,
        auth_in_progress,
        pending_auth: Arc::new(Mutex::new(None)),
        library,
        dj: Arc::new(dj),
        history_import_lock: Arc::new(Semaphore::new(1)),
        http,
    };
    let discord = super::discord::routes_with_db(&state, startup_db, options.relay_until.clone());
    if let Some(shutdown) = options.relay_until {
        tokio::spawn(relay::client::publish(state.clone(), shutdown.clone()));
        tokio::spawn(relay::party::host::keep_open(
            state.clone(),
            shutdown.clone(),
        ));
        let player = &state.player;
        let jam = Arc::clone(&state.jam);
        let (changes, confirmed) = (player.subscribe(), player.subscribe_confirmed());
        tokio::spawn(jam.look_after(changes, confirmed, shutdown.clone()));
        let dj = Arc::clone(&state.dj);
        tokio::spawn(dj.listen(shutdown));
    }
    let jam_commands = JamCommands {
        jam: Arc::clone(&state.jam),
        player: Arc::clone(&state.player),
    };

    let api_router = Router::new()
        .route("/overview", get(api_overview))
        .route("/friends", get(api_friends))
        .route("/friends/songs", get(api_friends_songs))
        .route("/feed", get(api_feed))
        .route("/history", get(api_history))
        .route(
            "/history/import",
            post(api_history_import).layer(DefaultBodyLimit::max(
                crate::extended_history::MAX_REQUEST_BODY_BYTES,
            )),
        )
        .route("/contexts", get(api_contexts))
        .route("/rebuild", get(api_rebuild))
        .route("/overlap", get(api_overlap))
        .route("/overlap/bridge", get(api_overlap_bridge))
        .route("/profiles", get(api_profiles))
        .route("/profiles/public", get(api_public_profile))
        .route("/changes", get(api_changes))
        .route("/social", get(api_social))
        .route("/social/network", get(api_social_network))
        .route("/library", get(api_library))
        .route("/library/saved", get(api_library_saved))
        .route("/discovery", get(api_discovery))
        .route("/library/podcasts", get(api_podcasts))
        .route("/library/liked", get(api_liked).post(api_save_songs))
        .route("/library/held", get(api_held))
        .route("/library/keep", post(api_keep))
        .route("/library/holding", get(api_holding))
        .route("/library/folders/create", post(api_create_folder))
        .route("/library/folders/rename", post(api_rename_folder))
        .route("/library/folders/delete", post(api_delete_folder))
        .route("/library/move", post(api_move_entry))
        .route("/library/pin", post(api_pin))
        .route("/library/unpin", post(api_unpin))
        .route("/playlist", get(api_playlist))
        .route("/radio", get(api_radio))
        .route("/playlist/blend", get(api_playlist_blend))
        .route("/playlist/create", post(api_create_playlist))
        .route("/playlist/rename", post(api_rename_playlist))
        .route("/playlist/mix", post(api_mix_playlist))
        .route("/playlist/delete", post(api_delete_playlist))
        .route("/playlist/songs", get(api_playlist_songs))
        .route("/playlist/songs/add", post(api_add_songs))
        .route("/playlist/songs/remove", post(api_remove_song))
        .route("/playlist/songs/move", post(api_move_song))
        .route("/playlist/songs/arrange", post(api_arrange_songs))
        .route("/dj", get(api_dj))
        .route("/dj/ideas", get(api_dj_ideas))
        .route("/dj/ask", post(api_dj_ask))
        .route("/dj/clear", post(api_dj_clear))
        .route("/dj/jump", post(api_dj_jump))
        .route("/dj/voices", get(api_dj_voices))
        .route("/dj/voice", post(api_dj_voice))
        .route("/dj/talks", post(api_dj_talks))
        .route("/dj/moods/save", post(api_mood_save))
        .route("/dj/moods/delete", post(api_mood_delete))
        .route("/dj/moods/picture/{id}", get(api_mood_picture))
        .route("/artist", get(api_artist))
        .route("/artist/releases", get(api_artist_releases))
        .route("/album", get(api_album))
        .route("/search", get(api_search))
        .route("/stream", get(api_stream))
        .route("/live", get(api_live))
        .route("/live/stream", get(api_live_stream))
        .route("/live/refresh", post(api_live_refresh))
        .route("/auth/status", get(api_auth_status))
        .route("/auth/login", post(api_auth_login))
        .route("/auth/complete", post(api_auth_complete))
        .route("/auth/cancel", post(api_auth_cancel))
        .route("/auth/logout", post(api_auth_logout))
        .route(
            "/password",
            get(api_password_status).put(api_password_change),
        )
        .route("/password/unlock", post(api_password_unlock))
        .route("/password/lock", post(api_password_lock))
        .route("/player", get(api_player_state))
        .route("/player/stream", get(api_player_stream))
        .route("/player/clock", get(api_player_clock))
        .route("/player/devices", get(api_player_devices))
        .route("/player/lyrics", get(api_player_lyrics))
        .route("/player/mood", get(api_player_mood))
        .route("/player/play", post(api_player_play))
        .route("/player/order", post(api_player_order))
        .route("/player/pause", post(api_player_pause))
        .route("/player/resume", post(api_player_resume))
        .route("/player/toggle", post(api_player_toggle))
        .route("/player/next", post(api_player_next))
        .route("/player/previous", post(api_player_previous))
        .route("/player/seek", post(api_player_seek))
        .route("/player/volume", post(api_player_volume))
        .route("/player/shuffle", post(api_player_shuffle))
        .route("/player/repeat", post(api_player_repeat))
        .route("/player/queue", post(api_player_queue))
        .route("/player/queue/all", post(api_player_queue_all))
        .route("/player/queue/clear", post(api_player_queue_clear))
        .route("/player/queue/move", post(api_player_queue_move))
        .route("/player/queue/remove", post(api_player_queue_remove))
        .route("/player/transfer", post(api_player_transfer))
        .route(
            "/player/sleep-timer",
            get(api_player_sleep_timer_state)
                .post(api_player_sleep_timer_set)
                .delete(api_player_sleep_timer_cancel),
        )
        .route("/listen-along", get(api_listen_along_state))
        .route("/listen-along/stream", get(api_listen_along_stream))
        .route("/listen-along/start", post(api_listen_along_start))
        .route("/listen-along/stop", post(api_listen_along_stop))
        .route("/listen-along/resync", post(api_listen_along_resync))
        .route(
            "/listen-along/settings",
            patch(api_listen_along_settings).post(api_listen_along_settings),
        )
        .route(
            "/notifications/settings",
            get(api_notifications_settings).put(api_notifications_update),
        )
        .route("/notifications/stream", get(api_notifications_stream))
        .route("/notifications/test", post(api_notifications_test))
        .route("/notifications/liked/sync", post(api_notifications_liked_sync))
        .route("/jam", get(api_jam_state))
        .route("/jam/stream", get(api_jam_stream))
        .route("/jam/start", post(api_jam_start))
        .route("/jam/look", post(api_jam_look))
        .route("/jam/join", post(api_jam_join))
        .route("/jam/leave", post(api_jam_leave))
        .route("/jam/rejoin", post(api_jam_rejoin))
        .route("/jam/settings", post(api_jam_settings))
        .route("/jam/people/remove", post(api_jam_remove_person))
        .route("/jam/queue", post(api_jam_queue))
        .route("/jam/queue/play", post(api_jam_play_queue_item))
        .route("/jam/queue/move", post(api_jam_move_song))
        .route("/jam/queue/remove", post(api_jam_remove_song))
        .route("/jam/queue/clear", post(api_jam_clear_queue))
        .route("/jam/search", get(api_jam_search))
        .route("/party", get(api_party_state))
        .route("/party/stream", get(api_party_stream))
        .route("/party/start", post(api_party_start))
        .route("/party/stop", post(api_party_stop))
        .route("/party/pause", post(api_party_pause))
        .route("/party/resume", post(api_party_resume))
        .route("/party/regenerate", post(api_party_regenerate))
        .route(
            "/party/settings",
            patch(api_party_settings).post(api_party_settings),
        )
        .route("/party/guests/block", post(api_party_block_guest))
        .route("/party/guests/unblock", post(api_party_unblock_guest))
        .route("/party/requests/dismiss", post(api_party_dismiss_request))
        .route("/party/room/{code}", get(api_party_guest_room))
        .route("/party/room/{code}/stream", get(api_party_guest_stream))
        .route("/party/room/{code}/join", post(api_party_guest_join))
        .route("/party/room/{code}/search", get(api_party_guest_search))
        .route("/party/room/{code}/lyrics", get(api_party_guest_lyrics))
        .route("/party/room/{code}/queue", post(api_party_guest_queue))
        .route("/party/room/{code}/control", post(api_party_guest_control))
        .route(
            "/embeds/settings",
            get(api_embeds_settings).put(api_embeds_update),
        )
        .route(
            "/embeds/api-token",
            post(api_embeds_generate_token).delete(api_embeds_revoke_token),
        )
        .route(
            "/embeds/preview/now-playing.svg",
            get(preview_now_playing_svg),
        )
        .route("/embeds/preview/stats.svg", get(preview_stats_svg))
        .route("/embeds/preview/overlay", get(preview_overlay_html))
        .route("/embeds/preview/stream", get(preview_player_stream))
        .route("/soloist/pair-code", post(api_soloist_pair_code))
        .merge(discord)
        .merge(app_routes())
        .fallback(api_not_found)
        .layer(axum::middleware::from_fn_with_state(
            jam_commands,
            player_commands_for_the_room,
        ));

    let embed_router = Router::new()
        .route("/now-playing.svg", get(embed_now_playing_svg))
        .route("/now-playing", get(embed_now_playing_link))
        .route("/stats.svg", get(embed_stats_svg))
        .route("/overlay", get(embed_overlay_html))
        .route("/stream", get(embed_player_stream))
        .fallback(api_not_found);

    // Event streams and pictures are left alone by the default predicate.
    Router::new()
        .nest("/api", api_router)
        .fallback(serve_static)
        .layer(CompressionLayer::new())
        .nest("/embed", embed_router)
        .layer(axum::middleware::from_fn_with_state(
            request_guard,
            local_request_guard,
        ))
        .with_state(state)
}
