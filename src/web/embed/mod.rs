mod knit_font;
pub(in crate::web) mod link;
mod native;
pub mod overlay;
pub mod palette;
pub mod scarf;
pub mod stats;
pub mod svg;

use std::collections::HashMap;
use std::convert::Infallible;
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use chrono::{Local, Utc};
use futures_util::future::join_all;
use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;
use url::Url;

use crate::db::{Database, ListenActivity, ListenRecord};
use crate::spotify::PlayerSnapshot;
use crate::web::api::query::run_db;
use crate::web::error::ApiError;
use crate::web::guard::{ApiTokenSource, generate_api_token};
use crate::web::relay::client::{DEFAULT_RELAY_URL, RelayLink, RelayStatus, relay_base_url};
use crate::web::router::AppState;

use overlay::{EmbedOverlayEvent, OverlayRenderOptions, render_overlay_html};
use palette::{
    Swatch, accent_from_seed, default_accent_hex, extract_accent_from_svg, read_cover,
    sanitize_hex_color, tune_accent_for_theme,
};
use scarf::KnittedCover;
use stats::{StatsCard, StatsLayout, StatsMetric, StatsView};
use svg::{
    EmbedStyle, EmbedTheme, NowPlayingCard, NowPlayingRenderOptions, NowPlayingState,
    StatsRenderOptions, render_now_playing_svg, render_stats_svg,
};

/// `app_settings` key holding [`EmbedSettings`].
pub const EMBED_SETTINGS_KEY: &str = "embeds";
/// `app_settings` key holding an optional settings-managed Bearer API token.
pub const API_TOKEN_SETTINGS_KEY: &str = "api_token";

pub const EMBED_SVG_CONTENT_TYPE: &str = "image/svg+xml; charset=utf-8";
pub const EMBED_SVG_CACHE_CONTROL: &str = "no-cache, max-age=0, s-maxage=30";
const EMBED_SVG_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

const COVER_CACHE_MAX_ENTRIES: usize = 32;
const COVER_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_COVER_BYTES: usize = 1_500_000;
const ALLOWED_STATS_DAYS: [i64; 3] = [7, 30, 90];
pub(in crate::web) const DEFAULT_STATS_DAYS: i64 = 30;
const EMBED_STREAM_KEEP_ALIVE_SECS: u64 = 15;

pub type LocalArtFuture<'a> = Pin<Box<dyn Future<Output = Option<(Bytes, &'static str)>> + Send + 'a>>;

/// Optional hook for resolving same-origin cover paths (such as `bside demo`'s `/demo-art/...`)
/// in-process without needing an HTTP loopback fetch.
pub trait LocalArtResolver: Send + Sync {
    fn resolve<'a>(&'a self, path: &'a str) -> LocalArtFuture<'a>;
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct EmbedSettings {
    /// Opt-in master switch. Disabled (`false`) by default for privacy.
    pub enabled: bool,
    pub show_now_playing: bool,
    pub show_stats: bool,
    pub show_overlay: bool,
    pub default_theme: EmbedTheme,
    pub default_stats_days: i64,
    /// Where this bside can be reached from outside, as its owner says. Parties can use it too.
    /// It only goes into links and never opens the dashboard to the name in it.
    pub public_base_url: Option<String>,
    /// Sends the cards to a relay, for a bside that GitHub cannot reach. Independent of `enabled`,
    /// which opens `/embed/*` on this server.
    pub relay_enabled: bool,
    /// Replaces [`DEFAULT_RELAY_URL`], also for parties.
    pub relay_url: Option<String>,
}

impl Default for EmbedSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            show_now_playing: true,
            show_stats: true,
            show_overlay: true,
            default_theme: EmbedTheme::Dark,
            default_stats_days: DEFAULT_STATS_DAYS,
            public_base_url: None,
            relay_enabled: false,
            relay_url: None,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct EmbedSettingsPatch {
    pub enabled: Option<bool>,
    pub show_now_playing: Option<bool>,
    pub show_stats: Option<bool>,
    pub show_overlay: Option<bool>,
    pub default_theme: Option<EmbedTheme>,
    pub default_stats_days: Option<i64>,
    /// `Some(None)` clears `public_base_url`; `Some(Some(url))` sets it; `None` leaves it unchanged.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub public_base_url: Option<Option<String>>,
    pub relay_enabled: Option<bool>,
    /// Like `public_base_url`.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub relay_url: Option<Option<String>>,
}

fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<String>::deserialize(deserializer)?))
}

/// Cleans up the address the owner gave this bside.
fn own_base_url(raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;
    let accepted = matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    accepted.then(|| url.as_str().trim_end_matches('/').to_string())
}

impl EmbedSettings {
    pub fn normalized(mut self) -> Self {
        self.default_stats_days = if self.default_stats_days <= 0 {
            DEFAULT_STATS_DAYS
        } else {
            nearest_stats_days(self.default_stats_days)
        };
        self.public_base_url = self.public_base_url.and_then(|u| own_base_url(&u));
        self.relay_url = self.relay_url.and_then(|u| relay_base_url(&u));
        self
    }

    pub fn apply(&self, patch: EmbedSettingsPatch) -> Self {
        Self {
            enabled: patch.enabled.unwrap_or(self.enabled),
            show_now_playing: patch.show_now_playing.unwrap_or(self.show_now_playing),
            show_stats: patch.show_stats.unwrap_or(self.show_stats),
            show_overlay: patch.show_overlay.unwrap_or(self.show_overlay),
            default_theme: patch.default_theme.unwrap_or(self.default_theme),
            default_stats_days: patch.default_stats_days.unwrap_or(self.default_stats_days),
            public_base_url: match patch.public_base_url {
                Some(next) => next,
                None => self.public_base_url.clone(),
            },
            relay_enabled: patch.relay_enabled.unwrap_or(self.relay_enabled),
            relay_url: patch.relay_url.unwrap_or_else(|| self.relay_url.clone()),
        }
        .normalized()
    }
}

/// A downloaded cover with everything the cards and the overlay draw from it.
#[derive(Debug)]
pub struct Cover {
    pub data_uri: String,
    /// Small copy for the SVG cards. The full cover would make a README image needlessly heavy.
    pub thumbnail_data_uri: Option<String>,
    pub knitted: Option<KnittedCover>,
    pub palette: Vec<Swatch>,
    pub accent_hex: String,
}

