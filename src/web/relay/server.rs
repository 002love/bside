//! `bside relay`: the public server.
//!
//! | Route | Who | What |
//! | --- | --- | --- |
//! | `POST /api/v1/cards/slot` | bside | registers a slot, or brings a deleted one back |
//! | `PUT /api/v1/cards/state` | bside | replaces the slot's latest state |
//! | `DELETE /api/v1/cards/slot` | bside | deletes the slot |
//! | `GET /cards/{badge_id}/now-playing.svg`, `stats.svg` | anyone | the cards |
//! | `GET /cards/{badge_id}/now-playing` | anyone | redirects to the track on the card |
//! | `GET /healthz` | the operator | whether it runs |
//!
//! The routes for parties are in [`super::party`].

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use bytes::Bytes;
use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::web::embed::link::open_track;
use crate::web::embed::svg::{EmbedTheme, render_now_playing_svg, render_stats_svg};
use crate::web::embed::{DEFAULT_STATS_DAYS, NowPlayingEmbedQuery, StatsEmbedQuery, svg_response};
use crate::web::error::{ApiError, api_not_found};
use crate::web::guard::extract_bearer_token;
use crate::web::server::shutdown_signal;

use super::covers::Covers;
use super::limits::{ClientIp, Limiter, network};
use super::party::{Parties, party_router};
use super::store::{Refused, Slot, Store, WriteSecret, is_badge_id};
use super::wire::{MAX_BODY_BYTES, StateUpdate};
use super::{CARDS_API_PATH, CARDS_PATH};

/// Long enough for a slow cover, short enough to not collect half-sent requests.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const CLEANUP_INTERVAL: Duration = Duration::from_secs(60 * 60);
const PARTY_CLEANUP_INTERVAL: Duration = Duration::from_secs(30);
/// Slots one network may register.
const REGISTRATIONS: (usize, Duration) = (3, Duration::from_secs(60 * 60));

/// For GitHub's image proxy, which would otherwise keep showing an old track.
const VIEWER_CACHE: &str = "no-cache, no-store, must-revalidate, max-age=0";
/// For Cloudflare, which removes this header before it passes the card on.
const EDGE_CACHE_HEADER: &str = "cloudflare-cdn-cache-control";
const EDGE_CACHE: &str = "max-age=20";

pub struct RelayConfig {
    pub host: IpAddr,
    pub port: u16,
    pub db_path: PathBuf,
    pub max_slots: usize,
    /// Parties at the same time. With 0 the relay has none.
    pub max_rooms: usize,
    /// Header in which a trusted proxy names the visitor, such as `CF-Connecting-IP`.
    pub client_ip_header: Option<HeaderName>,
}

#[derive(Clone)]
struct RelayState {
    store: Arc<Store>,
    covers: Arc<Covers>,
    limiter: Arc<Limiter<IpAddr>>,
    client_ip: ClientIp,
}

pub(super) fn relay_router(
    store: Arc<Store>,
    parties: Arc<Parties>,
    client_ip: ClientIp,
) -> Result<Router> {
    let has_parties = parties.has_rooms();
    let party_routes = party_router(parties, client_ip.clone());
    let state = RelayState {
        store,
        covers: Arc::new(Covers::new().context("Failed to set up cover downloads")?),
        limiter: Arc::new(Limiter::new(REGISTRATIONS.0, REGISTRATIONS.1)),
        client_ip,
    };
    let api = Router::new()
        .route("/slot", post(register).delete(delete_slot))
        .route("/state", put(put_state));
    let cards = Router::new()
        .route("/{badge_id}/now-playing.svg", get(now_playing_card))
        .route("/{badge_id}/now-playing", get(now_playing_link))
        .route("/{badge_id}/stats.svg", get(stats_card));
    let mut router = Router::new()
        .nest(CARDS_API_PATH, api)
        .nest(CARDS_PATH, cards)
        .route("/healthz", get(|| async { "ok" }))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(state);
    if has_parties {
        router = router.merge(party_routes);
    }
    Ok(router
        .fallback(api_not_found)
        .layer(axum::middleware::from_fn(limit_time)))
}

