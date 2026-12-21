use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use chrono::Utc;
use futures_util::StreamExt;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::dataset::{Catalog, OWNER};
use super::seed::local_date;
use super::*;

fn temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "bside-demo-test-{label}-{}-{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

async fn request(
    app: &Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    // The router rejects requests without a localhost/IP Host header (DNS-rebinding guard).
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::HOST, "127.0.0.1:8787");
    let body = match body {
        Some(v) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let resp = app
        .clone()
        .oneshot(builder.body(body).unwrap())
        .await
        .expect("router response");
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), 16 * 1024 * 1024)
        .await
        .expect("read body");
    let json: Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "{uri} returned invalid JSON ({e}): {}",
            String::from_utf8_lossy(&bytes)
        )
    });
    (status, json)
}

async fn get(app: &Router, uri: &str) -> Value {
    let (status, json) = request(app, Method::GET, uri, None).await;
    assert_eq!(status, StatusCode::OK, "GET {uri} -> {json}");
    json
}

async fn post(app: &Router, uri: &str, body: Value) -> (StatusCode, Value) {
    request(app, Method::POST, uri, Some(body)).await
}

fn table_rows(db_path: &std::path::Path, sql: &str) -> Vec<String> {
    let conn = rusqlite::Connection::open(db_path).expect("open sqlite");
    let mut stmt = conn.prepare(sql).expect("prepare");
    let cols = stmt.column_count();
    stmt.query_map([], |row| {
        let mut parts = Vec::with_capacity(cols);
        for i in 0..cols {
            let v: rusqlite::types::Value = row.get(i)?;
            parts.push(format!("{v:?}"));
        }
        Ok(parts.join("|"))
    })
    .expect("query")
    .collect::<Result<Vec<_>, _>>()
    .expect("rows")
}

fn archive_fingerprint(db_path: &std::path::Path) -> Vec<Vec<String>> {
    [
        "SELECT * FROM listens ORDER BY id",
        "SELECT * FROM presence_sessions ORDER BY id",
        "SELECT * FROM friend_profiles ORDER BY user_uri",
        "SELECT * FROM friend_public_playlists ORDER BY user_uri, playlist_uri",
        "SELECT * FROM profile_events ORDER BY id",
        "SELECT * FROM user_social_edges ORDER BY owner_uri, relation_type, target_uri",
    ]
    .iter()
    .map(|sql| table_rows(db_path, sql))
    .collect()
}

/// "Now" for every archive generated here.
static ANCHOR_MS: LazyLock<i64> = LazyLock::new(|| Utc::now().timestamp_millis());

/// Generating an archive takes seconds in a debug build, so the tests share one and each
/// runtime starts from its own copy of the database file.
static ARCHIVE: LazyLock<(Vec<u8>, DemoDataset)> = LazyLock::new(|| {
    let dir = temp_dir("shared");
    let db_path = dir.join("history.db");
    let dataset = generate_dataset(&db_path, DEFAULT_SEED, *ANCHOR_MS).expect("generate dataset");
    let db = std::fs::read(&db_path).expect("read archive");
    let _ = std::fs::remove_dir_all(&dir);
    (db, dataset)
});