impl Cover {
    fn new(bytes: &[u8], mime: &str) -> Self {
        let data_uri = format!("data:{mime};base64,{}", encode_base64(bytes));
        if let Some(colors) = read_cover(bytes) {
            let thumbnail = encode_base64(&colors.thumbnail_jpeg);
            return Self {
                data_uri,
                thumbnail_data_uri: Some(format!("data:image/jpeg;base64,{thumbnail}")),
                knitted: Some(colors.knitted),
                palette: colors.palette,
                accent_hex: colors.accent_hex,
            };
        }

        // Generated demo art is SVG: small enough to embed as is, and its colours are in the source.
        let svg_accent = (mime == "image/svg+xml")
            .then(|| std::str::from_utf8(bytes).ok().and_then(extract_accent_from_svg))
            .flatten();
        let accent_hex = svg_accent.unwrap_or_else(|| accent_from_seed(bytes));
        Self {
            thumbnail_data_uri: (mime == "image/svg+xml").then(|| data_uri.clone()),
            data_uri,
            knitted: None,
            palette: vec![Swatch {
                hex: accent_hex.clone(),
                share: 1.0,
            }],
            accent_hex,
        }
    }
}

#[derive(Clone)]
struct CachedCover {
    cover: Arc<Cover>,
    fetched_at: Instant,
}

pub struct EmbedHub {
    settings: RwLock<EmbedSettings>,
    enabled_flag: Arc<AtomicBool>,
    demo_mode: bool,
    demo_relay_url: Option<String>,
    cover_cache: Mutex<HashMap<String, CachedCover>>,
    http_client: reqwest::Client,
    local_art: Option<Arc<dyn LocalArtResolver>>,
    relay: RelayLink,
}

impl EmbedHub {
    pub fn new(settings: EmbedSettings) -> Self {
        let normalized = settings.normalized();
        let enabled_flag = Arc::new(AtomicBool::new(normalized.enabled));
        let http_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(4))
            .user_agent(concat!("bside-embed/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            settings: RwLock::new(normalized),
            enabled_flag,
            demo_mode: false,
            demo_relay_url: None,
            cover_cache: Mutex::new(HashMap::new()),
            http_client,
            local_art: None,
            relay: RelayLink::default(),
        }
    }

    pub fn load_from_db(db_path: &Path) -> Self {
        match Database::open(db_path) {
            Ok(db) => Self::load_from_database(&db),
            Err(_) => Self::new(EmbedSettings::default()),
        }
    }

    pub fn load_from_database(db: &Database) -> Self {
        let settings = db
            .get_setting_json::<EmbedSettings>(EMBED_SETTINGS_KEY)
            .ok()
            .flatten()
            .unwrap_or_default();
        Self::new(settings)
    }

    pub fn with_demo_mode(mut self, demo_mode: bool) -> Self {
        self.demo_mode = demo_mode;
        self
    }

    pub fn with_local_art(mut self, resolver: Arc<dyn LocalArtResolver>) -> Self {
        self.local_art = Some(resolver);
        self
    }

    pub fn enabled_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.enabled_flag)
    }

    /// Where the demo's own relay for Jams is.
    pub fn with_demo_relay(mut self, url: Option<String>) -> Self {
        self.demo_relay_url = url;
        self
    }

    pub fn is_demo_mode(&self) -> bool {
        self.demo_mode
    }

    pub(in crate::web) fn relay(&self) -> &RelayLink {
        &self.relay
    }

    /// The shared relay is not for made-up listeners, so the demo has none by default.
    fn default_relay_url(&self) -> Option<&'static str> {
        (!self.demo_mode).then_some(DEFAULT_RELAY_URL)
    }

    /// The relay for everything that needs one, whether or not anything does.
    pub(in crate::web) fn relay_server(&self) -> Option<String> {
        self.settings()
            .relay_url
            .or_else(|| self.default_relay_url().map(str::to_string))
    }

    /// The relay for Jams. They work in the demo too, on a relay of its own.
    pub(in crate::web) fn jam_relay_server(&self) -> Option<String> {
        self.relay_server().or_else(|| self.demo_relay_url.clone())
    }

    /// The relay the owner wants their cards on, `None` while that is turned off.
    pub(in crate::web) fn wanted_relay(&self) -> Option<String> {
        self.relay_server()
            .filter(|_| self.settings().relay_enabled)
    }

    pub fn settings(&self) -> EmbedSettings {
        self.settings.read().unwrap().clone()
    }

    pub fn set_settings(&self, next: EmbedSettings) {
        let normalized = next.normalized();
        self.enabled_flag
            .store(normalized.enabled, Ordering::Release);
        *self.settings.write().unwrap() = normalized;
    }

    /// Downloads a cover and reads its colours.
    /// Supports both remote `https://` artwork (Spotify CDN) and local demo artwork (`/demo-art/...`).
    pub async fn resolve_cover(&self, cover_url: &str) -> Option<Arc<Cover>> {
        let url = cover_url.trim();
        if url.is_empty() {
            return None;
        }

        // Fast path: in-memory cache
        {
            let cache = self.cover_cache.lock().await;
            if let Some(entry) = cache.get(url)
                && entry.fetched_at.elapsed() < COVER_CACHE_TTL
            {
                return Some(Arc::clone(&entry.cover));
            }
        }

        let (bytes, mime): (Bytes, &'static str) = if url.starts_with('/') {
            let resolver = self.local_art.as_ref()?;
            resolver.resolve(url).await?
        } else if url.starts_with("https://") {
            let resp = self.http_client.get(url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let mime = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .and_then(normalize_image_mime)?;
            if resp
                .content_length()
                .is_some_and(|len| len as usize > MAX_COVER_BYTES)
            {
                return None;
            }
            let data = resp.bytes().await.ok()?;
            if data.is_empty() || data.len() > MAX_COVER_BYTES {
                return None;
            }
            (data, mime)
        } else {
            return None;
        };

        // Decoding takes milliseconds of CPU, so it stays off the async threads.
        let cover = tokio::task::spawn_blocking(move || Arc::new(Cover::new(&bytes, mime)))
            .await
            .ok()?;

        let mut cache = self.cover_cache.lock().await;
        if cache.len() >= COVER_CACHE_MAX_ENTRIES {
            // Evict the oldest cached cover to keep memory bounded.
            if let Some(oldest_key) = cache
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest_key);
            }
        }
        cache.insert(
            url.to_string(),
            CachedCover {
                cover: Arc::clone(&cover),
                fetched_at: Instant::now(),
            },
        );
        Some(cover)
    }
}

fn normalize_image_mime(raw: &str) -> Option<&'static str> {
    let base = raw.split(';').next()?.trim().to_ascii_lowercase();
    match base.as_str() {
        "image/jpeg" | "image/jpg" => Some("image/jpeg"),
        "image/png" => Some("image/png"),
        "image/webp" => Some("image/webp"),
        "image/gif" => Some("image/gif"),
        "image/svg+xml" => Some("image/svg+xml"),
        _ => None,
    }
}