pub async fn run_relay(config: RelayConfig) -> Result<()> {
    let store = Arc::new(Store::open(&config.db_path, config.max_slots)?);
    let parties = Arc::new(Parties::new(store.party_key()?, config.max_rooms));
    let client_ip = ClientIp {
        trusted_header: config.client_ip_header.clone(),
    };
    let app = relay_router(Arc::clone(&store), Arc::clone(&parties), client_ip)?;
    let listener = tokio::net::TcpListener::bind((config.host, config.port))
        .await
        .with_context(|| format!("Failed to bind relay on {}:{}", config.host, config.port))?;

    println!("bside relay running at http://{}", listener.local_addr()?);
    println!("Slots: {}", config.db_path.display());
    match &config.client_ip_header {
        Some(name) => println!("Visitor addresses: from the {name} header"),
        None => println!(
            "Visitor addresses: from the connection (behind a proxy, set --client-ip-header)"
        ),
    }
    println!("Press Ctrl+C to stop.");

    let cleanup = tokio::spawn(async move {
        let mut timer = tokio::time::interval(CLEANUP_INTERVAL);
        loop {
            timer.tick().await;
            let now_ms = Utc::now().timestamp_millis();
            if let Err(err) = with_store(&store, move |s| s.delete_expired(now_ms)).await {
                eprintln!("[relay] cleanup failed: {err:#}");
            }
        }
    });
    let party_cleanup = tokio::spawn({
        let parties = Arc::clone(&parties);
        async move {
            let mut timer = tokio::time::interval(PARTY_CLEANUP_INTERVAL);
            loop {
                timer.tick().await;
                parties.sweep(Instant::now());
            }
        }
    });
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown_signal().await;
        // Guests keep their streams open for hours, and the server waits for them.
        parties.stop();
    })
    .await
    .context("Relay server failed")?;
    cleanup.abort();
    party_cleanup.abort();
    println!("\nbside relay stopped.");
    Ok(())
}

/// Runs a store call where it may block.
async fn with_store<T: Send + 'static>(
    store: &Arc<Store>,
    call: impl FnOnce(&Store) -> Result<T> + Send + 'static,
) -> Result<T> {
    let store = Arc::clone(store);
    tokio::task::spawn_blocking(move || call(&store)).await?
}

async fn limit_time(request: Request, next: Next) -> Response {
    match tokio::time::timeout(REQUEST_TIMEOUT, next.run(request)).await {
        Ok(response) => response,
        Err(_) => StatusCode::REQUEST_TIMEOUT.into_response(),
    }
}

// --- For bside -----------------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
pub(super) struct Registered {
    pub badge_id: String,
    pub write_secret: String,
}

/// Registers a slot. Called with the secret of a former slot, it brings that badge id back, so
/// the card in a README works again.
async fn register(
    State(state): State<RelayState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    // Only programs register. A web page could spend the allowance of everyone who visits it.
    if headers.contains_key(header::ORIGIN) {
        return Err(Failure::Forbidden);
    }
    let former = match headers.get(header::AUTHORIZATION) {
        Some(_) => Some(secret_of(&headers)?),
        None => None,
    };
    if let Some(secret) = former.clone() {
        match with_store(&state.store, move |s| s.check(&secret)).await? {
            Err(Refused::Unknown) => {}
            Err(refused) => return Err(refused.into()),
            Ok(()) => {
                let secret = former.expect("checked just now");
                return Ok(registered(StatusCode::OK, &secret));
            }
        }
    }
    let visitor = state.client_ip.of(peer.ip(), &headers);
    state
        .limiter
        .take(network(visitor), Instant::now())
        .map_err(Refused::TooSoon)?;
    let now_ms = Utc::now().timestamp_millis();
    let secret = with_store(&state.store, move |s| s.register(former, now_ms)).await??;
    Ok(registered(StatusCode::CREATED, &secret))
}

