//! The relay as strangers and a real bside see it.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use chrono::Utc;
use serde_json::{Value, json};
use tokio::sync::watch;
use tower::ServiceExt;

use super::limits::ClientIp;
use super::party::Parties;
use super::server::relay_router;
use super::store::{Refused, Store};
use super::wire::{
    Activity, Artist, MAX_BODY_BYTES, NowPlaying, PlayState, StateUpdate, Stats, pack_palette,
};
use crate::db::{ActivityTotals, ArtistActivity, Database, ListenActivity};
use crate::listen_along::ListenAlongManager;
use crate::spotify::{
    FriendActivity, FriendTrack, FriendUser, NamedUri, PlayerSnapshot, PlayerTrack,
};
use crate::web::embed::palette::Swatch;
use crate::web::embed::stats::{StatsCard, StatsLayout, StatsMetric, StatsView};
use crate::web::embed::svg::{
    EmbedStyle, EmbedTheme, NowPlayingState, StatsRenderOptions, render_stats_svg,
};
use crate::web::live::{AccountProfile, LiveHub};
use crate::web::player_hub::{HubPlayerAdapter, PlayerHub};
use crate::web::router::{RouterOptions, build_router_with_options};
use crate::web::tests::make_temp_db_path;

const DAY_MS: i64 = 24 * 60 * 60 * 1_000;

struct TempStore {
    store: Arc<Store>,
    path: PathBuf,
}

impl Drop for TempStore {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", self.path.display()));
        }
    }
}

fn temp_store(max_slots: usize) -> TempStore {
    let path = make_temp_db_path("relay");
    TempStore {
        store: Arc::new(Store::open(&path, max_slots).unwrap()),
        path,
    }
}

fn relay(temp: &TempStore) -> Router {
    let parties = Arc::new(Parties::new([7; 32], 10));
    relay_router(Arc::clone(&temp.store), parties, ClientIp::default()).unwrap()
}

/// Sends a request from `203.0.113.9` and returns status, headers and body.
async fn call(
    app: &Router,
    method: Method,
    path: &str,
    secret: Option<&str>,
    body: impl Into<Body>,
) -> (StatusCode, axum::http::HeaderMap, String) {
    let peer: SocketAddr = "203.0.113.9:5000".parse().unwrap();
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .extension(ConnectInfo(peer));
    if let Some(secret) = secret {
        request = request.header(header::AUTHORIZATION, format!("Bearer {secret}"));
    }
    let response = app
        .clone()
        .oneshot(request.body(body.into()).unwrap())
        .await
        .unwrap();
    let (parts, body) = response.into_parts();
    let body = axum::body::to_bytes(body, 1024 * 1024).await.unwrap();
    let body = String::from_utf8(body.to_vec()).unwrap();
    (parts.status, parts.headers, body)
}

async fn register(app: &Router) -> (String, String) {
    let (status, _, body) = call(app, Method::POST, "/api/v1/cards/slot", None, "").await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let body: Value = serde_json::from_str(&body).unwrap();
    let field = |name: &str| body[name].as_str().unwrap().to_string();
    (field("badge_id"), field("write_secret"))
}

fn playing(track: &str) -> Value {
    json!({ "now": {
        "state": "playing", "track": track, "artist": "Someone",
        "position_ms": 60_000, "duration_ms": 200_000, "palette": "f99e29ff",
    }})
}