pub fn encode_base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

fn parse_bool_param(raw: Option<&str>) -> bool {
    raw.map(str::trim)
        .map(str::to_ascii_lowercase)
        .is_some_and(|s| matches!(s.as_str(), "1" | "true" | "yes" | "on"))
}

fn embeds_disabled_response() -> Response {
    let mut resp = (
        StatusCode::NOT_FOUND,
        Json(ApiError {
            error: "Public embeds are disabled. Enable them in bside Settings.".to_string(),
            code: Some("embeds_disabled".to_string()),
            retry_after_secs: None,
        }),
    )
        .into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    resp
}

pub(in crate::web) fn svg_response(svg_body: String) -> Response {
    let mut resp = (StatusCode::OK, svg_body).into_response();
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(EMBED_SVG_CONTENT_TYPE),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(EMBED_SVG_CACHE_CONTROL),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(EMBED_SVG_CSP),
    );
    resp
}

pub(in crate::web) async fn resolve_own_user_uri(state: &AppState) -> Option<String> {
    if let Some(profile) = state.account_profile.read().await.as_ref()
        && !profile.user_uri.trim().is_empty()
    {
        return Some(profile.user_uri.clone());
    }
    let live = state.live.snapshot().await;
    live.account_uri
        .or_else(|| live.account_profile.map(|p| p.user_uri))
        .filter(|u| !u.trim().is_empty())
}

// --- Public `/embed/*` handlers ---------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct NowPlayingEmbedQuery {
    style: Option<String>,
    theme: Option<String>,
    compact: Option<String>,
    accent: Option<String>,
    hide_progress: Option<String>,
}

impl NowPlayingEmbedQuery {
    pub(in crate::web) fn options(&self, default_theme: EmbedTheme) -> NowPlayingRenderOptions {
        NowPlayingRenderOptions {
            style: EmbedStyle::parse(self.style.as_deref()),
            theme: EmbedTheme::parse(self.theme.as_deref(), default_theme),
            compact: parse_bool_param(self.compact.as_deref()),
            hide_progress: parse_bool_param(self.hide_progress.as_deref()),
        }
    }

    /// A colour that replaces the cover's.
    pub(in crate::web) fn accent(&self) -> Option<String> {
        self.accent.as_deref().and_then(sanitize_hex_color)
    }
}

pub(in crate::web) async fn embed_now_playing_svg(
    State(state): State<AppState>,
    Query(params): Query<NowPlayingEmbedQuery>,
) -> Response {
    let settings = state.embeds.settings();
    if !settings.enabled || !settings.show_now_playing {
        return embeds_disabled_response();
    }
    preview_now_playing_svg(State(state), Query(params)).await
}

/// The same card for the settings, which show it before anyone else can see it.
pub(in crate::web) async fn preview_now_playing_svg(
    State(state): State<AppState>,
    Query(params): Query<NowPlayingEmbedQuery>,
) -> Response {
    let options = params.options(state.embeds.settings().default_theme);
    let now_ms = Utc::now().timestamp_millis();
    let snap = state.player.snapshot().await;
    let card =
        build_now_playing_card(&state, &snap, now_ms, options.theme, params.accent()).await;
    svg_response(render_now_playing_svg(&card, &options))
}

/// Opens the track the card shows.
pub(in crate::web) async fn embed_now_playing_link(State(state): State<AppState>) -> Response {
    let settings = state.embeds.settings();
    if !settings.enabled || !settings.show_now_playing {
        return embeds_disabled_response();
    }

    let uri = match state.player.snapshot().await.track {
        Some(track) => Some(track.uri),
        None => last_own_listen(&state).await.map(|last| last.track_uri),
    };
    link::open_track(uri.as_deref())
}

/// The most recent listen of the connected owner, never a friend's.
async fn last_own_listen(state: &AppState) -> Option<ListenRecord> {
    let own_uri = resolve_own_user_uri(state).await?;
    let mut records = run_db(Arc::clone(&state.db_path), move |db| {
        db.query_history(Some(&own_uri), None, Some(1))
    })
    .await
    .ok()?;
    records.pop()
}

struct TrackLook {
    cover_data_uri: Option<String>,
    thumbnail_data_uri: Option<String>,
    knitted_cover: Option<KnittedCover>,
    palette: Vec<Swatch>,
    accent_hex: String,
}

/// Cover and colours of a track. An accent chosen in the URL replaces the cover's colours.
async fn resolve_look(
    state: &AppState,
    cover_url: Option<&str>,
    custom_accent: Option<String>,
    track_uri: &str,
) -> TrackLook {
    let cover = match cover_url {
        Some(url) => state.embeds.resolve_cover(url).await,
        None => None,
    };
    let accent_hex = custom_accent
        .clone()
        .or_else(|| cover.as_ref().map(|c| c.accent_hex.clone()))
        .unwrap_or_else(|| accent_from_seed(track_uri.as_bytes()));
    TrackLook {
        cover_data_uri: cover.as_ref().map(|c| c.data_uri.clone()),
        thumbnail_data_uri: cover.as_ref().and_then(|c| c.thumbnail_data_uri.clone()),
        knitted_cover: cover.as_ref().and_then(|c| c.knitted.clone()),
        palette: match (custom_accent, &cover) {
            (None, Some(cover)) => cover.palette.clone(),
            _ => Vec::new(),
        },
        accent_hex,
    }
}