fn registered(status: StatusCode, secret: &WriteSecret) -> Response {
    let body = Registered {
        badge_id: secret.badge_id(),
        write_secret: secret.expose().to_string(),
    };
    (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

async fn put_state(
    State(state): State<RelayState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, Failure> {
    let secret = secret_of(&headers)?;
    let update = StateUpdate::parse(&body).map_err(Failure::Invalid)?;
    let now_ms = Utc::now().timestamp_millis();
    with_store(&state.store, move |s| s.update(&secret, &update, now_ms)).await??;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_slot(
    State(state): State<RelayState>,
    headers: HeaderMap,
) -> Result<StatusCode, Failure> {
    let secret = secret_of(&headers)?;
    with_store(&state.store, move |s| s.delete(&secret)).await??;
    Ok(StatusCode::NO_CONTENT)
}

fn secret_of(headers: &HeaderMap) -> Result<WriteSecret, Failure> {
    extract_bearer_token(headers)
        .and_then(Result::ok)
        .and_then(WriteSecret::parse)
        .ok_or(Failure::Refused(Refused::Unknown))
}

// --- For READMEs ---------------------------------------------------------------------------------

async fn now_playing_card(
    State(state): State<RelayState>,
    Path(badge_id): Path<String>,
    Query(query): Query<NowPlayingEmbedQuery>,
) -> Result<Response, Failure> {
    let slot = find_slot(&state, badge_id).await?;
    let now = slot.now.ok_or(Failure::NoCard)?;
    let cover = match &now.cover {
        Some(url) => state.covers.get(url).await,
        None => None,
    };
    let elapsed_ms = Utc::now().timestamp_millis() - slot.now_received_ms;
    let mut card = now.card(elapsed_ms, cover.as_deref());
    if let Some(accent) = query.accent() {
        card.palette.clear();
        card.accent_hex = accent;
    }
    let options = query.options(EmbedTheme::default());
    Ok(card_response(render_now_playing_svg(&card, &options)))
}

async fn now_playing_link(
    State(state): State<RelayState>,
    Path(badge_id): Path<String>,
) -> Result<Response, Failure> {
    let slot = find_slot(&state, badge_id).await?;
    let now = slot.now.ok_or(Failure::NoCard)?;
    Ok(open_track(now.uri.as_deref()))
}

async fn stats_card(
    State(state): State<RelayState>,
    Path(badge_id): Path<String>,
    Query(query): Query<StatsEmbedQuery>,
) -> Result<Response, Failure> {
    let slot = find_slot(&state, badge_id).await?;
    let choice = query.choice(EmbedTheme::default(), DEFAULT_STATS_DAYS);
    let today = Utc::now().date_naive();
    let (mut card, palettes) = slot
        .stats
        .and_then(|stats| stats.card(choice.days, choice.view, choice.metric, today))
        .ok_or(Failure::NoCard)?;
    card.color_artists(&palettes, choice.options.theme);
    Ok(card_response(render_stats_svg(&card, &choice.options)))
}

async fn find_slot(state: &RelayState, badge_id: String) -> Result<Slot, Failure> {
    if !is_badge_id(&badge_id) {
        return Err(Failure::NoCard);
    }
    let now_ms = Utc::now().timestamp_millis();
    with_store(&state.store, move |s| s.slot(&badge_id, now_ms))
        .await?
        .ok_or(Failure::NoCard)
}

fn card_response(svg: String) -> Response {
    let mut response = svg_response(svg);
    let headers = response.headers_mut();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(VIEWER_CACHE),
    );
    headers.insert(EDGE_CACHE_HEADER, HeaderValue::from_static(EDGE_CACHE));
    response
}

// --- Errors --------------------------------------------------------------------------------------

pub(super) const UNKNOWN_SLOT: &str = "unknown_slot";
pub(super) const SLOT_BLOCKED: &str = "slot_blocked";

enum Failure {
    Refused(Refused),
    Invalid(String),
    Forbidden,
    NoCard,
    Internal(anyhow::Error),
}

impl From<Refused> for Failure {
    fn from(refused: Refused) -> Self {
        Self::Refused(refused)
    }
}

impl From<anyhow::Error> for Failure {
    fn from(err: anyhow::Error) -> Self {
        Self::Internal(err)
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let mut wait = None;
        let (status, code, error) = match self {
            Self::Refused(Refused::Unknown) => (
                StatusCode::UNAUTHORIZED,
                UNKNOWN_SLOT,
                "No slot for this write secret".to_string(),
            ),
            Self::Refused(Refused::Blocked) => (
                StatusCode::FORBIDDEN,
                SLOT_BLOCKED,
                "The operator of this relay blocked the slot".to_string(),
            ),
            Self::Refused(Refused::TooSoon(left)) => {
                wait = Some(left.as_secs() + 1);
                (
                    StatusCode::TOO_MANY_REQUESTS,
                    "rate_limited",
                    "Too many requests".to_string(),
                )
            }
            Self::Refused(Refused::Full) => (
                StatusCode::SERVICE_UNAVAILABLE,
                "relay_full",
                "This relay has no free slots".to_string(),
            ),
            Self::Invalid(reason) => (StatusCode::BAD_REQUEST, "invalid_state", reason),
            Self::Forbidden => (
                StatusCode::FORBIDDEN,
                "forbidden_origin",
                "Web pages cannot register slots".to_string(),
            ),
            Self::NoCard => (
                StatusCode::NOT_FOUND,
                "no_card",
                "There is no such card".to_string(),
            ),
            Self::Internal(err) => {
                eprintln!("[relay] {err:#}");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal",
                    "The relay failed to answer".to_string(),
                )
            }
        };
        let body = Json(ApiError {
            error,
            code: Some(code.to_string()),
            retry_after_secs: wait,
        });
        let mut response = (status, [(header::CACHE_CONTROL, "no-store")], body).into_response();
        if let Some(secs) = wait {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(secs));
        }
        response
    }
}
