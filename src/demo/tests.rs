use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use chrono::Utc;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::dataset::Catalog;
use super::player::{build_demo_lyrics, build_demo_mood};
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

    // The song the demo opens with is one of those timed word by word.
    let lyrics = get(&app, "/api/player/lyrics").await;
    assert!(lyrics["lines"][0]["syllables"].is_array());

    let player = get(&app, "/api/player").await;
    assert_eq!(player["connected"], true);
    assert_eq!(player["is_playing"], true);
    assert!(!player["queue_next"].as_array().unwrap().is_empty());
    let cover = player["track"]["cover_url"].as_str().unwrap().to_string();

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
async fn player_checks_follow_the_loaded_collection_while_the_sync_is_behind() {
    let (dir, rt) = start_runtime("liked-lookup").await;
    let app = rt.router(AllowedHosts::default());
    let db = Database::open(&rt.db_path).unwrap();
    db.replace_liked_tracks(&["spotify:track:old".into()], 1)
        .unwrap();
    let total = get(&app, "/api/library").await["liked_total"]
        .as_i64()
        .unwrap();
    let old = get(&app, "/api/library/liked?uris=spotify:track:old").await;
    assert_eq!(old["saved"], json!(["spotify:track:old"]));
    let liked = get(
        &app,
        "/api/playlist/songs?uri=spotify:collection:tracks&limit=1",
    )
    .await;
    let song = liked["items"][0]["uri"].as_str().unwrap();
    let lookup = format!("/api/library/liked?uris={song},spotify:track:old");
    assert_eq!(get(&app, &lookup).await["saved"], json!([song]));
    let removed = post(
        &app,
        "/api/library/liked",
        json!({ "uris": [song], "saved": false }),
    )
    .await;
    assert_eq!(removed.0, StatusCode::OK);
    assert_eq!(get(&app, &lookup).await["saved"], json!([]));
    assert_eq!(get(&app, "/api/library").await["liked_total"], total - 1);
    drop(db);
    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn the_demo_has_a_library_and_pages_to_go_to() {
    let (dir, rt) = start_runtime("library").await;
    let app = rt.router(AllowedHosts::default());

    let library = get(&app, "/api/library").await;
    let entries = library["entries"].as_array().unwrap();
    assert_eq!(library["is_current"], true);
    assert_eq!(entries[0]["type"], "folder");
    assert_eq!(entries[0]["name"], "late night");
    assert_eq!(entries[0]["entries"][0]["name"], "3am drive");
    assert!(entries.iter().any(|entry| entry["is_own"] == false));

    let party = entries.iter().find(|entry| entry["name"] == "party").unwrap();
    let shared = party["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["name"] == crate::demo::dataset::SHARED_PLAYLIST)
        .unwrap();
    let uri = shared["uri"].as_str().unwrap();
    let details = get(&app, &format!("/api/playlist?uri={uri}")).await;
    assert_eq!(details["is_shared"], true);
    assert_eq!(details["collaborator_count"], 4);
    assert_eq!(details["collaborators"][0]["is_owner"], true);
    assert!(details["is_mixed"].is_boolean());
    let songs = get(&app, &format!("/api/playlist/songs?uri={uri}&limit=20&offset=10")).await;
    assert_eq!(songs["total"], shared["total_songs"]);
    assert_eq!(songs["items"].as_array().unwrap().len(), 20);
    let adders: HashSet<&str> = songs["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|song| song["added_by"]["name"].as_str().unwrap())
        .collect();
    assert!(adders.len() > 2);

    let liked = get(&app, "/api/playlist/songs?uri=spotify:collection:tracks").await;
    assert_eq!(liked["total"], library["liked_total"]);
    assert_eq!(liked["items"][0]["is_saved"], true);

    let private = rt.catalog.playlists.iter().find(|p| p.owner == 1 && !p.public).unwrap();
    let (status, answer) = request(
        &app,
        Method::GET,
        &format!("/api/playlist?uri={}", private.uri),
        None,
    )
    .await;
    assert_eq!((status, &answer["code"]), (StatusCode::NOT_FOUND, &json!("not_found")));

    let (_, played) = post(
        &app,
        "/api/player/play",
        json!({ "context_uri": "spotify:collection:tracks" }),
    )
    .await;
    assert_eq!(played["player"]["context"]["context_type"], "liked_songs");
    assert_eq!(played["player"]["queued"], 0);
    let (_, played) = post(
        &app,
        "/api/player/play",
        json!({ "context_uri": "spotify:playlist:37i9dQZF1EYkqdzj48dyYq" }),
    )
    .await;
    assert_eq!(played["player"]["context"]["context_type"], "dj");
    assert!(played["player"]["track"].is_object());

    let results = get(&app, "/api/search?q=tame%20impala").await;
    assert_eq!(results["top"]["type"], "artist");
    let artist_uri = results["top"]["uri"].as_str().unwrap();
    let artist = get(&app, &format!("/api/artist?uri={artist_uri}")).await;
    assert_eq!(artist["name"], "Tame Impala");
    assert!(artist["monthly_listeners"].as_i64().unwrap() > 1_000_000);
    assert!(!artist["people"]["friends"].as_array().unwrap().is_empty());
    assert!(artist["people"]["own"]["plays"].as_i64().unwrap() > 0);
    let me = rt.catalog.owner().uri.as_str();
    assert!(
        artist["people"]["friends"]
            .as_array()
            .unwrap()
            .iter()
            .all(|person| person["user_uri"] != me)
    );
    let popular = artist["popular"].as_array().unwrap();
    assert!(popular.iter().any(|song| song["listeners"][0].is_string()));

    let album_uri = artist["albums"]["items"][0]["uri"].as_str().unwrap();
    let album = get(&app, &format!("/api/album?uri={album_uri}")).await;
    assert_eq!(album["songs"].as_array().unwrap().len(), album["total_songs"]);
    let songs = get(&app, "/api/search?q=let%20it&kind=songs&limit=5").await;
    assert!(songs["artists"]["items"].as_array().unwrap().is_empty());
    assert!(!songs["songs"]["items"].as_array().unwrap().is_empty());

    let (status, body) = request(&app, Method::GET, "/api/album?uri=spotify:album:nothing", None).await;
    assert_eq!((status, &body["code"]), (StatusCode::NOT_FOUND, &json!("not_found")));
    let (status, _) = request(&app, Method::GET, "/api/artist?uri=nonsense", None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn one_can_talk_to_the_dj_of_the_demo() {
    let (dir, rt) = start_runtime("dj").await;
    let app = rt.router(AllowedHosts::default());
    let talk = get(&app, "/api/dj").await;
    assert_eq!(talk["turns"], json!([]));
    assert_eq!(talk["moods"].as_array().unwrap().len(), 7);
    assert_eq!(get(&app, "/api/dj/ideas").await["ideas"].as_array().unwrap().len(), 3);

    let mood = &talk["moods"][1];
    let (status, talk) = post(&app, "/api/dj/ask", json!({ "mood_id": mood["id"] })).await;
    assert_eq!(status, StatusCode::OK, "{talk}");
    assert_eq!(talk["turns"][0]["asked"], mood["words"]);
    assert_eq!(talk["turns"][0]["is_waiting"], true);
    let turn_once = async |is_there: fn(&Value) -> bool| {
        let turn = async {
            loop {
                let turn = get(&app, "/api/dj").await["turns"][0].clone();
                if is_there(&turn) {
                    return turn;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        };
        let turn = tokio::time::timeout(std::time::Duration::from_secs(20), turn);
        turn.await.expect("an answer")
    };
    // First it speaks, twice, and only then the songs start.
    let announced = turn_once(|turn| turn["announces"].is_string()).await;
    assert_eq!(announced["is_waiting"], true);
    let first = announced["songs"][0]["uri"].as_str().unwrap().rsplit(':').next().unwrap();
    for clip in ["0000000000000000000000", first] {
        let track = get(&app, "/api/player").await["track"].clone();
        assert_eq!(track["uri"], format!("spotify:media:{clip}"));
        rt.sim.step(chrono::Utc::now().timestamp_millis() + 60_000).await;
    }
    let answer = turn_once(|turn| turn["is_waiting"] == false).await;
    assert_eq!(answer["problem"], Value::Null);
    assert!(answer["says"].is_string());
    assert!(answer["announces"].as_str().unwrap().ends_with("goes first."));
    let songs = answer["songs"].as_array().unwrap();
    assert_eq!(songs.len(), 12);
    let player = get(&app, "/api/player").await;
    assert_eq!(player["context"]["context_type"], "dj");
    assert_eq!(player["track"]["uri"], songs[0]["uri"]);

    // Any song of the answer can be picked, and the DJ goes on from there.
    let dj = player["context"]["uri"].clone();
    for (picked, follows) in [(2, 3), (0, 3)] {
        let body = json!({ "context_uri": dj, "skip_to_uri": songs[picked]["uri"] });
        let (status, answer) = post(&app, "/api/player/play", body).await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        let player = get(&app, "/api/player").await;
        assert_eq!(player["context"]["context_type"], "dj");
        assert_eq!(player["track"]["uri"], songs[picked]["uri"]);
        assert_eq!(player["queue_next"][0]["uri"], songs[follows]["uri"]);
    }

    let form = json!({ "name": "Storm", "words": "Loud guitars", "color": "#112233", "label": "#ffffff" });
    let (status, saved) = post(&app, "/api/dj/moods/save", form.clone()).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["dj"]["moods"][0], saved["mood"]);
    let mut with_picture = form;
    with_picture["picture"] = json!("data:image/png;base64,AAAA");
    let (status, _) = post(&app, "/api/dj/moods/save", with_picture).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let gone = json!({ "id": saved["mood"]["id"] });
    let (status, talk) = post(&app, "/api/dj/moods/delete", gone.clone()).await;
    assert_eq!((status, talk["moods"].as_array().unwrap().len()), (StatusCode::OK, 7));
    let (status, _) = post(&app, "/api/dj/moods/delete", gone).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = post(&app, "/api/dj/ask", json!({ "words": "  " })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(talk["voice"], "Casey");
    let languages = get(&app, "/api/dj/voices").await["languages"].clone();
    let nell = &languages[0]["voices"][2];
    let (status, talk) = post(&app, "/api/dj/voice", json!({ "id": nell["id"] })).await;
    assert_eq!((status, &talk["voice"]), (StatusCode::OK, &json!("Nell")));
    let (status, _) = post(&app, "/api/dj/voice", json!({ "id": "nobody" })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, talk) = post(&app, "/api/dj/talks", json!({ "talks": "when_asked" })).await;
    assert_eq!((status, &talk["talks"]), (StatusCode::OK, &json!("when_asked")));
    let (status, cleared) = post(&app, "/api/dj/clear", json!({})).await;
    assert_eq!((status, cleared["turns"].clone()), (StatusCode::OK, json!([])));

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn the_library_of_the_demo_can_be_changed() {
    let (dir, rt) = start_runtime("library-edits").await;
    let app = rt.router(AllowedHosts::default());
    let ok = async |uri: &str, body: Value| {
        let (status, answer) = post(&app, uri, body).await;
        assert_eq!(status, StatusCode::OK, "POST {uri} -> {answer}");
        answer
    };
    let songs: Vec<&str> = rt.catalog.tracks.iter().take(3).map(|t| t.uri.as_str()).collect();

    let folder = ok("/api/library/folders/create", json!({ "name": "Trips" })).await;
    let folder_id = folder["id"].as_str().unwrap();
    let new = json!({ "name": "Night train", "folder": folder_id });
    let new = ok("/api/playlist/create", new).await;
    let uri = new["playlist"]["uri"].as_str().unwrap();
    assert_eq!(new["library"]["entries"][0]["entries"][0]["name"], "Night train");

    let added = ok("/api/playlist/songs/add", json!({ "uri": uri, "songs": songs })).await;
    assert_eq!(added, json!({ "added": 3, "total_songs": 3 }));
    let holding = get(&app, &format!("/api/library/holding?uri={}", songs[0])).await;
    assert!(holding["playlists"].as_array().unwrap().contains(&json!(uri)));
    let listed = async || {
        let answer = get(&app, &format!("/api/playlist/songs?uri={uri}")).await;
        answer["items"].as_array().unwrap().clone()
    };
    let rows = listed().await;
    let moved = json!({
        "uri": uri,
        "row_id": rows[2]["row_id"],
        "before_row_id": rows[0]["row_id"],
    });
    ok("/api/playlist/songs/move", moved).await;
    assert_eq!(listed().await[0]["uri"], songs[2]);

    // It can be played like any other, under the name it has now.
    ok("/api/playlist/rename", json!({ "uri": uri, "name": "Day train" })).await;
    let played = ok("/api/player/play", json!({ "context_uri": uri })).await;
    assert_eq!(played["player"]["context"]["name"], "Day train");
    assert_eq!(played["player"]["track"]["uri"], songs[2]);

    // In an order it does not have, and in another one while it plays.
    let next = |played: &Value| {
        let next = played["player"]["queue_next"].as_array().unwrap().iter();
        next.map(|song| song["uri"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    // Both copies are selectable in Next from, including when Spotify sees the same URI.
    let copies = [songs[1], songs[2], songs[2], songs[0]];
    let first = json!({ "context_uri": uri, "order": copies, "skip_to_uri": songs[2], "skip_to_index": 1 });
    let played = ok("/api/player/play", first).await;
    assert_eq!(next(&played), [songs[2], songs[0]]);
    let second = &played["player"]["queue_next"][0];
    assert_eq!(second["order_index"], 2);
    let picked = json!({
        "context_uri": uri, "order": copies,
        "skip_to_uri": second["uri"], "skip_to_index": second["order_index"],
    });
    assert_eq!(next(&ok("/api/player/play", picked).await), [songs[0]]);
    let order = [songs[1], songs[2], songs[0]];
    let played = json!({ "context_uri": uri, "order": order });
    let played = ok("/api/player/play", played).await;
    assert_eq!(played["player"]["track"]["uri"], songs[1]);
    assert_eq!(next(&played), [songs[2], songs[0]]);
    let order = [songs[1], songs[0], songs[2]];
    ok("/api/player/order", json!({ "context_uri": uri, "songs": order })).await;
    let state = json!({ "player": get(&app, "/api/player").await });
    assert_eq!(state["player"]["track"]["uri"], songs[1]);
    assert_eq!(next(&state), [songs[0], songs[2]]);
    assert_eq!(listed().await[0]["uri"], songs[2], "the playlist is as it was");
    let arrange = async |order: [&Value; 3]| {
        let expected: Vec<_> = listed().await.iter().map(|row| row["row_id"].clone()).collect();
        let change = json!({ "uri": uri, "expected": expected, "row_ids": order });
        ok("/api/playlist/songs/arrange", change).await
    };
    let order = [&rows[1]["row_id"], &rows[0]["row_id"], &rows[2]["row_id"]];
    arrange(order).await;
    let arranged = listed().await;
    assert_eq!([&arranged[0]["uri"], &arranged[2]["uri"]], [songs[1], songs[2]]);
    let order = [&rows[1]["row_id"], &rows[2]["row_id"], &rows[0]["row_id"]];
    let state = json!({ "player": get(&app, "/api/player").await });
    let coming = next(&state);
    arrange(order).await;
    let state = json!({ "player": get(&app, "/api/player").await });
    let turned: Vec<_> = coming.iter().rev().cloned().collect();
    assert_eq!((coming.len(), next(&state)), (2, turned), "what plays follows");

    // Saving while a song from the queue plays must not restart the playlist.
    let queued = &rt.catalog.tracks[5].uri;
    ok("/api/player/queue", json!({ "track_uri": queued })).await;
    ok("/api/player/next", json!({})).await;
    let order = [&rows[1]["row_id"], &rows[0]["row_id"], &rows[2]["row_id"]];
    arrange(order).await;
    let state = json!({ "player": get(&app, "/api/player").await });
    assert_eq!(&state["player"]["track"]["uri"], queued);
    assert_eq!(next(&state), [songs[0], songs[2]]);
    ok("/api/player/shuffle", json!({ "enabled": true })).await;
    let changed = json!({ "context_uri": uri, "songs": songs, "keeps_shuffle": true });
    ok("/api/player/order", changed).await;
    assert_eq!(get(&app, "/api/player").await["shuffle"], true);

    let page = format!("/api/playlist?uri={uri}");
    assert_eq!(get(&app, &page).await["is_mixed"], false);
    ok("/api/playlist/mix", json!({ "uri": uri, "mixed": true })).await;
    assert_eq!(get(&app, &page).await["is_mixed"], true);

    let gone = json!({ "uri": uri, "song_uri": songs[2], "row_id": rows[2]["row_id"] });
    assert_eq!(ok("/api/playlist/songs/remove", gone).await["total_songs"], 2);

    let liked = "/api/playlist/songs?uri=spotify:collection:tracks";
    let before = get(&app, liked).await["total"].as_i64().unwrap();
    let is_liked = async |song: &str| {
        let answer = get(&app, &format!("/api/library/liked?uris={song},spotify:track:x")).await;
        answer["saved"] == json!([song])
    };
    let song = rt.catalog.tracks.iter().enumerate();
    let mut song = song.filter(|(track, _)| !rt.catalog.owner().liked.contains(track));
    let song = song.next().unwrap().1.uri.as_str();
    assert!(!is_liked(song).await);
    ok("/api/library/liked", json!({ "uris": [song], "saved": true })).await;
    assert!(is_liked(song).await);
    assert_eq!(get(&app, liked).await["items"][0]["uri"], song);
    ok("/api/library/liked", json!({ "uris": [song], "saved": false })).await;
    assert_eq!(get(&app, liked).await["total"], before);

    let theirs = rt.catalog.playlists.iter().find(|p| p.owner != 0 && p.public).unwrap();
    let pinned = ok("/api/library/pin", json!({ "uri": theirs.uri })).await;
    assert_eq!(pinned["pins"][0]["name"], theirs.name.as_str());
    let refused = json!({ "uri": theirs.uri, "songs": [song] });
    let (status, refused) = post(&app, "/api/playlist/songs/add", refused).await;
    assert_eq!((status, &refused["code"]), (StatusCode::FORBIDDEN, &json!("not_allowed")));
    assert_eq!(refused["error"], "Spotify does not let you change this");
    assert!(get(&app, &format!("/api/playlist?uri={}", theirs.uri)).await["is_mixed"].is_null());
    let mix = json!({ "uri": theirs.uri, "mixed": true });
    let (status, _) = post(&app, "/api/playlist/mix", mix).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    ok("/api/library/folders/delete", json!({ "id": folder_id })).await;
    let left = ok("/api/playlist/delete", json!({ "uri": uri })).await;
    assert!(!left.to_string().contains(uri));
    let (status, _) = request(&app, Method::GET, &format!("/api/playlist?uri={uri}"), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn discovery_opens_and_plays_both_rows_in_the_demo() {
    let (dir, rt) = start_runtime("discovery").await;
    let app = rt.router(AllowedHosts::default());
    let discovery = get(&app, "/api/discovery").await;
    let mixes = discovery["made_for_you"].as_array().unwrap();
    assert_eq!(mixes.len(), 8);
    assert_eq!(mixes[0]["name"], "Discover Weekly");
    assert_eq!(mixes[1]["name"], "Release Radar");
    assert_eq!(mixes[2]["name"], "Daily Mix 1");
    let album = &discovery["new_releases"][0];
    for (card, kind) in [(&mixes[0], "playlist"), (album, "album")] {
        let uri = card["uri"].as_str().unwrap();
        let page = get(&app, &format!("/api/{kind}?uri={uri}")).await;
        assert_eq!(page["name"], card["name"]);
        let songs = if kind == "playlist" {
            let rows = get(&app, &format!("/api/playlist/songs?uri={uri}")).await;
            rows["items"].clone()
        } else {
            page["songs"].clone()
        };
        let (status, result) = post(&app, "/api/player/play", json!({"context_uri": uri})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(result["player"]["context"]["name"], card["name"]);
        assert!(songs[0]["uri"].is_string());
        assert_eq!(result["player"]["track"]["uri"], songs[0]["uri"]);
    }
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn radio_plays_the_songs_shown_for_the_seed() {
    let (dir, rt) = start_runtime("radio").await;
    let app = rt.router(AllowedHosts::default());
    for seed in [&rt.catalog.tracks[0].uri, &rt.catalog.playlists[0].uri] {
        let station = seed.replacen("spotify:", "spotify:station:", 1);
        let radio = get(&app, &format!("/api/radio?uri={station}")).await;
        assert!(radio["name"].as_str().unwrap().ends_with(" Radio"));
        let first = &radio["songs"][0]["uri"];
        assert!(first.is_string());
        let (status, result) = post(&app, "/api/player/play", json!({ "context_uri": station })).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(result["player"]["context"]["uri"], station);
        assert_eq!(&result["player"]["track"]["uri"], first);
    }
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn the_demo_has_blends_with_their_people_and_stories() {
    let (dir, rt) = start_runtime("blends").await;
    let app = rt.router(AllowedHosts::default());
    let library = get(&app, "/api/library").await;
    let entries = library["entries"].as_array().unwrap();
    let blends: Vec<&Value> = entries.iter().filter(|entry| entry["is_blend"] == true).collect();
    assert_eq!(blends.len(), 2);
    for (blend, people) in blends.iter().zip([2, 4]) {
        let uri = blend["uri"].as_str().unwrap();
        let page = format!("/api/playlist?uri={uri}");
        assert_eq!(get(&app, &page).await["is_mixed"], false);
        for mixed in [true, false] {
            let body = json!({ "uri": uri, "mixed": mixed });
            assert_eq!(post(&app, "/api/playlist/mix", body).await.0, StatusCode::OK);
            let playlist = get(&app, &page).await;
            assert_eq!(playlist["is_mixed"], mixed);
            assert_eq!(playlist["can_edit"], false);
        }
        let details = get(&app, &format!("/api/playlist/blend?uri={uri}")).await;
        assert_eq!(details["people"].as_array().unwrap().len(), people);
        assert_eq!(details["people"][0]["uri"], json!(rt.catalog.owner().uri));
        assert_eq!(details["taste_match"].is_u64(), people == 2);
        assert!(details["stories"].as_array().unwrap().len() >= 2);

        let songs = get(&app, &format!("/api/playlist/songs?uri={uri}")).await;
        let songs = songs["items"].as_array().unwrap();
        let shares = |song: &Value| song["blended_for"].as_array().map_or(0, Vec::len);
        assert!(songs.iter().all(|song| shares(song) >= 1 && song["added_by"].is_null()));
        assert!(songs.iter().any(|song| shares(song) >= 2));
        assert!(songs.iter().any(|song| shares(song) == 1));

        let (status, player) = post(&app, "/api/player/play", json!({ "context_uri": uri })).await;
        assert_eq!(status, StatusCode::OK, "{player}");
        let player = get(&app, "/api/player").await;
        assert_eq!(player["context"]["uri"], json!(uri));
        assert_eq!(player["context"]["name"], blend["name"]);
    }
    let own = "/api/playlist/blend?uri=".to_string() + &rt.catalog.playlists[0].uri;
    let (status, _) = request(&app, Method::GET, &own, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // A song in an own playlist is held without being in Liked Songs.
    let in_playlist = &rt.catalog.playlists[0].tracks;
    let liked = &rt.catalog.owner().liked;
    let song = in_playlist.iter().find(|track| !liked.contains(track)).unwrap();
    let song = &rt.catalog.tracks[*song].uri;
    let held = get(&app, &format!("/api/library/held?uris={song},spotify:track:x")).await;
    assert_eq!(held, json!({ "held": [song] }));
    drop(rt);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn albums_artists_and_playlists_of_others_can_be_kept_in_the_demo() {
    let (dir, rt) = start_runtime("library-keep").await;
    let app = rt.router(AllowedHosts::default());
    let keep = async |uri: &str, kept: bool| {
        let body = json!({ "uri": uri, "kept": kept });
        let (status, answer) = post(&app, "/api/library/keep", body).await;
        assert_eq!(status, StatusCode::OK, "{uri} -> {answer}");
        answer["library"].clone()
    };
    let is_saved = async |page: &str, uri: &str| {
        get(&app, &format!("/api/{page}?uri={uri}")).await["is_saved"] == true
    };
    let saved = async || get(&app, "/api/library/saved").await;
    let before = saved().await;
    let has = |list: &Value, uri: &str| list.to_string().contains(&format!("\"{uri}\""));

    let albums = rt.catalog.albums.iter().map(|album| album.uri.as_str());
    let album = albums.clone().find(|uri| !has(&before["albums"], uri)).unwrap();
    let artists = rt.catalog.artists.iter().map(|artist| artist.uri.as_str());
    let artist = artists.clone().find(|uri| !has(&before["artists"], uri)).unwrap();
    for (page, list, uri) in [("album", "albums", album), ("artist", "artists", artist)] {
        assert!(!is_saved(page, uri).await);
        assert!(keep(uri, true).await.is_null());
        assert!(is_saved(page, uri).await);
        assert_eq!(saved().await[list][0]["uri"], uri);
        keep(uri, false).await;
        assert!(!is_saved(page, uri).await);
        assert!(!has(&saved().await[list], uri));
    }

    let library = get(&app, "/api/library").await;
    let theirs = |is_in: bool| {
        let mut playlists = rt.catalog.playlists.iter();
        let fits = |uri: &str| has(&library["entries"], uri) == is_in;
        playlists.find(|p| p.owner != 0 && p.public && fits(&p.uri)).unwrap().uri.as_str()
    };
    let (new, old) = (theirs(false), theirs(true));
    assert_eq!(keep(new, true).await["entries"][0]["uri"], new);
    assert!(is_saved("playlist", new).await);
    assert!(!has(&keep(old, false).await["entries"], old));
    assert!(!is_saved("playlist", old).await);

    let own = &rt.catalog.playlists.iter().find(|p| p.owner == 0).unwrap().uri;
    let (status, _) = post(&app, "/api/library/keep", json!({ "uri": own, "kept": false })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn smart_shuffle_puts_songs_of_its_own_between_those_of_a_playlist() {
    let (dir, rt) = start_runtime("smart_shuffle").await;
    let app = rt.router(AllowedHosts::default());
    let playlist = &rt.catalog.playlists[0];
    let own: Vec<&str> =
        playlist.tracks.iter().map(|track| rt.catalog.tracks[*track].uri.as_str()).collect();
    let is_own = |song: &Value| own.contains(&song["uri"].as_str().unwrap());
    let play = json!({ "context_uri": playlist.uri });
    let (_, played) = post(&app, "/api/player/play", play).await;
    assert_eq!(played["player"]["restrictions"]["can_smart_shuffle"], true);
    assert_eq!(played["player"]["smart_shuffle"], false);

    let smart = json!({ "enabled": true, "smart": true });
    let (status, on) = post(&app, "/api/player/shuffle", smart.clone()).await;
    assert_eq!(status, StatusCode::OK, "{on}");
    assert_eq!(on["player"]["shuffle"], true);
    assert_eq!(on["player"]["smart_shuffle"], true);
    let next = on["player"]["queue_next"].as_array().unwrap();
    assert!(next.iter().any(|song| song["is_pick"] == true));
    assert!(next.iter().all(|song| is_own(song) != (song["is_pick"] == true)));

    let (_, off) = post(&app, "/api/player/shuffle", json!({ "enabled": false })).await;
    assert_eq!(off["player"]["smart_shuffle"], false);
    assert!(off["player"]["queue_next"].as_array().unwrap().iter().all(is_own));

    // An album has none, and there it is a plain shuffle.
    post(&app, "/api/player/shuffle", smart.clone()).await;
    let play = json!({ "context_uri": rt.catalog.albums[0].uri });
    let (_, album) = post(&app, "/api/player/play", play).await;
    assert_eq!(album["player"]["shuffle"], true);
    assert_eq!(album["player"]["smart_shuffle"], false);
    assert_eq!(album["player"]["restrictions"]["can_smart_shuffle"], false);
    let (status, _) = post(&app, "/api/player/shuffle", smart.clone()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // An album has all of its songs, whatever was picked for the playlist before.
    post(&app, "/api/player/play", json!({ "context_uri": playlist.uri })).await;
    let (_, on) = post(&app, "/api/player/shuffle", smart).await;
    let picked = on["player"]["queue_next"].as_array().unwrap().iter();
    let picked = picked.filter(|song| song["is_pick"] == true);
    let picked: Vec<&str> = picked.map(|song| song["uri"].as_str().unwrap()).collect();
    let album = rt.catalog.albums.iter().find(|album| {
        let uris = album.tracks.iter().map(|track| rt.catalog.tracks[*track].uri.as_str());
        uris.skip(1).any(|uri| picked.contains(&uri))
    });
    let album = album.expect("an album with a pick");
    let (_, played) = post(&app, "/api/player/play", json!({ "context_uri": album.uri })).await;
    let next = played["player"]["queue_next"].as_array().unwrap();
    for track in &album.tracks[1..] {
        let uri = rt.catalog.tracks[*track].uri.as_str();
        assert!(next.iter().any(|song| song["uri"] == uri), "{uri} is missing");
    }

    let songs = get(&app, &format!("/api/playlist/songs?uri={}", playlist.uri)).await;
    let songs = songs["items"].as_array().unwrap();
    assert!(songs.iter().all(|song| song["bpm"].as_u64().is_some_and(|bpm| bpm > 60)));
    assert!(songs.iter().all(|song| song["key"]["camelot"].is_string()));
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn skipping_in_a_mixed_queue_keeps_the_context_and_plays_the_remaining_songs() {
    let (dir, rt) = start_runtime("queue-skip").await;
    let app = rt.router(AllowedHosts::default());
    let initial = get(&app, "/api/player").await;
    let songs = &initial["queue_next"];
    let command = async |path: &str, body: Value| {
        let (status, data) = post(&app, path, body).await;
        assert_eq!(status, StatusCode::OK, "{data}");
        data["player"].clone()
    };

    // Reorder only playlist songs, then add a second copy of the first song by hand.
    let moved = command("/api/player/queue/move", json!({
        "from_index": 3, "track_uri": songs[3]["uri"],
        "to_index": 1, "before_track_uri": songs[1]["uri"],
    })).await;
    assert_eq!(moved["queued"], 0);
    assert_eq!(moved["queue_next"][1], songs[3]);
    let added = command("/api/player/queue", json!({ "track_uri": songs[0]["uri"] })).await;
    let manual = &added["queue_next"][0];
    let mixed = command("/api/player/queue/move", json!({
        "from_index": 0, "queue_id": manual["queue_id"], "track_uri": manual["uri"],
        "to_index": 3, "before_track_uri": songs[1]["uri"],
    })).await;
    assert_eq!(mixed["queued"], 1);
    assert_eq!(mixed["queue_next"][0], songs[0]);
    assert_eq!(mixed["queue_next"][1], songs[3]);
    assert_eq!(mixed["queue_next"][2], *manual);

    // A stale click must never start the other copy or a new radio session.
    let mut click = json!({ "queue_item": { "index": 0, "uri": manual["uri"], "uid": manual["queue_id"] } });
    let (status, _) = post(&app, "/api/player/play", click.clone()).await;
    assert_ne!(status, StatusCode::OK);
    click["queue_item"]["index"] = json!(2);
    let played = command("/api/player/play", click).await;
    assert_eq!(played["track"]["uri"], manual["uri"]);
    assert_eq!(played["context"], initial["context"]);
    assert_eq!(played["queued"], 0);
    assert_eq!(played["queue_next"][0], songs[1]);
    let next = command("/api/player/next", json!({})).await;
    assert_eq!(next["track"]["uri"], songs[1]["uri"]);
    let skip = command("/api/player/play", json!({
        "queue_item": { "index": 1, "uri": next["queue_next"][1]["uri"] },
    })).await;
    assert_eq!(skip["track"]["uri"], next["queue_next"][1]["uri"]);
    assert_eq!(skip["queue_next"][0], next["queue_next"][2]);
    assert_eq!(skip["context"], initial["context"]);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_whole_album_goes_into_the_queue_and_its_songs_out_again() {
    let (dir, rt) = start_runtime("queue").await;
    let app = rt.router(AllowedHosts::default());
    let album = rt
        .catalog
        .albums
        .iter()
        .find(|album| album.tracks.len() > 2 && album.tracks.len() < 10)
        .unwrap();
    let songs = album.tracks.len();
    let first = json!({ "track_uri": rt.catalog.tracks[5].uri });
    post(&app, "/api/player/queue", first).await;
    let (status, queued) = post(&app, "/api/player/queue/all", json!({ "uri": album.uri })).await;
    assert_eq!(status, StatusCode::OK, "{queued}");
    assert_eq!((&queued["added"], &queued["total"]), (&json!(songs), &json!(songs)));
    let next = &queued["player"]["queue_next"];
    assert_eq!(next[1]["uri"], rt.catalog.tracks[album.tracks[0]].uri.as_str());
    assert_eq!(next[1]["album_uri"], album.uri.as_str());
    assert_eq!(queued["player"]["queued"], songs + 1);

    let gone = json!({ "queue_id": next[1]["queue_id"], "track_uri": next[1]["uri"] });
    let (_, left) = post(&app, "/api/player/queue/remove", gone).await;
    assert_eq!(left["player"]["queued"], songs);
    assert_eq!(left["player"]["queue_next"][0], next[0]);
    assert_eq!(left["player"]["queue_next"][1], next[2]);

    // Move the second remaining song in front of the first, then move it to the end of the queue.
    let second = &left["player"]["queue_next"][1];
    let first_left = &left["player"]["queue_next"][0];
    let move_up = json!({
        "queue_id": second["queue_id"],
        "track_uri": second["uri"],
        "before_queue_id": first_left["queue_id"],
        "before_track_uri": first_left["uri"],
    });
    let (status, moved) = post(&app, "/api/player/queue/move", move_up).await;
    assert_eq!(status, StatusCode::OK, "{moved}");
    assert_eq!(moved["player"]["queue_next"][0], *second);
    assert_eq!(moved["player"]["queue_next"][1], *first_left);

    let move_end = json!({
        "queue_id": second["queue_id"],
        "track_uri": second["uri"],
    });
    let (status, at_end) = post(&app, "/api/player/queue/move", move_end).await;
    assert_eq!(status, StatusCode::OK, "{at_end}");
    assert_eq!(at_end["player"]["queue_next"][0], *first_left);
    assert_eq!(at_end["player"]["queue_next"][songs - 1], *second);

    // Drag a playlist song ahead of all manual entries. Only its position changes.
    let ctx_track = at_end["player"]["queue_next"][songs].clone();
    let move_context = json!({
        "track_uri": ctx_track["uri"],
        "from_index": songs,
        "to_index": 0,
    });
    let (status, mixed) = post(&app, "/api/player/queue/move", move_context).await;
    assert_eq!(status, StatusCode::OK, "{mixed}");
    assert_eq!(mixed["player"]["queued"], songs);
    assert_eq!(mixed["player"]["queue_next"][0], ctx_track);
    assert_eq!(mixed["player"]["queue_next"][1], *first_left);
    assert_eq!(mixed["player"]["queue_next"][songs], *second);

    // Clearing the queue removes every song added by hand while keeping upcoming context songs.
    let (status, cleared) = post(&app, "/api/player/queue/clear", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{cleared}");
    assert_eq!(cleared["player"]["queued"], 0);
    assert_eq!(cleared["player"]["queue_next"][0], ctx_track);

    let nothing = json!({ "uri": "spotify:album:nothing" });
    let (status, _) = post(&app, "/api/player/queue/all", nothing).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn folders_of_a_visitor_go_when_the_demo_starts_over() {
    let (dir, rt) = start_runtime("library-starts-over").await;
    let app = rt.router(AllowedHosts::default());
    let new = json!({ "name": "Not for everyone" });
    let (status, _) = post(&app, "/api/library/folders/create", new).await;
    assert_eq!(status, StatusCode::OK);
    let has_it = async || get(&app, "/api/library").await.to_string().contains("Not for everyone");
    assert!(has_it().await);
    assert!(rt.lists.make_old());
    assert!(!has_it().await);
    let _ = std::fs::remove_dir_all(dir);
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
    let lyrics = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/party/room/{code}/lyrics"))
                .header(header::HOST, "127.0.0.1:8787")
                .header(
                    "x-party-guest-id",
                    room["you"]["guest_id"].as_str().unwrap(),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(lyrics.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(lyrics.into_body(), 128 * 1024)
        .await
        .unwrap();
    let words: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(words["lyrics"]["track_uri"], room["player"]["track"]["uri"]);
    assert_eq!(words["lyrics"]["source"], "demo");
    assert!(words["lyrics"]["lines"][0]["syllables"].is_null());
    assert!(room["requests"].as_array().unwrap().iter().any(|r| {
        r["track_uri"].as_str() == Some(target_uri.as_str())
            && r["guest_name"].as_str() == Some("Jordan")
    }));

    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn guests_control_the_music_of_a_demo_party() {
    let (dir, rt) = start_runtime("control").await;
    let app = rt.router(AllowedHosts::default());
    let (_, started) = post(&app, "/api/party/start", json!({ "guests_control": true })).await;
    let code = started["code"].as_str().expect("room code").to_string();
    let act = async |guest: &'static str, what: Value| {
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/party/room/{code}/control"))
            .header(header::HOST, "127.0.0.1:8787")
            .header(header::CONTENT_TYPE, "application/json")
            .header("x-party-guest-id", guest)
            .body(Body::from(what.to_string()))
            .unwrap();
        let answer = app.clone().oneshot(request).await.unwrap();
        let wait = answer.headers().get(header::RETRY_AFTER).cloned();
        (answer.status(), wait)
    };
    let pause = || json!({ "what": "pause" });

    assert_eq!(act("g_sonya", pause()).await.0, StatusCode::NOT_FOUND);
    let join = Request::builder()
        .uri(format!("/api/party/room/{code}?name=Sonya"))
        .header(header::HOST, "127.0.0.1:8787")
        .header("x-party-guest-id", "g_sonya")
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(join).await.unwrap().status(),
        StatusCode::OK
    );
    assert_eq!(act("g_sonya", pause()).await.0, StatusCode::OK);
    assert_eq!(get(&app, "/api/player").await["is_paused"], true);
    assert_eq!(
        act("g_sonya", json!({ "what": "sing" })).await.0,
        StatusCode::BAD_REQUEST
    );

    // Nobody can keep pressing for long, and is told how long to wait.
    let mut answer = act("g_sonya", pause()).await;
    for _ in 0..40 {
        answer = act("g_sonya", pause()).await;
    }
    assert_eq!(answer.0, StatusCode::TOO_MANY_REQUESTS);
    let wait: u64 = answer.1.unwrap().to_str().unwrap().parse().unwrap();
    assert!((50..=60).contains(&wait), "{wait}");

    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn friends_come_to_a_jam_in_the_demo() {
    let (dir, mut rt) = start_runtime("jam").await;
    let (stop, shutdown) = watch::channel(false);
    rt.open_jam_relay(shutdown.clone()).await.expect("a relay");
    let app = rt.router_with_token(AllowedHosts::default(), None, Some(shutdown));

    // Not even a pasted link makes the demo call anybody.
    let link = "https://bside.dentry.rocks/p/ABCD2345";
    let (status, refused) = post(&app, "/api/jam/join", json!({ "link": link })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
    let (status, look) = post(&app, "/api/jam/look", json!({ "link": link })).await;
    assert_eq!(status, StatusCode::OK, "{look}");
    assert_eq!(look["status"], "unknown");

    let (status, started) = post(&app, "/api/jam/start", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    let mut jam = started;
    for _ in 0..120 {
        let is_full = |list: &str, size| jam[list].as_array().is_some_and(|l| l.len() >= size);
        let has_queued = jam["queue"]
            .as_array()
            .is_some_and(|l| l.iter().any(|song| song["is_queued"] == true));
        if is_full("people", 3) && has_queued {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        jam = get(&app, "/api/jam").await;
    }
    let link = jam["link"].as_str().expect("a link");
    assert!(link.starts_with("http://127.0.0.1:"), "{link}");
    let settings = get(&app, "/api/embeds/settings").await;
    let (relay, _) = link.split_once("/p/").expect("a room link");
    assert_eq!(settings["demo_jam_relay_url"], relay);
    let people = jam["people"].as_array().expect("people");
    assert_eq!(people.len(), 3, "{jam}");
    let has_face = |person: &Value| {
        let url = person["image_url"].as_str();
        url.is_some_and(|url| url.starts_with("/demo-art/avatar/"))
    };
    assert!(people.iter().all(has_face), "{jam}");
    let (_, look) = post(&app, "/api/jam/look", json!({ "link": link })).await;
    assert_eq!(look["status"], "open", "{look}");
    assert!(look["track"]["cover_url"].is_string(), "{look}");
    let seen = look["people"].as_array().expect("people");
    assert!(seen.len() == 3 && seen.iter().all(has_face), "{look}");
    let song = &jam["queue"][0];
    assert_eq!(song["added_by"], people[1]["name"], "{jam}");
    assert!(song["cover_url"].is_string(), "{jam}");

    // The buttons of the player mean the room, whose queue comes first.
    let (status, _) = post(&app, "/api/player/next", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    let playing = get(&app, "/api/player").await["track"]["uri"].clone();
    assert_eq!(playing, song["uri"]);
    let (_, left) = post(&app, "/api/jam/leave", json!({})).await;
    assert_eq!(left["role"], "none");

    let _ = stop.send(true);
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
    let np_svg = String::from_utf8(
        axum::body::to_bytes(np_resp.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    assert!(np_svg.contains("href=\"data:image/"));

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
    assert!(stats_svg.contains(" plays</text>"), "artists are listed with their plays");

    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn demo_moods_have_a_quiet_stretch_before_every_drop() {
    use crate::spotify::MoodKind::*;
    for kind in [Dance, Hard, Rap, Soft, Warm] {
        for duration_ms in [0, 60_000, 210_000, 86_400_000] {
            let mood = build_demo_mood("spotify:track:demo", duration_ms, kind);
            assert_eq!(mood.kind, kind);
            assert!(!mood.drops.is_empty(), "{kind:?} {duration_ms}");
            let energy_at = |ms: u32| mood.energy[(ms / mood.energy_step_ms) as usize];
            for drop in &mood.drops {
                assert!(mood.beats_ms.contains(&drop.at_ms));
                assert!(energy_at(drop.at_ms - 1_000) < 50 && energy_at(drop.at_ms + 1_000) > 90);
                assert!(energy_at(drop.quiet_from_ms + 1_000) < 50);
                assert!(mood.kicks.iter().any(|hit| hit.0 == drop.at_ms));
                let quiet = drop.quiet_from_ms..drop.at_ms;
                assert!(!mood.kicks.iter().any(|hit| quiet.contains(&hit.0)));
                assert!(mood.notes.iter().any(|note| quiet.contains(&note.0)));
            }
            assert!(!mood.snares.is_empty() || duration_ms == 0 || kind == Soft);
            assert!(mood.notes.iter().all(|note| note.1 < 12));
            assert!(mood.chords.iter().all(|chord| chord.1 < 4));
            assert_eq!(mood.wall.is_empty(), kind != Hard);
        }
    }
}

#[test]
fn demo_lyrics_show_word_timing_breaks_and_a_countdown() {
    let uris: Vec<String> = (0..200)
        .map(|n| format!("spotify:track:demo{n:018}"))
        .collect();
    let mut with_words = 0;
    for uri in &uris {
        for duration_ms in [0, 60_000, 95_000, 210_000, 1_200_000] {
            let lyrics = build_demo_lyrics(uri, duration_ms);
            assert_eq!(lyrics, build_demo_lyrics(uri, duration_ms));
            let lines = &lyrics.lines;
            let start = |idx: usize| lines[idx].start_time_ms.expect("synced");

            // Room for a countdown before the first line.
            assert!(start(0) >= 6_000, "{duration_ms}: starts at {}", start(0));
            assert!(start(lines.len() - 1) < duration_ms.max(60_000));
            assert!((1..lines.len()).all(|idx| start(idx - 1) < start(idx)));

            // Long breaks, and none at either end.
            let breaks: Vec<usize> = (0..lines.len())
                .filter(|&idx| lines[idx].text.is_empty())
                .collect();
            assert!(!breaks.is_empty(), "{duration_ms}");
            assert!(!breaks.contains(&(lines.len() - 1)), "{duration_ms}");
            for &pause in &breaks {
                assert!(start(pause + 1) - start(pause) >= 8_000, "{duration_ms}");
            }
            // Lines come as fast as in a real song, however long it is.
            for idx in (1..lines.len()).filter(|idx| !breaks.contains(&(idx - 1))) {
                let length = start(idx) - start(idx - 1);
                assert!((2_000..=9_000).contains(&length), "{duration_ms}: {length}");
            }

            let sung: Vec<_> = lines.iter().filter(|l| !l.text.is_empty()).collect();
            let timed = sung.iter().filter(|l| !l.syllables.is_empty()).count();
            assert!(timed == 0 || timed == sung.len(), "{uri}: {timed} lines");
            if duration_ms == 0 {
                with_words += usize::from(timed > 0);
            }
            for (idx, line) in lines.iter().enumerate() {
                if line.syllables.is_empty() {
                    assert_eq!(line.end_time_ms, None);
                    continue;
                }
                let joined: String = line.syllables.iter().map(|s| s.text.as_str()).collect();
                assert_eq!(joined, line.text);
                assert_eq!(line.syllables[0].start_time_ms, start(idx));
                let mut now = start(idx);
                for syllable in &line.syllables {
                    let end = syllable.end_time_ms.expect("demo knows every end");
                    assert!(syllable.start_time_ms >= now && end > syllable.start_time_ms);
                    now = end;
                }
                assert_eq!(line.end_time_ms, Some(now));
                assert!(idx + 1 == lines.len() || now <= start(idx + 1));
            }
        }
    }
    assert!((80..=120).contains(&with_words), "{with_words} of 200");
}

#[tokio::test]
async fn podcasts_follow_save_resume_and_seek_in_the_demo() {
    let (dir, rt) = start_runtime("podcasts").await;
    let app = rt.router(AllowedHosts::default());
    let lists = "/api/library/podcasts?list=";
    let shows = get(&app, &format!("{lists}shows")).await;
    let uri = shows["shows"][0]["uri"].as_str().unwrap();
    let page = format!("{lists}show&uri={uri}");
    let show = get(&app, &page).await;
    let ep = &show["episodes"][0];
    assert_eq!(ep["is_saved"], true);
    assert_eq!(show["episodes"][1]["played"], true);
    assert_eq!(get(&app, &format!("{lists}search&q=Erykah")).await["episodes"][0], *ep);
    for thing in [&ep["uri"], &json!(uri)] {
        let (status, _) = post(&app, "/api/library/keep", json!({"uri":thing,"kept":false})).await;
        assert_eq!(status, StatusCode::OK);
    }
    let changed = get(&app, &page).await;
    assert_eq!(changed["shows"][0]["is_saved"], false);
    assert_eq!(changed["episodes"][0]["is_saved"], false);
    let play = json!({"context_uri":uri,"skip_to_uri":ep["uri"],"position_ms":ep["resume_ms"]});
    let (_, played) = post(&app, "/api/player/play", play).await;
    assert_eq!(played["player"]["track"]["uri"], ep["uri"]);
    assert_eq!(played["player"]["track"]["item_type"], "episode");
    assert!(played["player"]["position_ms"].as_i64().unwrap() >= ep["resume_ms"].as_i64().unwrap());
    let (_, seek) = post(&app, "/api/player/seek", json!({"position_ms":15000})).await;
    assert_eq!(seek["position_ms"], 15000);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn short_install_addresses_redirect_to_the_scripts() {
    let (dir, rt) = start_runtime("install-links").await;
    let app = rt.router(AllowedHosts::default());

    for (path, script) in [
        ("/install.sh", "install-app.sh"),
        ("/install.ps1", "install-app.ps1"),
        ("/cli.sh", "install.sh"),
        ("/cli.ps1", "install.ps1"),
    ] {
        // As on the public site: a host name of its own, not localhost.
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .header(header::HOST, "bside.example.org")
                    .uri(path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::TEMPORARY_REDIRECT, "{path}");
        assert_eq!(
            response.headers()[header::LOCATION],
            format!("https://raw.githubusercontent.com/002love/bside/main/scripts/{script}"),
        );
        // The script it points at is in this repository.
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("scripts")
            .join(script);
        assert!(file.is_file(), "{}", file.display());
    }

    drop(rt);
    let _ = std::fs::remove_dir_all(&dir);
}