pub(in crate::web) async fn build_now_playing_card(
    state: &AppState,
    snap: &PlayerSnapshot,
    now_ms: i64,
    theme: EmbedTheme,
    custom_accent: Option<String>,
) -> NowPlayingCard {
    if let Some(track) = &snap.track {
        let look =
            resolve_look(state, track.cover_url.as_deref(), custom_accent, &track.uri).await;
        let duration_ms = match snap.plays_until_ms {
            Some(_) => snap.end_ms(now_ms),
            None => snap.duration_ms.max(track.duration_ms).max(0),
        };
        let position_ms = snap.estimated_position_ms(now_ms).clamp(0, duration_ms);
        let playing_state = if snap.is_playing && !snap.is_paused {
            NowPlayingState::Playing
        } else {
            NowPlayingState::Paused
        };
        let artist_name = if !track.all_artists.trim().is_empty() {
            track.all_artists.clone()
        } else {
            track
                .artists
                .first()
                .map(|a| a.name.clone())
                .unwrap_or_else(|| "Unknown Artist".to_string())
        };
        return NowPlayingCard {
            state: playing_state,
            track_uri: Some(track.uri.clone()),
            track_name: track.name.clone(),
            artist_name,
            album_name: track.album.as_ref().map(|a| a.name.clone()),
            cover_url: track.cover_url.clone(),
            cover_data_uri: look.cover_data_uri,
            thumbnail_data_uri: look.thumbnail_data_uri,
            knitted_cover: look.knitted_cover,
            palette: look.palette,
            accent_hex: look.accent_hex,
            position_ms,
            duration_ms,
        };
    }

    if let Some(last) = last_own_listen(state).await {
        let look =
            resolve_look(state, last.cover_url.as_deref(), custom_accent, &last.track_uri).await;
        let artist_name = last
            .all_artists
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(last.artist_name);
        let age_secs = ((now_ms - last.played_at_ms) / 1_000).max(0);
        return NowPlayingCard {
            state: NowPlayingState::LastPlayed { age_secs },
            track_uri: Some(last.track_uri),
            track_name: last.track_name,
            artist_name,
            album_name: last.album_name,
            cover_url: last.cover_url,
            cover_data_uri: look.cover_data_uri,
            thumbnail_data_uri: look.thumbnail_data_uri,
            knitted_cover: look.knitted_cover,
            palette: look.palette,
            accent_hex: look.accent_hex,
            position_ms: 0,
            duration_ms: last.duration_ms.unwrap_or(0),
        };
    }

    NowPlayingCard {
        state: NowPlayingState::Idle,
        track_uri: None,
        track_name: "Not playing right now".to_string(),
        artist_name: "Spotify".to_string(),
        album_name: None,
        cover_url: None,
        cover_data_uri: None,
        thumbnail_data_uri: None,
        knitted_cover: None,
        palette: Vec::new(),
        accent_hex: custom_accent.unwrap_or_else(|| default_accent_hex(theme).to_string()),
        position_ms: 0,
        duration_ms: 0,
    }
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct StatsEmbedQuery {
    style: Option<String>,
    days: Option<String>,
    metric: Option<String>,
    layout: Option<String>,
    theme: Option<String>,
    compact: Option<String>,
}

/// The stats card a URL asks for.
pub(in crate::web) struct StatsChoice {
    pub days: usize,
    pub view: StatsView,
    pub metric: StatsMetric,
    pub options: StatsRenderOptions,
}

impl StatsEmbedQuery {
    pub(in crate::web) fn choice(
        &self,
        default_theme: EmbedTheme,
        default_days: i64,
    ) -> StatsChoice {
        let days = parse_stats_days(self.days.as_deref(), default_days) as usize;
        let style = EmbedStyle::parse(self.style.as_deref());
        StatsChoice {
            days,
            view: style.stats_view(
                days,
                StatsLayout::parse(self.layout.as_deref()),
                parse_bool_param(self.compact.as_deref()),
            ),
            metric: StatsMetric::parse(self.metric.as_deref()),
            options: StatsRenderOptions {
                style,
                theme: EmbedTheme::parse(self.theme.as_deref(), default_theme),
            },
        }
    }
}

/// The nearest period the card is designed for.
fn nearest_stats_days(wanted: i64) -> i64 {
    ALLOWED_STATS_DAYS
        .iter()
        .copied()
        .min_by_key(|allowed| (allowed.saturating_sub(wanted).saturating_abs(), *allowed))
        .unwrap_or(DEFAULT_STATS_DAYS)
}

fn parse_stats_days(raw: Option<&str>, default_days: i64) -> i64 {
    raw.and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|days| *days > 0)
        .map(nearest_stats_days)
        .unwrap_or(default_days)
}

pub(in crate::web) async fn embed_stats_svg(
    State(state): State<AppState>,
    Query(params): Query<StatsEmbedQuery>,
) -> Response {
    let settings = state.embeds.settings();
    if !settings.enabled || !settings.show_stats {
        return embeds_disabled_response();
    }
    preview_stats_svg(State(state), Query(params)).await
}

/// The same card for the settings, which show it before anyone else can see it.
pub(in crate::web) async fn preview_stats_svg(
    State(state): State<AppState>,
    Query(params): Query<StatsEmbedQuery>,
) -> Response {
    let settings = state.embeds.settings();
    let StatsChoice {
        days,
        view,
        metric,
        options,
    } = params.choice(settings.default_theme, settings.default_stats_days);
    let bucket_days = view.bucket_days(days);

    let own_uri = resolve_own_user_uri(&state).await;
    let result = run_db(Arc::clone(&state.db_path), move |db| {
        if let Some(uri) = own_uri {
            return Ok(Some(db.query_listen_activity(Some(&uri), days, bucket_days)?));
        }
        // Privacy guard: if no own Spotify account is active (e.g. offline mode), only serve
        // unfiltered stats when the archive contains at most one user so friend data never leaks.
        if db.query_friends_summary()?.len() <= 1 {
            Ok(Some(db.query_listen_activity(None, days, bucket_days)?))
        } else {
            Ok(None)
        }
    })
    .await;

    let (activity, notice) = match result {
        Ok(Some(activity)) => (Some(activity), None),
        Ok(None) => (None, Some("Not connected to Spotify yet")),
        Err(_) => (None, Some("Stats are unavailable right now")),
    };
    let activity =
        activity.unwrap_or_else(|| ListenActivity::empty(Local::now().date_naive(), days, bucket_days));
    let mut card = StatsCard::new(&activity, view, metric);
    if let Some(notice) = notice {
        card.notice = Some(notice.to_string());
    }

    let palettes = join_all(card.artists.iter().map(|artist| {
        artist_palette(&state.embeds, &artist.name, artist.cover_url.as_deref())
    }))
    .await;
    card.color_artists(&palettes, options.theme);

    svg_response(render_stats_svg(&card, &options))
}

/// Colours of an artist's cover, or one made up from the name.
pub(in crate::web) async fn artist_palette(
    embeds: &EmbedHub,
    name: &str,
    cover_url: Option<&str>,
) -> Vec<Swatch> {
    let cover = match cover_url {
        Some(url) => embeds.resolve_cover(&small_spotify_cover(url)).await,
        None => None,
    };
    match cover {
        Some(cover) => cover.palette.clone(),
        None => vec![Swatch {
            hex: accent_from_seed(name.as_bytes()),
            share: 1.0,
        }],
    }
}

/// Spotify serves every album cover in several sizes; 64 px is plenty to read its colours.
pub(in crate::web) fn small_spotify_cover(url: &str) -> String {
    url.replacen("/ab67616d0000b273", "/ab67616d00004851", 1)
}

#[derive(Debug, Default, Deserialize)]
pub(in crate::web) struct OverlayEmbedQuery {
    theme: Option<String>,
    compact: Option<String>,
    align: Option<String>,
    hide_idle: Option<String>,
}