#[test]
fn same_seed_generates_identical_archives_and_other_seeds_differ() {
    let anchor_ms = *ANCHOR_MS;
    let dir = temp_dir("determinism");
    let a = dir.join("a.db");
    let b = dir.join("b.db");

    generate_dataset(&a, DEFAULT_SEED, anchor_ms).expect("generate a");
    std::fs::write(&b, &ARCHIVE.0).expect("copy the shared archive");

    let fp_a = archive_fingerprint(&a);
    let fp_b = archive_fingerprint(&b);
    for (table_a, table_b) in fp_a.iter().zip(fp_b.iter()) {
        assert!(!table_a.is_empty());
        assert_eq!(table_a, table_b);
    }

    // The music is the same real catalog for every seed; IDs and the circle's taste differ.
    let today = local_date(anchor_ms);
    let cat_42 = Catalog::generate(42, today);
    let cat_43 = Catalog::generate(43, today);
    let titles = |c: &Catalog| c.tracks.iter().map(|t| t.name.clone()).collect::<Vec<_>>();
    let uris = |c: &Catalog| c.tracks.iter().map(|t| t.uri.clone()).collect::<Vec<_>>();
    assert_eq!(titles(&cat_42), titles(&cat_43));
    assert_eq!(uris(&cat_42), uris(&Catalog::generate(42, today)));
    assert_ne!(uris(&cat_42), uris(&cat_43));
    assert_ne!(cat_42.people[0].uri, cat_43.people[0].uri);
    assert_ne!(cat_42.people[1].liked, cat_43.people[1].liked);

    // Shape of the catalog matches the brief.
    assert_eq!(cat_42.people.len(), 10);
    assert!(cat_42.artists.iter().filter(|a| !a.guest).count() >= 40);
    assert!(
        (600..=900).contains(&cat_42.tracks.len()),
        "{} tracks",
        cat_42.tracks.len()
    );
    assert!(
        cat_42
            .tracks
            .iter()
            .any(|t| t.name == "Do I Wanna Know?" && t.hit)
    );
    assert!(
        cat_42
            .albums
            .iter()
            .all(|a| a.cover.starts_with("https://"))
    );
    // Display names look like real Spotify profiles, not "First Last".
    assert!(
        cat_42
            .people
            .iter()
            .all(|p| !p.name.contains(' ') || !p.name.chars().next().unwrap().is_uppercase())
    );
    let ids: HashSet<&str> = cat_42.tracks.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids.len(), cat_42.tracks.len());
    assert!(
        cat_42
            .tracks
            .iter()
            .all(|t| t.uri.starts_with("spotify:track:") && t.id.len() == 22)
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn prepare_db_path_only_overwrites_demo_archives() {
    let dir = temp_dir("prepare");
    let missing = dir.join("missing.db");
    assert!(prepare_db_path(&missing).is_ok());

    let real = dir.join("real.db");
    drop(Database::open(&real).expect("open real"));
    let err = prepare_db_path(&real).expect_err("must refuse a non-demo archive");
    assert!(err.to_string().contains("refusing to overwrite"));
    assert!(real.exists());

    let demo = dir.join("demo.db");
    {
        let db = Database::open(&demo).expect("open demo");
        db.conn
            .execute(
                "INSERT INTO schema_meta (key, value) VALUES (?1, '1')",
                [seed::DEMO_MARKER_KEY],
            )
            .expect("mark demo");
    }
    prepare_db_path(&demo).expect("demo archive can be regenerated");
    assert!(!demo.exists());

    let _ = std::fs::remove_dir_all(&dir);
}

async fn start_runtime(label: &str) -> (PathBuf, DemoRuntime) {
    let dir = temp_dir(label);
    let db_path = dir.join("history.db");
    let (db, shared) = &*ARCHIVE;
    std::fs::write(&db_path, db).expect("copy the shared archive");
    let dataset = DemoDataset {
        catalog: Arc::clone(&shared.catalog),
        report: shared.report.clone(),
        art: Arc::clone(&shared.art),
        images: Arc::clone(&shared.images),
    };
    let runtime = DemoRuntime::start(dataset, db_path, dir.join("demo-cache"), 1.0).await;
    (dir, runtime)
}

#[tokio::test]
async fn demo_api_endpoints_return_rich_wellformed_data() {
    let (dir, rt) = start_runtime("api").await;
    let app = rt.router(AllowedHosts::default());
    let owner = rt.catalog.owner().clone();

    let auth = get(&app, "/api/auth/status").await;
    assert_eq!(auth["authenticated"], true);
    assert_eq!(auth["account_profile"]["display_name"], owner.name.as_str());

    let live = get(&app, "/api/live").await;
    assert_eq!(live["status"], "live");
    assert_eq!(live["connected"], true);
    assert_eq!(live["transport"], "dealer_push");
    let friends = live["friends"].as_array().unwrap();
    assert_eq!(friends.len(), 10);
    let playing = friends.iter().filter(|f| f["playing"] == true).count();
    assert!((5..=7).contains(&playing), "{playing} playing");
    assert_eq!(friends.iter().filter(|f| f["is_self"] == true).count(), 1);
    assert!(
        friends
            .iter()
            .all(|f| f["cover_url"].as_str().unwrap().starts_with("/demo-art/"))
    );

    let overview = get(&app, "/api/overview?days=30").await;
    let stats = &overview["stats"];
    assert!(stats["total_plays"].as_i64().unwrap() > 3_000);
    assert!(stats["skipped_plays"].as_i64().unwrap() > 0);
    assert!(stats["session_count"].as_i64().unwrap() > 100);
    assert!(stats["current_streak_days"].as_i64().unwrap() >= 7);
    assert_eq!(stats["heatmap_grid"].as_array().unwrap().len(), 7);
    let heat_total: i64 = stats["heatmap_grid"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|row| row.as_array().unwrap().iter().map(|v| v.as_i64().unwrap()))
        .sum();
    assert_eq!(heat_total, stats["total_plays"].as_i64().unwrap());
    assert!(stats["release_decades"].as_array().unwrap().len() >= 4);
    assert_eq!(overview["friends_summary"].as_array().unwrap().len(), 10);
    assert_eq!(overview["recent_listens"].as_array().unwrap().len(), 10);

    let summary = get(&app, "/api/friends").await;
    let summary = summary.as_array().unwrap();
    assert_eq!(summary.len(), 10);
    assert_eq!(summary.iter().filter(|f| f["is_self"] == true).count(), 1);
    assert!(summary.iter().any(|f| f["is_live"] == true));

    let history = get(&app, "/api/history?limit=200").await;
    assert!(history["total"].as_i64().unwrap() > 10_000);
    assert_eq!(history["items"].as_array().unwrap().len(), 200);
    assert_eq!(history["has_more"], true);
    let repeats = table_rows(
        &rt.db_path,
        "SELECT COUNT(*) FROM listens WHERE inferred_repeat = 1",
    );
    assert_ne!(repeats[0], "Integer(0)");

    let contexts = get(&app, "/api/contexts?days=30").await;
    let types: HashSet<&str> = contexts
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["context_type"].as_str().unwrap())
        .collect();
    for expected in ["album", "playlist", "liked_songs", "dj", "artist"] {
        assert!(types.contains(expected), "missing context type {expected}");
    }
    let private = get(&app, "/api/contexts?days=30&private_only=true").await;
    let private = private.as_array().unwrap();
    assert!(private.iter().all(|c| c["is_private"] == true));
    assert!(private.iter().any(|c| c["context_type"] == "playlist"));

    let maya = &rt.catalog.people[1];
    let liked_uri = format!("{}:collection", maya.uri);
    let rebuilt = get(&app, &format!("/api/rebuild?days=30&context={liked_uri}")).await;
    let rebuilt = rebuilt.as_array().unwrap();
    assert!(
        rebuilt.len() >= 25,
        "liked songs rebuild has {} tracks",
        rebuilt.len()
    );
    assert!(rebuilt[0]["play_count"].as_i64().unwrap() >= 5);
    let private_playlist = rt
        .catalog
        .playlists
        .iter()
        .find(|p| p.owner == 1 && !p.public)
        .unwrap();
    let rebuilt_private = get(
        &app,
        &format!("/api/rebuild?context={}", private_playlist.uri),
    )
    .await;
    assert!(rebuilt_private.as_array().unwrap().len() >= 15);

    let overlap = get(&app, "/api/overlap?days=30").await;
    assert_eq!(overlap["friend_pairs"].as_array().unwrap().len(), 45);
    assert_eq!(overlap["trendsetter_leaderboard"][0][0], "maya");
    assert!(!overlap["shared_tracks"].as_array().unwrap().is_empty());
    let top = &overlap["friend_pairs"][0];
    assert!(top["compatibility_score"].as_f64().unwrap() > 0.6);
    assert!(
        !top["bridge_for_a"]["shared_artist_tracks"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let profiles = get(&app, "/api/profiles").await;
    let profiles = profiles.as_array().unwrap();
    assert_eq!(profiles.len(), 10);
    assert_eq!(profiles.iter().filter(|p| p["is_self"] == true).count(), 1);
    assert!(
        profiles
            .iter()
            .all(|p| !p["public_playlists"].as_array().unwrap().is_empty())
    );
    assert!(profiles.iter().all(|p| {
        p["image_url"]
            .as_str()
            .unwrap()
            .starts_with("/demo-art/avatar/")
    }));

    let changes = get(&app, "/api/changes?days=90&limit=1000").await;
    let kinds: HashSet<&str> = changes
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["event_type"].as_str().unwrap())
        .collect();
    for expected in [
        "rename",
        "followers",
        "playlist_added",
        "playlist_removed",
        "recent_artist",
        "follower_added",
        "follower_removed",
        "following_added",
    ] {
        assert!(
            kinds.contains(expected),
            "missing changelog event {expected}"
        );
    }

    let social = get(&app, "/api/social?days=30").await;
    assert_eq!(social["user_uri"], owner.uri.as_str());
    assert!(social["followers"].as_array().unwrap().len() >= 9);
    assert!(social["counts"]["mutuals"].as_i64().unwrap() >= 5);
    let with_artists = get(&app, "/api/social?days=30&include_artists=true").await;
    assert!(
        with_artists["following"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["target_type"] == "artist")
    );

    let network = get(&app, "/api/social/network?days=30").await;
    assert_eq!(network["tracked_user_count"], 10);
    assert!(network["connections"].as_array().unwrap().len() >= 25);

    let player = get(&app, "/api/player").await;
    assert_eq!(player["connected"], true);
    assert_eq!(player["is_playing"], true);
    assert_eq!(player["devices"].as_array().unwrap().len(), 3);
    assert!(!player["queue_next"].as_array().unwrap().is_empty());
    let cover = player["track"]["cover_url"].as_str().unwrap().to_string();

    let devices = get(&app, "/api/player/devices").await;
    assert_eq!(devices["active_device_id"], "demo-dev-macbook");

    let la = get(&app, "/api/listen-along").await;
    assert_eq!(la["status"], "idle");

    let art = app
        .clone()
        .oneshot(
            Request::builder()
                .header(header::HOST, "127.0.0.1:8787")
                .uri(cover.as_str())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(art.status(), StatusCode::OK);
    assert_eq!(art.headers()[header::CONTENT_TYPE], "image/svg+xml");
    let missing_art = app
        .clone()
        .oneshot(
            Request::builder()
                .header(header::HOST, "127.0.0.1:8787")
                .uri("/demo-art/album/nope.svg")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_art.status(), StatusCode::NOT_FOUND);

    // SSE streams emit the live snapshot immediately.
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .header(header::HOST, "127.0.0.1:8787")
                .uri("/api/live/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let mut stream = resp.into_body().into_data_stream();
    let chunk = tokio::time::timeout(Duration::from_secs(5), stream.next())
        .await
        .expect("sse timeout")
        .expect("sse chunk")
        .expect("sse bytes");
    let text = String::from_utf8_lossy(&chunk);
    assert!(text.contains("event: snapshot"));
    assert!(text.contains("\"status\":\"live\""));

    // The SPA is still served for client-side routes.
    let spa = app
        .clone()
        .oneshot(
            Request::builder()
                .header(header::HOST, "127.0.0.1:8787")
                .uri("/overlap")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(spa.status(), StatusCode::OK);

    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn demo_player_listen_along_and_auth_are_simulated() {
    let (dir, rt) = start_runtime("interactive").await;
    let app = rt.router(AllowedHosts::default());

    // Auth never reaches Spotify: login is a no-op and sign-out is refused.
    let (status, login) = post(&app, "/api/auth/login", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(login["started"], false);
    let (status, logout) = post(&app, "/api/auth/logout", json!({})).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(logout["code"], "demo_mode");
    assert_eq!(get(&app, "/api/auth/status").await["authenticated"], true);
    let (status, refreshed) = post(&app, "/api/live/refresh", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(refreshed["status"], "live");

    // Player controls.
    let (status, paused) = post(&app, "/api/player/toggle", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{paused}");
    assert_eq!(paused["action"], "paused");
    assert_eq!(paused["player"]["is_paused"], true);
    let (_, resumed) = post(&app, "/api/player/toggle", json!({})).await;
    assert_eq!(resumed["action"], "resumed");
    assert_eq!(resumed["player"]["is_playing"], true);

    let before = get(&app, "/api/player").await["track"]["uri"].clone();
    let (_, next) = post(&app, "/api/player/next", json!({})).await;
    assert_ne!(next["player"]["track"]["uri"], before);
    let (_, prev) = post(&app, "/api/player/previous", json!({})).await;
    assert_eq!(prev["player"]["track"]["uri"], before);

    let (_, seek) = post(&app, "/api/player/seek", json!({ "position_ms": 60_000 })).await;
    assert_eq!(seek["position_ms"], 60_000);
    let (_, vol) = post(&app, "/api/player/volume", json!({ "volume_percent": 42 })).await;
    assert_eq!(vol["volume_percent"], 42);
    assert_eq!(vol["player"]["devices"][0]["volume_percent"], 42);
    let (status, bad_vol) =
        post(&app, "/api/player/volume", json!({ "volume_percent": 150 })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(bad_vol["code"], "invalid_input");
    let (_, shuffle) = post(&app, "/api/player/shuffle", json!({ "enabled": false })).await;
    assert_eq!(shuffle["player"]["shuffle"], false);
    let (_, repeat) = post(&app, "/api/player/repeat", json!({ "mode": "track" })).await;
    assert_eq!(repeat["player"]["repeat_mode"], "track");

    let queued = rt.catalog.tracks[5].uri.clone();
    let (_, queue) = post(&app, "/api/player/queue", json!({ "track_uri": queued })).await;
    assert_eq!(queue["player"]["queue_next"][0]["uri"], queued.as_str());
    let (status, _) = post(
        &app,
        "/api/player/queue",
        json!({ "track_uri": "spotify:track:unknown" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (_, transfer) = post(
        &app,
        "/api/player/transfer",
        json!({ "device_id": "demo-dev-living-room", "play": true }),
    )
    .await;
    assert_eq!(
        transfer["player"]["active_device_id"],
        "demo-dev-living-room"
    );
    let target_track = rt.catalog.tracks[9].uri.clone();
    let (_, played) = post(
        &app,
        "/api/player/play",
        json!({ "track_uri": target_track }),
    )
    .await;
    assert_eq!(played["player"]["track"]["uri"], target_track.as_str());
    assert_eq!(played["device_id"], "demo-dev-living-room");

    // Listen Along follows a live friend and keeps following their track changes.
    let live = get(&app, "/api/live").await;
    let host = live["friends"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["playing"] == true && f["is_self"] == false)
        .cloned()
        .expect("a friend on air");
    let host_uri = host["user_uri"].as_str().unwrap().to_string();
    let (status, started) = post(
        &app,
        "/api/listen-along/start",
        json!({ "user_uri": host_uri }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{started}");
    assert_eq!(started["status"], "synced");
    assert_eq!(started["target"]["user_uri"], host_uri.as_str());
    assert_eq!(
        get(&app, "/api/player").await["track"]["uri"],
        host["track_uri"]
    );

    let host_idx = rt
        .catalog
        .people
        .iter()
        .position(|p| p.uri == host_uri)
        .unwrap();
    let now = Utc::now().timestamp_millis();
    rt.sim.force_track_change(host_idx, now).await;
    rt.sim.step(now).await;
    let host_after = get(&app, "/api/live").await["friends"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["user_uri"] == host_uri.as_str())
        .cloned()
        .unwrap();
    assert_ne!(host_after["track_uri"], host["track_uri"]);
    let la = get(&app, "/api/listen-along").await;
    assert_eq!(la["status"], "synced");
    assert_eq!(la["sync_count"], 2);
    assert_eq!(
        get(&app, "/api/player").await["track"]["uri"],
        host_after["track_uri"]
    );

    let (status, resynced) = post(&app, "/api/listen-along/resync", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resynced["status"], "synced");
    let (status, settings) = request(
        &app,
        Method::PATCH,
        "/api/listen-along/settings",
        Some(json!({ "drift_threshold_ms": 8000 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["settings"]["drift_threshold_ms"], 8000);
    let (_, stopped) = post(
        &app,
        "/api/listen-along/stop",
        json!({ "pause_playback": true }),
    )
    .await;
    assert_eq!(stopped["status"], "idle");
    assert_eq!(get(&app, "/api/player").await["is_paused"], true);

    // Demo lyrics endpoint serves synced lyrics for the active demo track offline.
    let lyrics = get(&app, "/api/player/lyrics").await;
    assert_eq!(lyrics["sync_type"], "synced");
    assert_eq!(lyrics["source"], "demo");
    assert!(
        lyrics["lines"]
            .as_array()
            .is_some_and(|lines| lines.len() >= 10)
    );

    // An hour of simulated time keeps 4-6 friends on air and keeps logging plays.
    let count_listens = || table_rows(&rt.db_path, "SELECT COUNT(*) FROM listens")[0].clone();
    let listens_before = count_listens();
    for minute in 1..=60 {
        let t = now + minute * 60_000;
        rt.sim.step(t).await;
        let on_air = rt.sim.on_air().await.len();
        assert!(
            (4..=6).contains(&on_air),
            "minute {minute}: {on_air} friends on air"
        );
    }
    assert_ne!(count_listens(), listens_before);
    assert!(rt.catalog.people.len() > OWNER);

    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn party_queue_works_end_to_end_in_demo_mode() {
    let (dir, rt) = start_runtime("party").await;
    let app = rt.router(AllowedHosts::default());

    // Start party room as host
    let (status, started) = post(
        &app,
        "/api/party/start",
        json!({
            "room_name": "Demo House Party",
            "max_tracks_per_guest": 3,
            "cooldown_secs": 0
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "start party -> {started}");
    let code = started["code"].as_str().expect("room code").to_string();

    // Pick a real track from the demo catalog that isn't currently playing
    let current_uri = get(&app, "/api/player").await["track"]["uri"]
        .as_str()
        .map(str::to_string);
    let sample_track = rt
        .catalog
        .tracks
        .iter()
        .find(|t| Some(t.uri.as_str()) != current_uri.as_deref())
        .expect("non-playing track in catalog");
    let query_word = sample_track
        .name
        .split_whitespace()
        .next()
        .unwrap_or(&sample_track.name);
    let search_url = format!(
        "/api/party/room/{code}/search?q={}",
        url::form_urlencoded::byte_serialize(query_word.as_bytes()).collect::<String>()
    );
    let search = get(&app, &search_url).await;
    let items = search["items"].as_array().expect("search items");
    assert!(
        !items.is_empty(),
        "expected demo catalog search for '{query_word}' to return tracks"
    );
    let target_uri = items
        .iter()
        .filter_map(|i| i["uri"].as_str())
        .find(|u| Some(*u) != current_uri.as_deref())
        .expect("non-playing search result")
        .to_string();

    // Queue it as a guest
    let (status, queued) = post(
        &app,
        &format!("/api/party/room/{code}/queue"),
        json!({
            "track_uri": target_uri,
            "guest_name": "Jordan"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "guest queue -> {queued}");
    assert_eq!(queued["ok"], true);
    assert_eq!(queued["entry"]["guest_name"], "Jordan");

    // Verify it landed on DemoPlayer's real upcoming queue!
    let player_state = get(&app, "/api/player").await;
    let queue_next = player_state["queue_next"].as_array().expect("queue_next");
    assert!(
        queue_next
            .iter()
            .any(|item| item["uri"].as_str() == Some(target_uri.as_str())),
        "expected queued track {target_uri} in demo player queue_next"
    );

    // Guest room view reflects the queued request and guest count
    let room = get(&app, &format!("/api/party/room/{code}")).await;
    assert_eq!(room["room_name"], "Demo House Party");
    assert!(room["requests"].as_array().unwrap().iter().any(|r| {
        r["track_uri"].as_str() == Some(target_uri.as_str())
            && r["guest_name"].as_str() == Some("Jordan")
    }));

    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn demo_embeds_enabled_with_inlined_cover_art_and_stats() {
    let (dir, rt) = start_runtime("embeds").await;
    let app = rt.router(AllowedHosts::default());

    // Demo seeds embeds as enabled so visitors can immediately preview & copy snippets.
    let settings = get(&app, "/api/embeds/settings").await;
    assert_eq!(settings["settings"]["enabled"], true);
    assert_eq!(settings["demo_mode"], true);

    // Foreign Host (e.g. GitHub Camo proxy) can fetch now-playing SVG with inlined base64 cover art.
    let np_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/embed/now-playing.svg")
                .header(header::HOST, "demo.example.com")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("now-playing response");
    assert_eq!(np_resp.status(), StatusCode::OK);
    assert_eq!(
        np_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
        Some(crate::web::embed::EMBED_SVG_CONTENT_TYPE)
    );
    assert_eq!(
        np_resp
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some(crate::web::embed::EMBED_SVG_CACHE_CONTROL)
    );
    let np_svg = String::from_utf8(
        axum::body::to_bytes(np_resp.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    assert!(np_svg.starts_with("<svg "));
    assert!(np_svg.contains("href=\"data:image/"));
    assert!(np_svg.contains("Now playing"));

    // Stats SVG returns owner's demo listening stats.
    let stats_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/embed/stats.svg?days=30")
                .header(header::HOST, "demo.example.com")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("stats response");
    assert_eq!(stats_resp.status(), StatusCode::OK);
    let stats_svg = String::from_utf8(
        axum::body::to_bytes(stats_resp.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    assert!(stats_svg.contains("in the last 30 days"));
    assert!(stats_svg.contains(" plays</text>"), "artists are listed with their plays");

    // OBS overlay HTML renders cleanly in demo mode.
    let overlay_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/embed/overlay")
                .header(header::HOST, "demo.example.com")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("overlay response");
    assert_eq!(overlay_resp.status(), StatusCode::OK);

    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}