#[tokio::test]
async fn a_slot_is_written_only_with_its_secret_and_gone_when_deleted() {
    let temp = temp_store(10);
    let app = relay(&temp);
    let (badge, secret) = register(&app).await;
    let card = format!("/cards/{badge}/now-playing.svg?theme=light");
    assert_eq!(call(&app, Method::GET, &card, None, "").await.0, 404);

    let hostile = playing("</text><script>alert(1)</script>").to_string();
    let forged = format!("bsr_{}", "A".repeat(43));
    for wrong in [None, Some("bsr_short"), Some(forged.as_str()), Some(&badge)] {
        let put = call(
            &app,
            Method::PUT,
            "/api/v1/cards/state",
            wrong,
            hostile.clone(),
        )
        .await;
        assert_eq!(put.0, StatusCode::UNAUTHORIZED, "{wrong:?}");
        let delete = call(&app, Method::DELETE, "/api/v1/cards/slot", wrong, "").await;
        assert_eq!(delete.0, StatusCode::UNAUTHORIZED, "{wrong:?}");
    }
    let put = call(
        &app,
        Method::PUT,
        "/api/v1/cards/state",
        Some(&secret),
        hostile,
    )
    .await;
    assert_eq!(put.0, StatusCode::NO_CONTENT, "{}", put.2);

    let (status, headers, svg) = call(&app, Method::GET, &card, None, "").await;
    assert_eq!(status, StatusCode::OK);
    assert!(svg.contains("Now playing") && svg.contains("&lt;script&gt;"));
    assert!(!svg.contains("<script"));
    // Camo must ask again every time, Cloudflare may answer for a moment.
    let cache = headers[header::CACHE_CONTROL].to_str().unwrap();
    assert!(cache.contains("no-cache") && !cache.contains("s-maxage"));
    assert_eq!(headers["cloudflare-cdn-cache-control"], "max-age=20");
    // Stats were never sent.
    let stats = format!("/cards/{badge}/stats.svg");
    assert_eq!(call(&app, Method::GET, &stats, None, "").await.0, 404);

    let again = playing("Too soon").to_string();
    let (status, headers, _) = call(
        &app,
        Method::PUT,
        "/api/v1/cards/state",
        Some(&secret),
        again,
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert!(headers.contains_key(header::RETRY_AFTER));

    let on_disk = |text: &str| {
        ["", "-wal"].iter().any(|suffix| {
            let file = format!("{}{suffix}", temp.path.display());
            let bytes = std::fs::read(file).unwrap_or_default();
            bytes.windows(text.len()).any(|w| w == text.as_bytes())
        })
    };
    assert!(on_disk("Someone") && !on_disk(&secret));
    let delete = call(
        &app,
        Method::DELETE,
        "/api/v1/cards/slot",
        Some(&secret),
        "",
    )
    .await;
    assert_eq!(delete.0, StatusCode::NO_CONTENT);
    assert_eq!(call(&app, Method::GET, &card, None, "").await.0, 404);
    assert!(!on_disk("Someone") && !on_disk(&badge));

    // The owner gets the same address back.
    let (status, _, body) = call(&app, Method::POST, "/api/v1/cards/slot", Some(&secret), "").await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(body.contains(&badge));
}

#[tokio::test]
async fn a_click_opens_the_track_and_never_another_site() {
    let temp = temp_store(10);
    let app = relay(&temp);
    let track = "spotify:track:4uLU6hMCjMI75M1A2tKUQC";
    let with_uri = |uri: Value| {
        let mut state = playing("Song");
        state["now"]["uri"] = uri;
        state.to_string()
    };
    // Every card of its own slot, because a slot takes one update in a while.
    let click = async |state: String| {
        let secret = temp.store.register(None, Utc::now().timestamp_millis());
        let secret = secret.unwrap().ok().unwrap();
        let link = format!("/cards/{}/now-playing", secret.badge_id());
        assert_eq!(call(&app, Method::GET, &link, None, "").await.0, 404);
        let put = call(
            &app,
            Method::PUT,
            "/api/v1/cards/state",
            Some(secret.expose()),
            state,
        )
        .await;
        assert_eq!(put.0, StatusCode::NO_CONTENT, "{}", put.2);
        let (status, headers, _) = call(&app, Method::GET, &link, None, "").await;
        assert_eq!(status, StatusCode::FOUND);
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        headers[header::LOCATION].to_str().unwrap().to_string()
    };
    assert_eq!(
        click(with_uri(json!(track))).await,
        "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC"
    );
    // Nothing on Spotify to open, or a bside that does not send the address yet.
    let project = "https://github.com/002love/bside";
    assert_eq!(click(with_uri(Value::Null)).await, project);
    assert_eq!(click(playing("Song").to_string()).await, project);
    let idle = json!({ "now": { "state": "idle" } });
    assert_eq!(click(idle.to_string()).await, project);

    for hostile in [
        "https://example.com",
        "spotify:track:../../example.com/aaaaaaa",
        "spotify:track:4uLU6hMCjMI75M1A2tKUQC\r\nX: y",
        "spotify:user:4uLU6hMCjMI75M1A2tKUQC",
        "spotify:local:Artist:Album:Song:200",
    ] {
        let state = with_uri(json!(hostile));
        assert!(StateUpdate::parse(state.as_bytes()).is_err(), "{hostile}");
    }
}

#[tokio::test]
async fn registering_is_limited_and_closed_to_web_pages() {
    let temp = temp_store(10);
    let app = relay(&temp);
    let from_a_page = Request::post("/api/v1/cards/slot")
        .extension(ConnectInfo(SocketAddr::from(([203, 0, 113, 9], 5000))))
        .header(header::ORIGIN, "https://example.com")
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(from_a_page).await.unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    let (_, secret) = register(&app).await;
    register(&app).await;
    register(&app).await;
    let (status, headers, _) = call(&app, Method::POST, "/api/v1/cards/slot", None, "").await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert!(headers.contains_key(header::RETRY_AFTER));
    // Asking for a slot one already has is not a registration.
    let known = call(&app, Method::POST, "/api/v1/cards/slot", Some(&secret), "").await;
    assert_eq!(known.0, StatusCode::OK);
}

#[tokio::test]
async fn the_relay_serves_nothing_but_cards() {
    let temp = temp_store(10);
    let app = relay(&temp);
    for path in [
        "/",
        "/index.html",
        "/favicon.svg",
        "/api/overview",
        "/api/player",
        "/api/embeds/settings",
        "/embed/now-playing.svg",
        "/embed/overlay",
        "/party/ABCDEFGH",
        "/api/party/room/ABCDEFGH",
        "/cards",
        "/cards/slot",
        "/api/v1/cards",
        "/cards/../api/overview",
        "/cards/abcdefghijkm/now-playing.svg",
        "/cards/abcdefghijkm/now-playing",
        "/cards/%2e%2e/stats.svg",
    ] {
        let (status, _, body) = call(&app, Method::GET, path, None, "").await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
        assert!(!body.contains("<html"), "{path}");
    }
}

#[test]
fn slots_expire_and_the_relay_never_holds_more_than_its_limit() {
    let temp = temp_store(2);
    let store = &temp.store;
    let update = StateUpdate::parse(playing("Song").to_string().as_bytes()).unwrap();
    let start = Utc::now().timestamp_millis();

    let kept = store.register(None, start).unwrap().ok().unwrap();
    store.update(&kept, &update, start).unwrap().unwrap();
    let unused = store.register(None, start).unwrap().ok().unwrap();
    assert_eq!(
        store.register(None, start).unwrap().err(),
        Some(Refused::Full)
    );
    // A slot nobody wrote to makes room after an hour.
    let hour_later = start + DAY_MS / 24;
    let late = store.register(None, hour_later).unwrap().ok().unwrap();
    assert_eq!(store.check(&unused).unwrap(), Err(Refused::Unknown));

    let id = kept.badge_id();
    assert!(store.slot(&id, start + 30 * DAY_MS - 1).unwrap().is_some());
    assert!(store.slot(&id, start + 30 * DAY_MS).unwrap().is_none());
    store
        .update(&late, &update, start + DAY_MS)
        .unwrap()
        .unwrap();
    store.delete_expired(start + 30 * DAY_MS).unwrap();
    assert_eq!(store.check(&kept).unwrap(), Err(Refused::Unknown));
    assert_eq!(store.check(&late).unwrap(), Ok(()));
}

#[test]
fn a_blocked_slot_stays_blocked() {
    let temp = temp_store(10);
    let store = &temp.store;
    let start = Utc::now().timestamp_millis();
    let update = StateUpdate::parse(playing("Song").to_string().as_bytes()).unwrap();
    let secret = store.register(None, start).unwrap().ok().unwrap();
    store.update(&secret, &update, start).unwrap().unwrap();

    assert!(store.set_blocked(&secret.badge_id(), true).unwrap());
    assert!(store.slot(&secret.badge_id(), start).unwrap().is_none());
    let later = start + 60 * DAY_MS;
    store.delete_expired(later).unwrap();
    for refused in [
        store.update(&secret, &update, later).unwrap().err(),
        store.delete(&secret).unwrap().err(),
        store.register(Some(secret.clone()), later).unwrap().err(),
    ] {
        assert_eq!(refused, Some(Refused::Blocked));
    }

    assert!(store.set_blocked(&secret.badge_id(), false).unwrap());
    store.update(&secret, &update, later).unwrap().unwrap();
    assert!(store.slot(&secret.badge_id(), later).unwrap().is_some());
}

#[test]
fn a_relay_never_opens_a_listening_archive() {
    let path = make_temp_db_path("relay-archive");
    drop(Database::open(&path).unwrap());
    assert!(Store::open(&path, 10).is_err());
    let _ = std::fs::remove_file(&path);
}

// --- States --------------------------------------------------------------------------------------

#[test]
fn a_track_that_is_over_was_played_last() {
    let state_after = |now: &NowPlaying, secs: i64| now.card(secs * 1_000, None).state;
    let last = |age_secs| NowPlayingState::LastPlayed { age_secs };
    let track = NowPlaying {
        state: PlayState::Playing,
        position_ms: 60_000,
        duration_ms: 200_000,
        ..Default::default()
    };
    assert_eq!(state_after(&track, 0), NowPlayingState::Playing);
    assert_eq!(track.card(40_000, None).position_ms, 100_000);
    // Over after 140 s; the next track has a moment to arrive.
    assert_eq!(state_after(&track, 160), NowPlayingState::Playing);
    assert_eq!(track.card(160_000, None).position_ms, 200_000);
    assert_eq!(state_after(&track, 200), last(60));

    // Neither a three-hour podcast nor an unknown length keeps a closed laptop playing.
    for duration_ms in [0, 3 * 60 * 60 * 1_000] {
        let endless = NowPlaying {
            duration_ms,
            ..track.clone()
        };
        assert_eq!(state_after(&endless, 10 * 60), NowPlayingState::Playing);
        assert_eq!(state_after(&endless, 60 * 60), last(49 * 60));
    }

    let paused = NowPlaying {
        state: PlayState::Paused,
        age_secs: 60,
        ..track
    };
    assert_eq!(state_after(&paused, 60), NowPlayingState::Paused);
    assert_eq!(state_after(&paused, 60 * 60), last(61 * 60));
}

#[test]
fn a_state_is_cut_bounded_or_refused() {
    let parse = |body: Value| StateUpdate::parse(body.to_string().as_bytes());
    let mut state = playing(&"é".repeat(500));
    state["now"]["position_ms"] = json!(i64::MAX);
    state["now"]["duration_ms"] = json!(i64::MAX);
    state["now"]["age_secs"] = json!(i64::MIN);
    let now = parse(state).unwrap().now.unwrap().unwrap();
    assert_eq!(now.track.chars().count(), 120);
    assert!(now.duration_ms <= DAY_MS && now.position_ms <= DAY_MS && now.age_secs == 0);
    now.card(i64::MAX, None);

    let with = |field: &str, value: Value| {
        let mut state = playing("Song");
        state["now"][field] = value;
        parse(state)
    };
    assert!(with("cover", json!("https://i.scdn.co/image/abc")).is_ok());
    assert!(with("cover", json!("https://example.com/a.jpg")).is_err());
    assert!(with("cover", json!("http://169.254.169.254/latest")).is_err());
    assert!(with("palette", json!("\"/><script>")).is_err());
    assert!(with("palette", json!("f99e29ff".repeat(7))).is_err());
    assert!(with("state", json!("dancing")).is_err());
    assert!(with("position_ms", json!(1e300)).is_err());

    // `null` takes a card down, a missing section leaves it alone.
    let update = parse(json!({ "now": null })).unwrap();
    assert_eq!(update.now, Some(None));
    assert_eq!(update.stats, None);
}

#[tokio::test]
async fn a_body_over_the_limit_is_not_read() {
    let temp = temp_store(10);
    let app = relay(&temp);
    let (_, secret) = register(&app).await;
    let mut body = playing("Song").to_string();
    body.push_str(&" ".repeat(MAX_BODY_BYTES + 1 - body.len()));
    let put = call(
        &app,
        Method::PUT,
        "/api/v1/cards/state",
        Some(&secret),
        body,
    )
    .await;
    assert_eq!(put.0, StatusCode::PAYLOAD_TOO_LARGE);
}

/// Plays by `artists` people, each with their own days, for a window that ends today.
fn activity(artists: usize, name: impl Fn(usize) -> String) -> Activity {
    let end = chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
    let window = |(days, bucket_days): (usize, usize)| {
        let mut activity = ListenActivity::empty(end, days, bucket_days);
        let count = activity.bucket_count();
        activity.artists = (0..artists)
            .map(|artist| {
                // Everyone has a favourite period and metric, so the cards name different people.
                let buckets: Vec<(usize, ActivityTotals)> = (0..count)
                    .filter(|bucket| (bucket * 7 + artist * 3) % 5 < 3)
                    .map(|bucket| {
                        let weight = 1 + (bucket * 13 + artist * 31 + days) % 47;
                        let plays = weight as i64;
                        let minutes = plays * (1 + (artist * 17 % 11) as i64);
                        let totals = ActivityTotals {
                            plays,
                            listened_ms: minutes * 60_000,
                            tracks: 1 + (weight * (artist * 5 % 9)) as i64 / 4,
                        };
                        (bucket, totals)
                    })
                    .collect();
                let sum = |of: fn(&ActivityTotals) -> i64| buckets.iter().map(|b| of(&b.1)).sum();
                ArtistActivity {
                    name: name(artist),
                    cover_url: None,
                    totals: ActivityTotals {
                        plays: sum(|t| t.plays),
                        listened_ms: sum(|t| t.listened_ms),
                        tracks: sum(|t| t.tracks),
                    },
                    buckets,
                }
            })
            .collect();
        activity.artists.sort_by_key(|artist| -artist.totals.plays);
        activity
    };
    let [week, month, _, quarter_days] = Activity::WINDOWS.map(window);
    // The same quarter in weeks, counted back from today.
    let mut quarter_weeks = ListenActivity::empty(end, 90, 7);
    quarter_weeks.artists = quarter_days.artists.clone();
    for artist in &mut quarter_weeks.artists {
        let mut weeks: Vec<(usize, ActivityTotals)> = Vec::new();
        for (day, totals) in std::mem::take(&mut artist.buckets) {
            let week = 12 - (89 - day) / 7;
            if weeks.last().is_none_or(|(last, _)| *last != week) {
                weeks.push((week, ActivityTotals::default()));
            }
            let sum = &mut weeks.last_mut().unwrap().1;
            sum.plays += totals.plays;
            sum.listened_ms += totals.listened_ms;
            sum.tracks += totals.tracks;
        }
        artist.buckets = weeks;
    }
    Activity {
        week,
        month,
        quarter_weeks,
        quarter_days,
    }
}

fn palettes(activity: &Activity) -> Vec<Vec<Swatch>> {
    let swatch = |hex: String, share| Swatch { hex, share };
    (0..activity.named_artists().len())
        .map(|i| {
            vec![
                swatch(format!("#{:02x}40{:02x}", i * 37 % 256, 255 - i * 3), 0.6),
                swatch(format!("#20{:02x}30", i * 91 % 256), 0.4),
            ]
        })
        .collect()
}

/// Sends stats through the wire and the relay's checks.
fn sent(stats: Stats) -> Stats {
    let update = StateUpdate {
        now: None,
        stats: Some(Some(stats)),
    };
    let body = serde_json::to_vec(&update).unwrap();
    StateUpdate::parse(&body).unwrap().stats.unwrap().unwrap()
}

#[test]
fn the_relay_draws_the_same_stats_as_bside_for_every_choice() {
    let activity = activity(40, |i| format!("Artist {i}"));
    let palettes = palettes(&activity);
    let names = activity.named_artists();
    let stats = sent(activity.fit(&palettes, &None).unwrap());
    let today = stats.end;

    for days in [7, 30, 90] {
        for metric in [StatsMetric::Plays, StatsMetric::Time, StatsMetric::Tracks] {
            for (style, layout, compact) in [
                (EmbedStyle::Native, StatsLayout::Calendar, false),
                (EmbedStyle::Native, StatsLayout::Bars, false),
                (EmbedStyle::Native, StatsLayout::Calendar, true),
                (EmbedStyle::Scarf, StatsLayout::Calendar, false),
            ] {
                let view = style.stats_view(days, layout, compact);
                let own = match (days, view.bucket_days(days)) {
                    (7, _) => &activity.week,
                    (30, _) => &activity.month,
                    (_, 7) => &activity.quarter_weeks,
                    _ => &activity.quarter_days,
                };
                let options = StatsRenderOptions {
                    style,
                    theme: EmbedTheme::Dark,
                };
                let mut here = StatsCard::new(own, view, metric);
                let own_palettes: Vec<Vec<Swatch>> = here
                    .artists
                    .iter()
                    .map(|a| names.iter().position(|n| n.name == a.name).unwrap())
                    .map(|i| palettes[i].clone())
                    .collect();
                here.color_artists(&own_palettes, options.theme);

                let (mut there, sent_palettes) = stats.card(days, view, metric, today).unwrap();
                there.color_artists(&sent_palettes, options.theme);
                assert_eq!(
                    render_stats_svg(&there, &options),
                    render_stats_svg(&here, &options),
                    "{style:?}, {days} days, {metric:?}, {view:?}"
                );
            }
        }
    }
}

#[test]
fn old_stats_do_not_claim_to_be_from_today() {
    let activity = activity(5, |i| format!("Artist {i}"));
    let stats = sent(activity.fit(&palettes(&activity), &None).unwrap());
    let options = StatsRenderOptions {
        style: EmbedStyle::Native,
        theme: EmbedTheme::Dark,
    };
    let draw = |days_later: i64| {
        let today = stats.end + chrono::Duration::days(days_later);
        let (card, _) = stats
            .card(30, StatsView::Columns, StatsMetric::Plays, today)
            .unwrap();
        render_stats_svg(&card, &options)
    };
    // Time zones make a day of difference, in both directions.
    for days_later in [-1, 0, 1] {
        assert!(draw(days_later).contains("in the last 30 days"));
    }
    let old = draw(2);
    assert!(old.contains("in the 30 days to 22 Dec") && !old.contains("Today"));
}

#[test]
fn stats_of_a_heavy_listener_fit_into_one_update() {
    // More artists than the cards can name, all with long names in a wide script.
    let activity = activity(300, |i| format!("{i} {}", "東京事変".repeat(30)));
    let swatches = vec![
        Swatch {
            hex: "#f99e29".into(),
            share: 0.2,
        };
        6
    ];
    let palettes = vec![swatches.clone(); activity.named_artists().len()];
    let now = Some(Some(NowPlaying {
        state: PlayState::Playing,
        track: "東".repeat(120),
        artist: "京".repeat(120),
        palette: pack_palette(&swatches, 6),
        ..Default::default()
    }));
    let stats = activity.fit(&palettes, &now).expect("fits");
    assert!(stats.artists.len() > 20, "{}", stats.artists.len());
    let update = StateUpdate {
        now,
        stats: Some(Some(stats)),
    };
    let body = serde_json::to_vec(&update).unwrap();
    assert!(body.len() <= MAX_BODY_BYTES, "{}", body.len());
    StateUpdate::parse(&body).unwrap();
}

#[test]
fn stats_that_would_not_draw_are_refused() {
    let activity = activity(20, |i| format!("Artist {i}"));
    let good = activity.fit(&palettes(&activity), &None).unwrap();
    let good = serde_json::to_value(StateUpdate {
        now: None,
        stats: Some(Some(good)),
    })
    .unwrap();
    let parse = |body: &Value| StateUpdate::parse(body.to_string().as_bytes());
    assert!(parse(&good).is_ok());

    let broken = |path: &str, value: Value| {
        let mut body = good.clone();
        *body.pointer_mut(path).expect(path) = value;
        assert!(parse(&body).is_err(), "{path}");
    };
    broken("/stats/end", json!("+262142-12-31"));
    broken("/stats/artists", json!([]));
    broken(
        "/stats/artists",
        json!(vec![Artist("A".into(), String::new()); 500]),
    );
    broken("/stats/artists/0/1", json!("red"));
    broken("/stats/plays/month/n", json!("AAAA"));
    broken("/stats/plays/month/n", json!("<svg>"));
    broken("/stats/time/tops/a/0", json!(400));
    broken("/stats/tracks/week/a", json!([0, 0, 0, 0, 0, 0, 0]));
}

// --- With a real bside ---------------------------------------------------------------------------

fn listen(user: &str, track: &str, artist: &str, at_ms: i64) -> FriendActivity {
    let artist = NamedUri {
        uri: format!("spotify:artist:{artist}"),
        name: artist.to_string(),
    };
    FriendActivity {
        timestamp: at_ms,
        playing: false,
        user: FriendUser {
            uri: format!("spotify:user:{user}"),
            name: user.to_string(),
            image_url: None,
        },
        track: FriendTrack {
            uri: format!("spotify:track:{track}"),
            name: track.to_string(),
            artist: Some(artist.clone()),
            artists: vec![artist],
            duration_ms: Some(180_000),
            ..Default::default()
        },
    }
}

#[tokio::test]
async fn bside_shares_only_the_owner_and_only_while_turned_on() {
    let temp = temp_store(10);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay_url = format!("http://{}", listener.local_addr().unwrap());
    let service = relay(&temp).into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move { axum::serve(listener, service).await });

    let db_path = make_temp_db_path("relay-client");
    let now_ms = Utc::now().timestamp_millis();
    {
        let db = Database::open(&db_path).unwrap();
        for play in [
            FriendActivity {
                track: FriendTrack {
                    uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC".to_string(),
                    ..listen("owner", "OwnTrack", "OwnArtist", 0).track
                },
                ..listen("owner", "OwnTrack", "OwnArtist", now_ms - 3_600_000)
            },
            listen("friend", "FriendTrack", "FriendArtist", now_ms - 60_000),
        ] {
            db.insert_listen(&play).unwrap();
        }
    }
    let live = Arc::new(LiveHub::new(15, true));
    let player = Arc::new(PlayerHub::new(true));
    let (_shutdown, until) = watch::channel(false);
    let bside = build_router_with_options(
        db_path.clone(),
        db_path.with_extension("cache"),
        Arc::clone(&live),
        Arc::clone(&player),
        Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
            Arc::clone(&player),
        )))),
        RouterOptions {
            relay_until: Some(until),
            ..Default::default()
        },
    );
    let settings = async |patch: Value| -> Value {
        let request = Request::put("/api/embeds/settings")
            .header(header::HOST, "127.0.0.1:8787")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(patch.to_string()))
            .unwrap();
        let response = bside.clone().oneshot(request).await.unwrap();
        let body = axum::body::to_bytes(response.into_body(), 64 * 1024).await;
        serde_json::from_slice(&body.unwrap()).unwrap()
    };
    let fetch = async |url: String| {
        let response = reqwest::get(url).await.unwrap();
        (response.status().as_u16(), response.text().await.unwrap())
    };
    let click = async |base: &str| {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let answer = http.get(format!("{base}/now-playing")).send().await;
        let location = answer.unwrap().headers()[header::LOCATION].clone();
        location.to_str().unwrap().to_string()
    };
    let slots = || {
        let conn = rusqlite::Connection::open(&temp.path).unwrap();
        conn.query_row("SELECT COUNT(*) FROM card_slots", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };

    // Off by default: knowing a relay is not enough to talk to it.
    live.set_account_profile(Some(AccountProfile {
        user_uri: "spotify:user:owner".to_string(),
        username: "owner".to_string(),
        display_name: "Owner".to_string(),
        image_url: None,
    }))
    .await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let answer = settings(json!({ "relay_url": relay_url })).await;
    assert_eq!(answer["relay"]["card_base_url"], Value::Null);
    assert_eq!(slots(), 0);

    let answer = settings(json!({ "relay_enabled": true })).await;
    let base = answer["relay"]["card_base_url"]
        .as_str()
        .expect("a slot")
        .to_string();
    assert!(base.starts_with(&format!("{relay_url}/cards/")), "{base}");
    assert!(
        !answer.to_string().contains("bsr_"),
        "the secret stays here"
    );
    let (status, now) = fetch(format!("{base}/now-playing.svg")).await;
    assert_eq!(status, 200);
    assert!(now.contains("OwnTrack") && now.contains("Last played 1 hour ago"));
    assert_eq!(
        click(&base).await,
        "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC"
    );
    let (status, stats) = fetch(format!("{base}/stats.svg?days=7")).await;
    assert_eq!(status, 200);
    assert!(stats.contains("1 play in the last 7 days") && stats.contains("OwnArtist"));
    {
        let conn = rusqlite::Connection::open(&temp.path).unwrap();
        let stored: String = conn
            .query_row("SELECT now_json || stats_json FROM card_slots", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(stored.contains("OwnArtist") && !stored.contains("Friend"));
    }

    // Off deletes the slot before the settings answer, and on brings the same address back.
    let answer = settings(json!({ "relay_enabled": false })).await;
    assert_eq!(answer["relay"]["card_base_url"], Value::Null);
    assert_eq!(slots(), 0);
    player
        .publish(PlayerSnapshot {
            is_playing: true,
            position_ms: 30_000,
            position_timestamp_ms: Utc::now().timestamp_millis(),
            duration_ms: 180_000,
            track: Some(PlayerTrack {
                uri: "spotify:local:LiveArtist::LiveTrack:180".to_string(),
                name: "LiveTrack".to_string(),
                artists: Vec::new(),
                all_artists: "LiveArtist".to_string(),
                album: None,
                cover_url: None,
                duration_ms: 180_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            ..Default::default()
        })
        .await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(slots(), 0, "a new track wakes nothing while it is off");

    let answer = settings(json!({ "relay_enabled": true, "show_stats": false })).await;
    assert_eq!(answer["relay"]["card_base_url"], json!(base));
    let (_, now) = fetch(format!("{base}/now-playing.svg")).await;
    assert!(now.contains("LiveTrack") && now.contains("Now playing"));
    // A file of one's own is not on Spotify, and its path is nobody's business.
    assert_eq!(click(&base).await, "https://github.com/002love/bside");
    assert_eq!(fetch(format!("{base}/stats.svg")).await.0, 404);

    // Blocking wipes the slot, so there is nothing left to delete or to warn about.
    let badge_id = base.rsplit('/').next().unwrap();
    assert!(temp.store.set_blocked(badge_id, true).unwrap());
    let answer = settings(json!({ "relay_enabled": false })).await;
    assert_eq!(answer["relay"]["error"], Value::Null);
    let answer = settings(json!({ "relay_enabled": true })).await;
    assert_eq!(answer["relay"]["card_base_url"], Value::Null);
    let error = answer["relay"]["error"].as_str().unwrap();
    assert!(error.contains("blocked"), "{error}");

    let _ = std::fs::remove_file(&db_path);
}