pub(in crate::web) async fn embed_overlay_html(
    State(state): State<AppState>,
    Query(params): Query<OverlayEmbedQuery>,
) -> Response {
    let settings = state.embeds.settings();
    if !settings.enabled || !settings.show_overlay {
        return embeds_disabled_response();
    }
    overlay_response(&settings, &params, "/embed/stream")
}

/// The overlay for the settings, which show it before OBS can load it.
pub(in crate::web) async fn preview_overlay_html(
    State(state): State<AppState>,
    Query(params): Query<OverlayEmbedQuery>,
) -> Response {
    overlay_response(
        &state.embeds.settings(),
        &params,
        "/api/embeds/preview/stream",
    )
}

fn overlay_response(
    settings: &EmbedSettings,
    params: &OverlayEmbedQuery,
    stream_path: &'static str,
) -> Response {
    let theme = EmbedTheme::parse(params.theme.as_deref(), settings.default_theme);
    let compact = parse_bool_param(params.compact.as_deref());
    let align_right = params
        .align
        .as_deref()
        .is_some_and(|a| a.trim().eq_ignore_ascii_case("right"));
    let hide_idle = parse_bool_param(params.hide_idle.as_deref());

    let html = render_overlay_html(OverlayRenderOptions {
        theme,
        compact,
        align_right,
        hide_idle,
        stream_path,
    });
    let mut resp = (StatusCode::OK, html).into_response();
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-store"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    resp
}

async fn snapshot_to_overlay_event(
    state: &AppState,
    snap: &PlayerSnapshot,
) -> EmbedOverlayEvent {
    let now_ms = Utc::now().timestamp_millis();
    let card = build_now_playing_card(state, snap, now_ms, EmbedTheme::Dark, None).await;
    let accent = tune_accent_for_theme(&card.accent_hex, EmbedTheme::Dark);
    EmbedOverlayEvent {
        playing: matches!(card.state, NowPlayingState::Playing),
        paused: matches!(card.state, NowPlayingState::Paused),
        idle: matches!(
            card.state,
            NowPlayingState::Idle | NowPlayingState::LastPlayed { .. }
        ),
        track_name: card.track_name,
        artist_name: card.artist_name,
        album_name: card.album_name,
        cover_data_uri: card.cover_data_uri,
        accent,
        position_ms: card.position_ms,
        duration_ms: card.duration_ms,
        updated_at_ms: now_ms,
    }
}

fn overlay_event_to_sse(ev: &EmbedOverlayEvent) -> Event {
    let data = serde_json::to_string(ev).unwrap_or_else(|_| "{}".to_string());
    Event::default().event("now_playing").data(data)
}

pub(in crate::web) async fn embed_player_stream(State(state): State<AppState>) -> Response {
    let is_public = |settings: &EmbedSettings| settings.enabled && settings.show_overlay;
    if !is_public(&state.embeds.settings()) {
        return embeds_disabled_response();
    }
    overlay_stream(state, is_public).await
}

pub(in crate::web) async fn preview_player_stream(State(state): State<AppState>) -> Response {
    overlay_stream(state, |_| true).await
}

/// The own player for an open overlay, for as long as `is_open` says so.
async fn overlay_stream(state: AppState, is_open: fn(&EmbedSettings) -> bool) -> Response {
    let rx = state.player.subscribe();
    let initial_snap = state.player.snapshot().await;
    let initial_event = snapshot_to_overlay_event(&state, &initial_snap).await;

    let initial_stream = stream::once(async move {
        Ok::<Event, Infallible>(overlay_event_to_sse(&initial_event))
    });

    let stream_state = state.clone();
    let updates_stream = BroadcastStream::new(rx).filter_map(move |item| {
        let st = stream_state.clone();
        async move {
            if !is_open(&st.embeds.settings()) {
                return None;
            }
            match item {
                Ok(snapshot) => {
                    let ev = snapshot_to_overlay_event(&st, &snapshot).await;
                    Some(Ok::<Event, Infallible>(overlay_event_to_sse(&ev)))
                }
                Err(BroadcastStreamRecvError::Lagged(_)) => None,
            }
        }
    });

    let sse = Sse::new(initial_stream.chain(updates_stream)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(EMBED_STREAM_KEEP_ALIVE_SECS))
            .text("keep-alive"),
    );

    let mut resp = sse.into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-store"),
    );
    resp
}

// --- Settings API routes (`/api/embeds/*`) ----------------------------------------------------

#[derive(Debug, Serialize)]
pub(in crate::web) struct EmbedSettingsResponse {
    settings: EmbedSettings,
    demo_mode: bool,
    api_token_configured: bool,
    api_token_source: ApiTokenSource,
    api_token_preview: Option<String>,
    default_relay_url: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    demo_jam_relay_url: Option<String>,
    relay: RelayStatus,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct GeneratedApiTokenResponse {
    token: String,
    #[serde(flatten)]
    status: EmbedSettingsResponse,
}

fn build_settings_response(state: &AppState) -> EmbedSettingsResponse {
    EmbedSettingsResponse {
        settings: state.embeds.settings(),
        demo_mode: state.embeds.is_demo_mode(),
        api_token_configured: state.api_token.is_configured(),
        api_token_source: state.api_token.source(),
        api_token_preview: state.api_token.preview(),
        default_relay_url: state.embeds.default_relay_url(),
        demo_jam_relay_url: state.embeds.demo_relay_url.clone(),
        relay: state.embeds.relay().status(),
    }
}

pub(in crate::web) async fn api_embeds_settings(
    State(state): State<AppState>,
) -> Json<EmbedSettingsResponse> {
    Json(build_settings_response(&state))
}

pub(in crate::web) async fn api_embeds_update(
    State(state): State<AppState>,
    Json(patch): Json<EmbedSettingsPatch>,
) -> Result<Json<EmbedSettingsResponse>, (StatusCode, Json<ApiError>)> {
    let next = state.embeds.settings().apply(patch);
    let to_store = next.clone();
    run_db(Arc::clone(&state.db_path), move |db| {
        db.set_setting_json(EMBED_SETTINGS_KEY, &to_store)
    })
    .await?;
    state.embeds.set_settings(next);
    state.pass_addresses_to_party().await;
    // Turning the relay on answers with the new card address, turning it off once the cards are
    // deleted there.
    state.embeds.relay().wake();
    state.embeds.relay().settle(state.embeds.wanted_relay()).await;
    Ok(Json(build_settings_response(&state)))
}

pub(in crate::web) async fn api_embeds_generate_token(
    State(state): State<AppState>,
) -> Result<Json<GeneratedApiTokenResponse>, (StatusCode, Json<ApiError>)> {
    if state.api_token.source() == ApiTokenSource::EnvOrCli {
        return Err((
            StatusCode::CONFLICT,
            Json(ApiError {
                error: "API token is configured via --api-token or BSIDE_API_TOKEN and cannot be rotated from the UI.".to_string(),
                code: Some("api_token_managed_by_env".to_string()),
                retry_after_secs: None,
            }),
        ));
    }

    let token = generate_api_token();
    let to_store = token.clone();
    run_db(Arc::clone(&state.db_path), move |db| {
        db.set_setting_json(API_TOKEN_SETTINGS_KEY, &Some(to_store))
    })
    .await?;

    state
        .api_token
        .set_settings_token(Some(token.clone()))
        .map_err(|msg| {
            (
                StatusCode::CONFLICT,
                Json(ApiError {
                    error: msg.to_string(),
                    code: Some("api_token_managed_by_env".to_string()),
                    retry_after_secs: None,
                }),
            )
        })?;

    Ok(Json(GeneratedApiTokenResponse {
        token,
        status: build_settings_response(&state),
    }))
}

pub(in crate::web) async fn api_embeds_revoke_token(
    State(state): State<AppState>,
) -> Result<Json<EmbedSettingsResponse>, (StatusCode, Json<ApiError>)> {
    if state.api_token.source() == ApiTokenSource::EnvOrCli {
        return Err((
            StatusCode::CONFLICT,
            Json(ApiError {
                error: "API token is configured via --api-token or BSIDE_API_TOKEN and cannot be revoked from the UI.".to_string(),
                code: Some("api_token_managed_by_env".to_string()),
                retry_after_secs: None,
            }),
        ));
    }

    run_db(Arc::clone(&state.db_path), move |db| {
        db.set_setting_json::<Option<String>>(API_TOKEN_SETTINGS_KEY, &None)
    })
    .await?;

    state.api_token.set_settings_token(None).map_err(|msg| {
        (
            StatusCode::CONFLICT,
            Json(ApiError {
                error: msg.to_string(),
                code: Some("api_token_managed_by_env".to_string()),
                retry_after_secs: None,
            }),
        )
    })?;

    Ok(Json(build_settings_response(&state)))
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    use axum::body::Body;
    use axum::http::{Method, Request};
    use futures_util::StreamExt;
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use crate::listen_along::ListenAlongManager;
    use crate::spotify::{
        FriendActivity, FriendTrack, FriendUser, NamedUri, PlayerSnapshot, PlayerTrack,
        RepeatMode,
    };
    use crate::web::live::{AccountProfile, LiveHub};
    use crate::web::player_hub::{HubPlayerAdapter, PlayerHub};
    use crate::web::router::{RouterOptions, build_router_with_options};

    fn temp_db_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time")
            .as_nanos();
        std::env::temp_dir().join(format!(
            "bside-embed-test-{label}-{}-{nanos}.db",
            std::process::id()
        ))
    }

    fn seed_owner_and_friend(db_path: &Path) {
        let db = Database::open(db_path).expect("open db");
        let now_ms = Utc::now().timestamp_millis();

        let owner_play = FriendActivity {
            timestamp: now_ms - 180_000,
            playing: false,
            user: FriendUser {
                uri: "spotify:user:owner".to_string(),
                name: "Owner".to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: "spotify:track:0wnTrack00000000000001".to_string(),
                name: "Nights & <Days>".to_string(),
                album: Some(NamedUri {
                    uri: "spotify:album:a1".to_string(),
                    name: "Blonde \"Deluxe\"".to_string(),
                }),
                artist: Some(NamedUri {
                    uri: "spotify:artist:fo".to_string(),
                    name: "Frank Ocean".to_string(),
                }),
                artists: vec![NamedUri {
                    uri: "spotify:artist:fo".to_string(),
                    name: "Frank Ocean".to_string(),
                }],
                duration_ms: Some(307_000),
                ..Default::default()
            },
        };

        let friend_play = FriendActivity {
            timestamp: now_ms - 30_000,
            playing: true,
            user: FriendUser {
                uri: "spotify:user:secretfriend".to_string(),
                name: "Secret Friend".to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: "spotify:track:friend1".to_string(),
                name: "Private Friend Track".to_string(),
                artist: Some(NamedUri {
                    uri: "spotify:artist:sf".to_string(),
                    name: "Secret Friend Artist".to_string(),
                }),
                artists: vec![NamedUri {
                    uri: "spotify:artist:sf".to_string(),
                    name: "Secret Friend Artist".to_string(),
                }],
                duration_ms: Some(200_000),
                ..Default::default()
            },
        };

        db.insert_listen(&owner_play).expect("insert owner");
        db.insert_listen(&friend_play).expect("insert friend");
    }

    #[test]
    fn the_shared_relay_is_used_only_when_turned_on_and_never_by_the_demo() {
        let hub = |relay_enabled: bool, relay_url: Option<&str>| {
            EmbedHub::new(EmbedSettings {
                relay_enabled,
                relay_url: relay_url.map(str::to_string),
                ..Default::default()
            })
        };
        let shared = Some("https://bside.dentry.rocks".to_string());
        let own = "https://relay.example.com";

        assert_eq!(EmbedHub::new(EmbedSettings::default()).wanted_relay(), None);
        assert_eq!(hub(false, None).wanted_relay(), None);
        assert_eq!(hub(true, None).wanted_relay(), shared);
        assert_eq!(hub(true, Some(own)).wanted_relay().as_deref(), Some(own));
        assert_eq!(hub(true, None).with_demo_mode(true).wanted_relay(), None);
    }

    #[test]
    fn the_own_address_is_kept_as_people_typed_it_or_not_at_all() {
        let saved = |raw: &str| {
            let settings = EmbedSettings {
                public_base_url: Some(raw.to_string()),
                ..Default::default()
            };
            settings.normalized().public_base_url
        };
        for (raw, kept) in [
            (" https://bside.example.com/ ", "https://bside.example.com"),
            ("http://192.168.1.5:8787", "http://192.168.1.5:8787"),
            ("https://example.com/bside/", "https://example.com/bside"),
        ] {
            assert_eq!(saved(raw).as_deref(), Some(kept), "{raw}");
        }
        for raw in [
            "",
            "bside.example.com",
            "ftp://bside.example.com",
            "https://me:secret@bside.example.com",
            "https://bside.example.com/?a=b",
        ] {
            assert_eq!(saved(raw), None, "{raw}");
        }
    }

    #[test]
    fn test_svg_xml_escaping_and_xss_safety() {
        let malicious = "<script>alert(\"xss\")</script> & 'single'\x00\x07";
        let escaped = svg::escape_xml(malicious);
        assert!(!escaped.contains('<'));
        assert!(!escaped.contains('>'));
        assert!(!escaped.contains('\x00'));
        assert!(!escaped.contains('\x07'));
        assert!(escaped.contains("&lt;script&gt;"));
        assert!(escaped.contains("&amp;"));
        assert!(escaped.contains("&quot;xss&quot;"));
        assert!(escaped.contains("&apos;single&apos;"));

        let card = NowPlayingCard {
            state: NowPlayingState::Playing,
            track_uri: None,
            track_name: malicious.to_string(),
            artist_name: "A & B <img onerror=alert(1)>".to_string(),
            album_name: Some("Album \"<svg/onload=1>\"".to_string()),
            cover_url: None,
            cover_data_uri: None,
            thumbnail_data_uri: None,
            knitted_cover: None,
            palette: Vec::new(),
            accent_hex: "#1db954".to_string(),
            position_ms: 45_000,
            duration_ms: 180_000,
        };

        for compact in [false, true] {
            for theme in [EmbedTheme::Dark, EmbedTheme::Light] {
                let rendered = render_now_playing_svg(
                    &card,
                    &NowPlayingRenderOptions {
                        style: EmbedStyle::Native,
                        theme,
                        compact,
                        hide_progress: false,
                    },
                );
                assert!(rendered.starts_with("<svg "));
                assert!(rendered.ends_with("</svg>"));
                assert!(!rendered.contains("<script"));
                assert!(!rendered.contains("<img"));
                assert!(rendered.contains("&lt;script&gt;"));
            }
        }

        let week = stats::tests::activity(7, &[("<script>Artist & Co</script>", &[(2, 14, 60)])]);
        for view in [
            StatsView::Strip,
            StatsView::Rows,
            StatsView::Tiles,
            StatsView::Squares,
            StatsView::Columns,
        ] {
            let mut stats_card = StatsCard::new(&week, view, StatsMetric::Plays);
            stats_card.color_artists(&[Vec::new()], EmbedTheme::Dark);
            let rendered = render_stats_svg(
                &stats_card,
                &StatsRenderOptions {
                    style: EmbedStyle::Native,
                    theme: EmbedTheme::Dark,
                },
            );
            assert!(rendered.starts_with("<svg "));
            assert!(rendered.ends_with("</svg>"));
            assert!(!rendered.contains("<script"));
            assert!(rendered.contains("&lt;script&gt;"));
        }
    }

    #[test]
    fn test_accent_extraction_and_hex_sanitization() {
        assert_eq!(sanitize_hex_color("1DB954").as_deref(), Some("#1db954"));
        assert_eq!(sanitize_hex_color("#aabbcc").as_deref(), Some("#aabbcc"));
        assert_eq!(sanitize_hex_color("javascript:alert(1)"), None);
        assert_eq!(sanitize_hex_color("#12345"), None);

        let svg = r##"<svg><rect fill="#111111"/><circle fill="#ff4d79"/><rect fill="#ffffff"/></svg>"##;
        assert_eq!(extract_accent_from_svg(svg).as_deref(), Some("#ff4d79"));
    }

    #[tokio::test]
    async fn test_embed_opt_in_gating_headers_privacy_and_stream() {
        let db_path = temp_db_path("gating-and-headers");
        seed_owner_and_friend(&db_path);

        let live = Arc::new(LiveHub::new(15, true));
        live.set_account_profile(Some(AccountProfile {
            user_uri: "spotify:user:owner".to_string(),
            username: "owner".to_string(),
            display_name: "Owner".to_string(),
            image_url: None,
        }))
        .await;
        let player = Arc::new(PlayerHub::new(true));
        let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
            Arc::clone(&player),
        ))));
        let app = build_router_with_options(
            db_path.clone(),
            db_path.with_extension("cache"),
            Arc::clone(&live),
            Arc::clone(&player),
            listen_along,
            RouterOptions::default(),
        );

        // 1. Disabled by default: localhost gets 404 embeds_disabled; foreign Host gets 403 forbidden_host.
        for path in [
            "/embed/now-playing.svg",
            "/embed/now-playing",
            "/embed/stats.svg",
            "/embed/overlay",
            "/embed/stream",
        ] {
            let local_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header(header::HOST, "127.0.0.1:8787")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(local_resp.status(), StatusCode::NOT_FOUND, "local {path}");
            assert_eq!(
                local_resp
                    .headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("no-store")
            );

            let foreign_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header(header::HOST, "badges.example.com")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(foreign_resp.status(), StatusCode::FORBIDDEN, "foreign {path}");
        }

        // The settings show the cards before they are public, and only to someone who may see them.
        for (path, content_type) in [
            ("/api/embeds/preview/now-playing.svg", EMBED_SVG_CONTENT_TYPE),
            ("/api/embeds/preview/stats.svg", EMBED_SVG_CONTENT_TYPE),
            ("/api/embeds/preview/overlay", "text/html; charset=utf-8"),
            ("/api/embeds/preview/stream", "text/event-stream"),
        ] {
            let request = |host: &str| {
                Request::builder()
                    .uri(path)
                    .header(header::HOST, host)
                    .body(Body::empty())
                    .unwrap()
            };
            let own = app.clone().oneshot(request("127.0.0.1:8787")).await.unwrap();
            assert_eq!(own.status(), StatusCode::OK, "own {path}");
            assert_eq!(own.headers()[header::CONTENT_TYPE], content_type, "{path}");
            let foreign = app
                .clone()
                .oneshot(request("badges.example.com"))
                .await
                .unwrap();
            assert_eq!(foreign.status(), StatusCode::FORBIDDEN, "foreign {path}");
        }

        // 2. Enable embeds via Settings API.
        let put_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::PUT)
                    .uri("/api/embeds/settings")
                    .header(header::HOST, "127.0.0.1:8787")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "enabled": true }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_resp.status(), StatusCode::OK);

        // 3. Idle now-playing SVG falls back to OWNER's last played track (never Secret Friend's!).
        let np_idle = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/embed/now-playing.svg")
                    .header(header::HOST, "badges.example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(np_idle.status(), StatusCode::OK);
        assert_eq!(
            np_idle
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some(EMBED_SVG_CONTENT_TYPE)
        );
        assert_eq!(
            np_idle
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some(EMBED_SVG_CACHE_CONTROL)
        );
        let idle_svg = String::from_utf8(
            axum::body::to_bytes(np_idle.into_body(), 1024 * 1024)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap();
        assert!(idle_svg.contains("Nights &amp; &lt;Days&gt;"));
        assert!(idle_svg.contains("Frank Ocean"));
        assert!(!idle_svg.contains("Private Friend Track"));
        assert!(!idle_svg.contains("Secret Friend"));

        // A click opens what the card shows: the owner's last track, then the one that is playing.
        let click = async || {
            let request = Request::builder()
                .uri("/embed/now-playing")
                .header(header::HOST, "badges.example.com")
                .header("sec-fetch-site", "cross-site")
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(request).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FOUND);
            assert_eq!(resp.headers()[header::CACHE_CONTROL], "no-store");
            resp.headers()[header::LOCATION].to_str().unwrap().to_string()
        };
        assert_eq!(
            click().await,
            "https://open.spotify.com/track/0wnTrack00000000000001"
        );

        // 4. Live PlayerHub track renders as Now playing with progress bar.
        let now_ms = Utc::now().timestamp_millis();
        player
            .publish(PlayerSnapshot {
                connected: true,
                updated_at_ms: now_ms,
                active_device_id: Some("dev1".to_string()),
                devices: Vec::new(),
                is_playing: true,
                is_paused: false,
                is_buffering: false,
                playback_speed: 1.0,
                position_ms: 60_000,
                position_timestamp_ms: now_ms,
                duration_ms: 240_000,
                plays_until_ms: Some(235_000),
                shuffle: false,
                repeat_mode: RepeatMode::Off,
                track: Some(PlayerTrack {
                    uri: "spotify:track:L1veTrack0000000000001".to_string(),
                    name: "Live <Track> & Groove".to_string(),
                    artists: vec![NamedUri {
                        uri: "spotify:artist:a1".to_string(),
                        name: "Daft Punk".to_string(),
                    }],
                    all_artists: "Daft Punk".to_string(),
                    album: Some(NamedUri {
                        uri: "spotify:album:ram".to_string(),
                        name: "Random Access Memories".to_string(),
                    }),
                    cover_url: None,
                    duration_ms: 240_000,
                    item_type: "track".to_string(),
                    spotify_url: "https://open.spotify.com/track/L1veTrack0000000000001".to_string(),
                }),
                context: None,
                queue_next: Vec::new(),
                restrictions: Default::default(),
                ..Default::default()
            })
            .await;

        let np_live = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/embed/now-playing.svg?theme=light&compact=1")
                    .header(header::HOST, "badges.example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(np_live.status(), StatusCode::OK);
        let live_svg = String::from_utf8(
            axum::body::to_bytes(np_live.into_body(), 1024 * 1024)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap();
        assert!(live_svg.contains("Live &lt;Track&gt; &amp; Groove"));
        assert!(live_svg.contains("Daft Punk"));
        assert!(live_svg.contains("#1f2328")); // light theme text
        assert_eq!(
            click().await,
            "https://open.spotify.com/track/L1veTrack0000000000001"
        );

        // 5. Stats SVG includes ONLY owner's stats and never leaks Secret Friend's artist.
        let stats_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/embed/stats.svg?days=30")
                    .header(header::HOST, "badges.example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(stats_resp.status(), StatusCode::OK);
        assert_eq!(
            stats_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some(EMBED_SVG_CONTENT_TYPE)
        );
        assert_eq!(
            stats_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some(EMBED_SVG_CACHE_CONTROL)
        );
        let stats_svg = String::from_utf8(
            axum::body::to_bytes(stats_resp.into_body(), 1024 * 1024)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap();
        assert!(stats_svg.contains("Frank Ocean"));
        assert!(!stats_svg.contains("Secret Friend"));

        // 6. Overlay HTML & scoped SSE stream work without exposing devices/queue/context.
        let overlay_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/embed/overlay")
                    .header(header::HOST, "badges.example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(overlay_resp.status(), StatusCode::OK);
        let overlay_html = String::from_utf8(
            axum::body::to_bytes(overlay_resp.into_body(), 1024 * 1024)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap();
        assert!(overlay_html.contains("EventSource('/embed/stream')"));

        let stream_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/embed/stream")
                    .header(header::HOST, "badges.example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(stream_resp.status(), StatusCode::OK);
        let mut body_stream = stream_resp.into_body().into_data_stream();
        let first_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("sse timeout")
            .expect("sse item")
            .expect("sse bytes");
        let sse_text = String::from_utf8(first_chunk.to_vec()).unwrap();
        assert!(sse_text.contains("event: now_playing"));
        assert!(sse_text.contains("Daft Punk"));
        assert!(sse_text.contains("\"duration_ms\":235000"), "ends where the next song starts");
        assert!(!sse_text.contains("active_device_id"));
        assert!(!sse_text.contains("queue_next"));

        // 7. Private API routes remain strictly protected from foreign Host even when embeds are enabled.
        for private_path in ["/api/friends", "/api/live", "/api/overview"] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(private_path)
                        .header(header::HOST, "badges.example.com")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "private {private_path}");
        }

        let _ = std::fs::remove_file(&db_path);
    }

    #[tokio::test]
    async fn test_settings_api_token_generate_verify_and_revoke() {
        let db_path = temp_db_path("api-token-settings");
        seed_owner_and_friend(&db_path);
        let live = Arc::new(LiveHub::new(15, true));
        let app = crate::web::build_router(db_path.clone(), live);

        // Generate a settings-backed token.
        let gen_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/embeds/api-token")
                    .header(header::HOST, "127.0.0.1:8787")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(gen_resp.status(), StatusCode::OK);
        let gen_json: Value = serde_json::from_slice(
            &axum::body::to_bytes(gen_resp.into_body(), 1024 * 1024)
                .await
                .unwrap(),
        )
        .unwrap();
        let token = gen_json["token"].as_str().expect("generated token");
        assert!(token.starts_with("bside_"));
        assert_eq!(gen_json["api_token_configured"], true);
        assert_eq!(gen_json["api_token_source"], "settings");

        // GET settings masks the secret.
        let get_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/embeds/settings")
                    .header(header::HOST, "127.0.0.1:8787")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let get_bytes = axum::body::to_bytes(get_resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let get_text = String::from_utf8(get_bytes.to_vec()).unwrap();
        assert!(!get_text.contains(token));

        // Remote API call with valid Bearer token succeeds.
        let ok_remote = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/overview")
                    .header(header::HOST, "remote.example.com")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_remote.status(), StatusCode::OK);

        // Revoke token -> remote call immediately rejected again.
        let del_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::DELETE)
                    .uri("/api/embeds/api-token")
                    .header(header::HOST, "127.0.0.1:8787")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_resp.status(), StatusCode::OK);

        let rejected_remote = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/overview")
                    .header(header::HOST, "remote.example.com")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rejected_remote.status(), StatusCode::FORBIDDEN);

        let _ = std::fs::remove_file(&db_path);
    }
}
