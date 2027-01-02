use super::*;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use chrono::Utc;
use futures_util::stream::StreamExt;
use serde_json::Value;
use tokio::sync::Mutex;
use tower::ServiceExt;

use super::live::sort_live_friends;
use super::player_hub::HubPlayerAdapter;
use super::server::load_notification_hub;
use crate::db::Database;
use crate::listen_along::{
    BoxFuture, ListenAlongError, ListenAlongManager, ListenAlongPlayCommand,
    ListenAlongPlayerAdapter, OwnPlayerObservation,
};
use crate::notify::SETTINGS_KEY;
use crate::spotify::{
    FriendActivity, FriendTrack, FriendUser, NamedUri, PlayerDevice, PlayerSnapshot,
    PublicPlaylist, RepeatMode, TrackContext, TransportMode, TransportPreference,
    UserProfileSnapshot,
};

pub(super) fn make_temp_db_path(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time")
        .as_nanos();
    // Tests that start together can see the same time.
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    let count = COUNT.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!(
        "bside-web-test-{label}-{}-{nanos}-{count}.db",
        std::process::id()
    ))
}

fn seed_sample_db(path: &Path) {
    let db = Database::open(path).expect("open db");
    let now_ms = Utc::now().timestamp_millis();

    let alice_track_1 = FriendActivity {
        timestamp: now_ms - 60_000,
        playing: true,
        user: FriendUser {
            uri: "spotify:user:alice".to_string(),
            name: "Alice".to_string(),
            image_url: Some("https://example.com/alice.jpg".to_string()),
        },
        track: FriendTrack {
            uri: "spotify:track:111".to_string(),
            name: "Midnight City".to_string(),
            image_url: Some("https://example.com/cover1.jpg".to_string()),
            album: Some(NamedUri {
                uri: "spotify:album:a1".to_string(),
                name: "Hurry Up, We're Dreaming".to_string(),
            }),
            artist: Some(NamedUri {
                uri: "spotify:artist:m83".to_string(),
                name: "M83".to_string(),
            }),
            artists: vec![NamedUri {
                uri: "spotify:artist:m83".to_string(),
                name: "M83".to_string(),
            }],
            context: Some(TrackContext {
                uri: "spotify:user:alice:collection".to_string(),
                name: "Liked Songs".to_string(),
                index: None,
                context_type: "liked_songs".to_string(),
                owner: Some("Alice".to_string()),
                is_private: true,
                image_url: None,
            }),
            item_type: "track".to_string(),
            duration_ms: Some(243_000),
            popularity: Some(78),
            explicit: Some(false),
            track_number: Some(2),
            disc_number: Some(1),
            isrc: Some("FR1234567890".to_string()),
            album_type: Some("album".to_string()),
            release_date: Some("2011-10-18".to_string()),
            album_label: Some("Naïve".to_string()),
            cover_url: Some("https://example.com/cover1.jpg".to_string()),
            skipped_intro_ms: 0,
        },
    };

    let bob_track_1 = FriendActivity {
        timestamp: now_ms - 120_000,
        playing: false,
        user: FriendUser {
            uri: "spotify:user:bob".to_string(),
            name: "Bob".to_string(),
            image_url: None,
        },
        track: FriendTrack {
            uri: "spotify:track:111".to_string(),
            name: "Midnight City".to_string(),
            image_url: Some("https://example.com/cover1.jpg".to_string()),
            album: Some(NamedUri {
                uri: "spotify:album:a1".to_string(),
                name: "Hurry Up, We're Dreaming".to_string(),
            }),
            artist: Some(NamedUri {
                uri: "spotify:artist:m83".to_string(),
                name: "M83".to_string(),
            }),
            artists: vec![NamedUri {
                uri: "spotify:artist:m83".to_string(),
                name: "M83".to_string(),
            }],
            context: Some(TrackContext {
                uri: "spotify:playlist:pub1".to_string(),
                name: "Synthwave Night".to_string(),
                index: None,
                context_type: "playlist".to_string(),
                owner: Some("Bob".to_string()),
                is_private: false,
                image_url: None,
            }),
            item_type: "track".to_string(),
            duration_ms: Some(243_000),
            popularity: Some(78),
            explicit: Some(false),
            track_number: Some(2),
            disc_number: Some(1),
            isrc: Some("FR1234567890".to_string()),
            album_type: Some("album".to_string()),
            release_date: Some("2011-10-18".to_string()),
            album_label: Some("Naïve".to_string()),
            cover_url: Some("https://example.com/cover1.jpg".to_string()),
            skipped_intro_ms: 0,
        },
    };

    db.insert_listen(&alice_track_1).expect("insert alice");
    db.insert_listen(&bob_track_1).expect("insert bob");

    let profile_v1 = UserProfileSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        user_name: "Alice".to_string(),
        image_url: Some("https://example.com/alice.jpg".to_string()),
        color: Some(123456),
        followers_count: Some(10),
        following_count: Some(20),
        recently_played_artists: vec![NamedUri {
            uri: "spotify:artist:m83".to_string(),
            name: "M83".to_string(),
        }],
        public_playlists: vec![PublicPlaylist {
            uri: "spotify:playlist:p1".to_string(),
            name: "Late Night".to_string(),
            owner_name: Some("Alice".to_string()),
            owner_uri: Some("spotify:user:alice".to_string()),
            followers_count: Some(3),
            image_url: None,
        }],
        ..Default::default()
    };
    let mut profile_v2 = profile_v1.clone();
    profile_v2.followers_count = Some(12);
    profile_v2.public_playlists.push(PublicPlaylist {
        uri: "spotify:playlist:p2".to_string(),
        name: "Morning Coffee".to_string(),
        owner_name: Some("Alice".to_string()),
        owner_uri: Some("spotify:user:alice".to_string()),
        followers_count: Some(1),
        image_url: None,
    });

    db.upsert_profile(&profile_v1).expect("upsert v1");
    db.upsert_profile(&profile_v2).expect("upsert v2");
}

pub(super) const TEST_HOST: &str = "127.0.0.1:8787";

/// Request builder carrying the `Host` header a browser on the local UI would send.
fn local_request() -> axum::http::request::Builder {
    Request::builder().header(header::HOST, TEST_HOST)
}

async fn get_json(app: &Router, uri: &str) -> (StatusCode, Value) {
    let resp = app
        .clone()
        .oneshot(local_request().uri(uri).body(Body::empty()).unwrap())
        .await
        .expect("router response");
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
        .await
        .expect("read body");
    let json: Value = serde_json::from_slice(&bytes).expect("valid json");
    (status, json)
}

async fn post_json(app: &Router, uri: &str) -> (StatusCode, Value) {
    let resp = app
        .clone()
        .oneshot(
            local_request()
                .method(Method::POST)
                .uri(uri)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("router response");
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
        .await
        .expect("read body");
    let json: Value = serde_json::from_slice(&bytes).expect("valid json");
    (status, json)
}

#[tokio::test]
async fn test_api_endpoints_return_valid_json() {
    let db_path = make_temp_db_path("all-endpoints");
    seed_sample_db(&db_path);
    let live = Arc::new(LiveHub::new(15, true));
    let app = build_router(db_path.clone(), Arc::clone(&live));

    let (status, overview) = get_json(&app, "/api/overview?friend=&days=30").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(overview["stats"]["total_plays"], 2);
    let song = &overview["stats"]["top_tracks_detailed"][0];
    assert_eq!(song["album_uri"], "spotify:album:a1");
    assert_eq!(song["artist_uri"], "spotify:artist:m83");
    assert_eq!(overview["stats"]["artist_links"]["M83"]["uri"], "spotify:artist:m83");
    assert_eq!(overview["friends_summary"].as_array().unwrap().len(), 2);
    assert_eq!(overview["recent_listens"].as_array().unwrap().len(), 2);

    let (status, friends) = get_json(&app, "/api/friends").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(friends.as_array().unwrap().len(), 2);
    assert_eq!(friends[0]["user_name"], "Alice");
    assert_eq!(friends[0]["is_live"], true);

    let (status, history) =
        get_json(&app, "/api/history?friend=alice&days=30&limit=50&offset=0&q=midnight").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(history["total"], 1);
    assert_eq!(history["limit"], 50);
    assert_eq!(history["offset"], 0);
    assert_eq!(history["has_more"], false);
    let hist_arr = history["items"].as_array().unwrap();
    assert_eq!(hist_arr.len(), 1);
    assert_eq!(
        hist_arr[0]["spotify_url"],
        "https://open.spotify.com/track/111"
    );
    assert_eq!(
        hist_arr[0]["user_image_url"],
        "https://example.com/alice.jpg"
    );

    let (status, multi_history) =
        get_json(&app, "/api/history?users=spotify:user:alice,spotify:user:bob&limit=1&offset=0")
            .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(multi_history["total"], 2);
    assert_eq!(multi_history["items"].as_array().unwrap().len(), 1);
    assert_eq!(multi_history["has_more"], true);

    let (status, contexts) = get_json(&app, "/api/contexts?private_only=true&days=30").await;
    assert_eq!(status, StatusCode::OK);
    let ctx_arr = contexts.as_array().unwrap();
    assert_eq!(ctx_arr.len(), 1);
    assert_eq!(ctx_arr[0]["is_private"], true);
    assert_eq!(ctx_arr[0]["listeners"].as_array().unwrap().len(), 1);

    let (status, rebuilt) =
        get_json(&app, "/api/rebuild?friend=alice&days=30&context=liked_songs").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rebuilt.as_array().unwrap().len(), 1);
    assert_eq!(rebuilt[0]["track_name"], "Midnight City");
    assert_eq!(rebuilt[0]["cover_url"], "https://example.com/cover1.jpg");

    let (status, overlap) = get_json(&app, "/api/overlap?days=30&friends=").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(overlap["friend_pairs"].as_array().unwrap().len(), 1);
    assert_eq!(overlap["shared_tracks"].as_array().unwrap().len(), 1);
    assert_eq!(overlap["shared_tracks"][0]["first_player_name"], "Bob");

    for (uri, expected) in [
        ("spotify:artist:alice", StatusCode::BAD_REQUEST),
        ("spotify:user:../alice", StatusCode::BAD_REQUEST),
        ("spotify:user:alice", StatusCode::SERVICE_UNAVAILABLE),
    ] {
        let (status, _) = get_json(&app, &format!("/api/profiles/public?uri={uri}")).await;
        assert_eq!(status, expected);
    }
    let (status, profiles) = get_json(&app, "/api/profiles?friend=alice").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(profiles.as_array().unwrap().len(), 1);
    assert_eq!(profiles[0]["public_playlists"].as_array().unwrap().len(), 2);
    assert_eq!(profiles[0]["is_self"], false);

    // Set connected account profile and verify is_self flags
    live.set_account_profile(Some(AccountProfile {
        user_uri: "spotify:user:alice".to_string(),
        username: "alice".to_string(),
        display_name: "Alice".to_string(),
        image_url: Some("https://example.com/alice.jpg".to_string()),
    }))
    .await;
    let (status, friends_with_self) = get_json(&app, "/api/friends").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(friends_with_self[0]["is_self"], true);
    assert_eq!(friends_with_self[1]["is_self"], false);
    let (status, profiles_with_self) = get_json(&app, "/api/profiles?users=spotify:user:alice").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(profiles_with_self[0]["is_self"], true);

    let (status, changes) = get_json(&app, "/api/changes?friend=alice&days=30&limit=20").await;
    assert_eq!(status, StatusCode::OK);
    assert!(changes.as_array().unwrap().len() >= 2);

    let (status, not_found) = get_json(&app, "/api/does-not-exist").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(not_found["error"].as_str().is_some());

    // Insert Spotify DJ listens for two users and verify /api/contexts and /api/rebuild isolate them
    {
        let db = Database::open(&db_path).unwrap();
        let now_ms = Utc::now().timestamp_millis();
        for (uid, uname, track_id, track_name, offset) in [
            ("alice", "Alice", "dj_t1", "Alice DJ Song", 5_000i64),
            ("bob", "Bob", "dj_t2", "Bob DJ Song", 4_000i64),
        ] {
            db.insert_listen(&FriendActivity {
                timestamp: now_ms - offset,
                playing: true,
                user: FriendUser {
                    uri: format!("spotify:user:{uid}"),
                    name: uname.to_string(),
                    image_url: None,
                },
                track: FriendTrack {
                    uri: format!("spotify:track:{track_id}"),
                    name: track_name.to_string(),
                    artist: Some(NamedUri {
                        uri: "spotify:artist:dj_art".to_string(),
                        name: "DJ Artist".to_string(),
                    }),
                    context: Some(TrackContext {
                        uri: "spotify:playlist:37i9dQZF1EYkqdzj48dyYq".to_string(),
                        name: "DJ".to_string(),
                        index: None,
                        context_type: "playlist".to_string(),
                        owner: Some("spotify".to_string()),
                        is_private: false,
                        image_url: None,
                    }),
                    ..Default::default()
                },
            })
            .unwrap();
        }
    }

    let (status, dj_contexts) = get_json(&app, "/api/contexts?private_only=true&days=30").await;
    assert_eq!(status, StatusCode::OK);
    let dj_arr: Vec<&serde_json::Value> = dj_contexts
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["context_type"] == "dj")
        .collect();
    assert_eq!(dj_arr.len(), 2);
    assert!(dj_arr.iter().all(|c| c["is_private"] == true && c["context_name"] == "DJ"));
    assert!(dj_arr.iter().any(|c| c["context_uri"] == "spotify:user:alice:dj"));
    assert!(dj_arr.iter().any(|c| c["context_uri"] == "spotify:user:bob:dj"));

    let (status, alice_dj_rebuilt) =
        get_json(&app, "/api/rebuild?days=30&context=spotify:user:alice:dj").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(alice_dj_rebuilt.as_array().unwrap().len(), 1);
    assert_eq!(alice_dj_rebuilt[0]["track_name"], "Alice DJ Song");

    let (status, bob_dj_rebuilt) =
        get_json(&app, "/api/rebuild?days=30&context=spotify:user:bob:dj").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bob_dj_rebuilt.as_array().unwrap().len(), 1);
    assert_eq!(bob_dj_rebuilt[0]["track_name"], "Bob DJ Song");

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn test_live_endpoints_offline_and_contract() {
    let db_path = make_temp_db_path("live-endpoints");
    let _ = Database::open(&db_path).expect("open db");
    let live = Arc::new(LiveHub::new(5, true));
    let app = build_router(db_path.clone(), Arc::clone(&live));

    let (status, snap) = get_json(&app, "/api/live").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(snap["connected"], false);
    assert_eq!(snap["status"], "offline");
    assert_eq!(snap["transport"], "offline");
    assert_eq!(snap["message"], "Running in offline archive mode");
    assert!(snap["account"].is_null());
    assert!(snap["updated_at_ms"].is_null());
    // Minimum poll interval is clamped to 10 seconds
    assert_eq!(snap["poll_interval_secs"], 10);
    assert_eq!(snap["friends"].as_array().unwrap().len(), 0);

    let (status, refreshed) = post_json(&app, "/api/live/refresh").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(refreshed["connected"], false);
    assert_eq!(refreshed["status"], "offline");
    assert_eq!(refreshed["transport"], "offline");
    assert_eq!(refreshed["message"], "Running in offline archive mode");

    // Publish a live snapshot with mixed playing/paused items and verify sorting + JSON keys
    let mut items = vec![
        LiveFriendItem::from(&FriendActivity {
            timestamp: 3000,
            playing: false,
            user: FriendUser {
                uri: "spotify:user:bob".to_string(),
                name: "Bob".to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: "spotify:track:bob1".to_string(),
                name: "Paused Newer".to_string(),
                artist: Some(NamedUri {
                    uri: "spotify:artist:1".to_string(),
                    name: "Artist B".to_string(),
                }),
                ..Default::default()
            },
        }),
        LiveFriendItem::from(&FriendActivity {
            timestamp: 1000,
            playing: true,
            user: FriendUser {
                uri: "spotify:user:carol".to_string(),
                name: "Carol".to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: "spotify:track:carol1".to_string(),
                name: "Playing Older".to_string(),
                artist: Some(NamedUri {
                    uri: "spotify:artist:2".to_string(),
                    name: "Artist C".to_string(),
                }),
                ..Default::default()
            },
        }),
        LiveFriendItem::from(&FriendActivity {
            timestamp: 2000,
            playing: true,
            user: FriendUser {
                uri: "spotify:user:alice".to_string(),
                name: "Alice".to_string(),
                image_url: Some("https://example.com/alice.jpg".to_string()),
            },
            track: FriendTrack {
                uri: "spotify:track:alice1".to_string(),
                name: "Playing Newer".to_string(),
                album: Some(NamedUri {
                    uri: "spotify:album:a1".to_string(),
                    name: "Album A".to_string(),
                }),
                artists: vec![
                    NamedUri {
                        uri: "spotify:artist:a".to_string(),
                        name: "Artist A".to_string(),
                    },
                    NamedUri {
                        uri: "spotify:artist:f".to_string(),
                        name: "Feat".to_string(),
                    },
                ],
                context: Some(TrackContext {
                    uri: "spotify:user:alice:collection".to_string(),
                    name: "Liked Songs".to_string(),
                    index: None,
                    context_type: "liked_songs".to_string(),
                    owner: Some("Alice".to_string()),
                    is_private: true,
                    image_url: None,
                }),
                item_type: "track".to_string(),
                duration_ms: Some(210_000),
                popularity: Some(82),
                explicit: Some(true),
                release_date: Some("2024-05-01".to_string()),
                cover_url: Some("https://example.com/cover.jpg".to_string()),
                ..Default::default()
            },
        }),
    ];
    sort_live_friends(&mut items);

    live.publish(LiveSnapshot {
        connected: true,
        status: "live".to_string(),
        transport: Some(TransportMode::DealerPush.as_str().to_string()),
        message: None,
        account: Some("tester".to_string()),
        account_uri: Some("spotify:user:tester".to_string()),
        account_profile: Some(AccountProfile {
            user_uri: "spotify:user:tester".to_string(),
            username: "tester".to_string(),
            display_name: "Tester".to_string(),
            image_url: None,
        }),
        updated_at_ms: Some(9_999),
        poll_interval_secs: 15,
        friends: items,
    })
    .await;

    let (status, live_json) = get_json(&app, "/api/live").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(live_json["connected"], true);
    assert_eq!(live_json["status"], "live");
    assert_eq!(live_json["transport"], "dealer_push");
    assert_eq!(live_json["account"], "tester");
    assert_eq!(live_json["account_uri"], "spotify:user:tester");
    assert_eq!(live_json["account_profile"]["display_name"], "Tester");
    assert_eq!(live_json["updated_at_ms"], 9_999);

    let friends = live_json["friends"].as_array().unwrap();
    assert_eq!(friends.len(), 3);
    // Playing items first sorted by timestamp DESC, then non-playing sorted by timestamp DESC
    assert_eq!(friends[0]["user_name"], "Alice");
    assert_eq!(friends[1]["user_name"], "Carol");
    assert_eq!(friends[2]["user_name"], "Bob");

    // Verify all LiveFriendItem fields exist with expected values
    let alice = &friends[0];
    assert_eq!(alice["user_uri"], "spotify:user:alice");
    assert_eq!(alice["user_image_url"], "https://example.com/alice.jpg");
    assert_eq!(alice["playing"], true);
    assert_eq!(alice["timestamp_ms"], 2000);
    assert_eq!(alice["item_type"], "track");
    assert_eq!(alice["track_uri"], "spotify:track:alice1");
    assert_eq!(alice["track_name"], "Playing Newer");
    assert_eq!(alice["all_artists"], "Artist A, Feat");
    assert_eq!(alice["album_name"], "Album A");
    assert_eq!(alice["cover_url"], "https://example.com/cover.jpg");
    assert_eq!(alice["duration_ms"], 210_000);
    assert_eq!(alice["popularity"], 82);
    assert_eq!(alice["explicit"], true);
    assert_eq!(alice["release_date"], "2024-05-01");
    assert_eq!(alice["context_name"], "Liked Songs");
    assert_eq!(alice["context_uri"], "spotify:user:alice:collection");
    assert_eq!(alice["context_type"], "liked_songs");
    assert_eq!(alice["context_owner"], "Alice");
    assert_eq!(alice["context_is_private"], true);
    assert_eq!(alice["spotify_url"], "https://open.spotify.com/track/alice1");

    // Verify SSE endpoint emits initial snapshot event
    let resp = app
        .clone()
        .oneshot(
            local_request()
                .uri("/api/live/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("sse response");
    assert_eq!(resp.status(), StatusCode::OK);
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(content_type.starts_with("text/event-stream"));

    let mut body_stream = resp.into_body().into_data_stream();
    let first_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
        .await
        .expect("sse timeout")
        .expect("sse chunk")
        .expect("sse bytes");
    let chunk_text = String::from_utf8(first_chunk.to_vec()).expect("utf8");
    assert!(chunk_text.contains("event: snapshot"));
    assert!(chunk_text.contains("\"status\":\"live\""));
    assert!(chunk_text.contains("\"transport\":\"dealer_push\""));

    // Verify connecting LiveHub starts with null transport and accepts transport flips
    let connecting_hub = Arc::new(LiveHub::new(15, false));
    let connecting_app = build_router(db_path.clone(), Arc::clone(&connecting_hub));
    let (status, conn_json) = get_json(&connecting_app, "/api/live").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(conn_json["status"], "connecting");
    assert!(conn_json["transport"].is_null());

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn one_stream_tells_a_page_everything() {
    let db_path = make_temp_db_path("one-stream");
    let live = Arc::new(LiveHub::new(15, false));
    let app = build_router(db_path.clone(), Arc::clone(&live));
    let request = local_request().uri("/api/stream").body(Body::empty()).unwrap();
    let response = app.oneshot(request).await.expect("sse response");
    assert_eq!(response.status(), StatusCode::OK);

    let mut chunks = response.into_body().into_data_stream();
    let mut heard = String::new();
    let mut hear = async |name: &str, times: usize| {
        let name = format!("event: {name}\n");
        while heard.matches(&name).count() < times {
            let chunk = tokio::time::timeout(Duration::from_secs(2), chunks.next())
                .await
                .unwrap_or_else(|_| panic!("no {name} in {heard}"));
            heard.push_str(std::str::from_utf8(&chunk.unwrap().unwrap()).unwrap());
        }
    };
    // What is true now, about everything.
    for name in ["snapshot", "player", "listen_along", "party", "jam"] {
        hear(name, 1).await;
    }
    // Then what changes.
    live.publish(live.snapshot().await).await;
    hear("snapshot", 2).await;
    live.notify_history_added();
    hear("history_added", 1).await;

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn an_open_dashboard_hears_when_past_plays_were_added() {
    let db_path = make_temp_db_path("history-added");
    let live = Arc::new(LiveHub::new(15, false));
    let app = build_router(db_path.clone(), Arc::clone(&live));
    let resp = app
        .oneshot(
            local_request()
                .uri("/api/live/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("sse response");
    let mut stream = resp.into_body().into_data_stream();
    let mut next_event = async || {
        let bytes = tokio::time::timeout(Duration::from_secs(2), stream.next())
            .await
            .expect("sse timeout")
            .expect("sse chunk")
            .expect("sse bytes");
        String::from_utf8(bytes.to_vec()).expect("utf8")
    };
    assert!(next_event().await.contains("event: snapshot"));

    live.notify_history_added();

    assert!(next_event().await.contains("event: history_added"));
    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn test_auth_endpoints_and_embedded_server_lifecycle() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time")
        .as_nanos();
    let temp_dir = std::env::temp_dir().join(format!(
        "bside-embedded-test-{}-{nanos}",
        std::process::id()
    ));
    let cache_dir = temp_dir.join("cache");
    let db_path = temp_dir.join("history.db");
    std::fs::create_dir_all(&cache_dir).expect("create cache dir");

    // Router auth status + logout tests
    let _ = Database::open(&db_path).expect("open db");
    let live = Arc::new(LiveHub::new(15, false));
    let app = build_router_with_cache(db_path.clone(), cache_dir.clone(), Arc::clone(&live));

    let (status, auth_status) = get_json(&app, "/api/auth/status").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(auth_status["authenticated"], false);
    assert_eq!(auth_status["in_progress"], false);
    assert!(auth_status["account"].is_null());

    // Starting login returns an interactive Spotify PKCE auth_url and marks in_progress
    let (status, login_resp) = post_json(&app, "/api/auth/login").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(login_resp["started"], true);
    assert_eq!(login_resp["in_progress"], true);
    let auth_url = login_resp["auth_url"].as_str().expect("auth_url string");
    assert!(auth_url.starts_with("https://accounts.spotify.com/authorize?"));
    assert_eq!(login_resp["redirect_uri"], "http://127.0.0.1:8898/login");

    // Second login call without restart reuses the active PKCE session
    let (status, login_resp_2) = post_json(&app, "/api/auth/login").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(login_resp_2["started"], false);
    assert_eq!(login_resp_2["auth_url"], auth_url);

    // Status exposes active auth_url while in progress
    let (status, auth_status_2) = get_json(&app, "/api/auth/status").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(auth_status_2["in_progress"], true);
    assert_eq!(auth_status_2["auth_url"], auth_url);

    // Completing with a mismatched state returns 400 Bad Request
    let (status, bad_complete) = send_json_body(
        &app,
        Method::POST,
        "/api/auth/complete",
        serde_json::json!({
            "input": "http://127.0.0.1:8898/login?code=AQTestCode&state=wrong-state"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        bad_complete["error"]
            .as_str()
            .unwrap_or("")
            .contains("belongs to an earlier sign-in")
    );

    // Cancelling clears pending session and releases port 8898
    let (status, cancel_resp) = post_json(&app, "/api/auth/cancel").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cancel_resp["ok"], true);
    assert_eq!(cancel_resp["in_progress"], false);

    // Completing with a code after cancel returns 400 (no active session)
    let (status, no_session) = send_json_body(
        &app,
        Method::POST,
        "/api/auth/complete",
        serde_json::json!({ "input": "AQTestCode" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        no_session["error"]
            .as_str()
            .unwrap_or("")
            .contains("This sign-in is no longer active")
    );

    // Write dummy credentials.json and verify logout removes it and sets unauthenticated
    let cred_file = cache_dir.join("credentials.json");
    std::fs::write(&cred_file, b"{}").expect("write dummy cred");
    assert!(cred_file.exists());

    let (status, logout_resp) = post_json(&app, "/api/auth/logout").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(logout_resp["ok"], true);
    assert_eq!(logout_resp["authenticated"], false);
    assert!(!cred_file.exists());
    assert_eq!(live.snapshot().await.status, "unauthenticated");

    // Embedded server binds an ephemeral port and shuts down cleanly even with wakeable poller
    let handle = start_embedded_server(UiConfig {
        cache_dir: cache_dir.clone(),
        db_path: db_path.clone(),
        host: "127.0.0.1".to_string(),
        port: 0,
        open_browser: false,
        poll_interval_secs: 15,
        offline: false,
        log_to_db: true,
        transport: TransportPreference::Auto,
        debug_push: false,
        allowed_hosts: AllowedHosts::default(),
        api_token: None,
        distribution: crate::update::Distribution::Cli,
        no_update_check: true,
        autostart: None,
        hotkeys: None,
        password: false,
        keep_port: false,
    })
    .await
    .expect("start embedded server");
    assert_ne!(handle.addr.port(), 0);
    handle.shutdown().await;

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[tokio::test]
async fn test_shutdown_does_not_wait_for_an_open_page() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let temp_dir = std::env::temp_dir().join(format!("bside-shutdown-{}", std::process::id()));
    let handle = start_embedded_server(UiConfig {
        cache_dir: temp_dir.join("cache"),
        db_path: temp_dir.join("history.db"),
        offline: true,
        ..UiConfig::desktop_default()
    })
    .await
    .expect("start embedded server");

    let mut page = tokio::net::TcpStream::connect(handle.addr).await.unwrap();
    page.write_all(b"GET /api/live/stream HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .unwrap();
    let mut first = [0; 12];
    page.read_exact(&mut first).await.unwrap();
    assert_eq!(&first, b"HTTP/1.1 200");

    tokio::time::timeout(Duration::from_secs(3), handle.shutdown())
        .await
        .expect("an event stream must not keep the server alive");
    let _ = std::fs::remove_dir_all(&temp_dir);
}

/// Sends a raw HTTP/1.0 request with the given `Host` to a running server and returns the status.
async fn raw_status(addr: std::net::SocketAddr, method: &str, path: &str, headers: &str) -> u16 {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(addr)
        .await
        .expect("connect to embedded server");
    let request = format!("{method} {path} HTTP/1.0\r\n{headers}Content-Length: 0\r\n\r\n");
    stream
        .write_all(request.as_bytes())
        .await
        .expect("send request");
    let mut response = Vec::new();
    stream
        .read_to_end(&mut response)
        .await
        .expect("read response");
    let status_line = String::from_utf8_lossy(&response);
    status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .expect("HTTP status line")
}

#[tokio::test]
async fn the_desktop_app_keeps_its_port() {
    let db_path = make_temp_db_path("kept-port");
    let start = async |keep_port| {
        start_embedded_server(UiConfig {
            cache_dir: db_path.with_extension("cache"),
            db_path: db_path.clone(),
            offline: true,
            keep_port,
            ..UiConfig::desktop_default()
        })
        .await
        .expect("start embedded server")
    };
    let first = start(true).await;
    let port = first.addr.port();

    // Somebody else has it, for example a second copy of the app.
    let second = start(true).await;
    let other_port = second.addr.port();
    assert_ne!(other_port, port);
    first.shutdown().await;
    second.shutdown().await;

    let third = start(true).await;
    assert_eq!(third.addr.port(), other_port, "the last port that worked");
    third.shutdown().await;
    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn the_way_guests_come_in_outlives_a_restart_and_opens_nothing_else() {
    let db_path = make_temp_db_path("guests-via");
    let start = async || {
        start_embedded_server(UiConfig {
            cache_dir: db_path.with_extension("cache"),
            db_path: db_path.clone(),
            offline: true,
            distribution: crate::update::Distribution::Docker,
            ..UiConfig::desktop_default()
        })
        .await
        .expect("start embedded server")
    };
    let http = reqwest::Client::new();
    let send = async |server: &EmbeddedServerHandle, method: Method, path: &str, body: &str| {
        let answer = http
            .request(method, format!("http://{}{path}", server.addr))
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send();
        let answer = answer.await.unwrap().error_for_status().unwrap();
        serde_json::from_str::<Value>(&answer.text().await.unwrap()).unwrap()
    };

    let server = start().await;
    let state = send(&server, Method::GET, "/api/party", "").await;
    assert_eq!(state["settings"]["guests_via"], "relay");
    assert_eq!(state["network"]["runs_as"], "container");
    assert_eq!(state["network"]["suggested_lan_url"], Value::Null);

    // The address is the one from the settings, the same as for the cards.
    let address = r#"{"public_base_url":"https://bside.example.com/"}"#;
    send(&server, Method::PUT, "/api/embeds/settings", address).await;
    let via = r#"{"guests_via":"own_address"}"#;
    let started = send(&server, Method::POST, "/api/party/start", via).await;
    assert_eq!(started["own_address"], "https://bside.example.com");
    assert_eq!(started["relay"]["state"], "off");

    let code = started["code"].as_str().unwrap();
    let own_name = "Host: bside.example.com\r\n";
    for (path, status) in [
        (format!("/party/{code}").as_str(), 200),
        ("/", 403),
        ("/api/party", 403),
        ("/api/player", 403),
        ("/api/embeds/settings", 403),
    ] {
        assert_eq!(raw_status(server.addr, "GET", path, own_name).await, status, "{path}");
    }
    server.shutdown().await;

    let server = start().await;
    let state = send(&server, Method::GET, "/api/party", "").await;
    assert_eq!(state["active"], false);
    assert_eq!(state["settings"]["guests_via"], "own_address");
    server.shutdown().await;

    let db = Database::open(&db_path).unwrap();
    db.set_setting_json("party_guests_via", &"a way from a later version").unwrap();
    drop(db);
    let server = start().await;
    let state = send(&server, Method::GET, "/api/party", "").await;
    assert_eq!(state["settings"]["guests_via"], "local", "not the relay");
    server.shutdown().await;
    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn test_embedded_server_accepts_configured_allowed_hosts() {
    let db_path = make_temp_db_path("allowed-hosts");
    let handle = start_embedded_server(UiConfig {
        cache_dir: db_path.with_extension("cache"),
        db_path: db_path.clone(),
        host: "127.0.0.1".to_string(),
        port: 0,
        open_browser: false,
        poll_interval_secs: 15,
        offline: true,
        log_to_db: false,
        transport: TransportPreference::Auto,
        debug_push: false,
        allowed_hosts: AllowedHosts::new(["bside.tail1234.ts.net"]).expect("valid host"),
        api_token: None,
        distribution: crate::update::Distribution::Cli,
        no_update_check: true,
        autostart: None,
        hotkeys: None,
        password: false,
        keep_port: false,
    })
    .await
    .expect("start embedded server");
    let addr = handle.addr;

    let ts = "Host: bside.tail1234.ts.net\r\n";
    assert_eq!(raw_status(addr, "GET", "/api/auth/status", ts).await, 200);
    assert_eq!(
        raw_status(addr, "GET", "/api/auth/status", "Host: other.ts.net\r\n").await,
        403
    );
    // A same-origin POST through Tailscale Serve (https, Host kept) reaches the handler, which
    // answers 503 because the player is offline; a cross-origin one is stopped by the guard.
    let https_post =
        format!("{ts}X-Forwarded-Proto: https\r\nOrigin: https://bside.tail1234.ts.net\r\n");
    assert_eq!(
        raw_status(addr, "POST", "/api/player/pause", &https_post).await,
        503
    );
    let cross_post = format!("{ts}X-Forwarded-Proto: https\r\nOrigin: https://evil.example\r\n");
    assert_eq!(
        raw_status(addr, "POST", "/api/player/pause", &cross_post).await,
        403
    );

    handle.shutdown().await;
    let _ = std::fs::remove_file(&db_path);
}

async fn send_json_body(
    app: &Router,
    method: Method,
    uri: &str,
    body: Value,
) -> (StatusCode, Value) {
    let resp = app
        .clone()
        .oneshot(
            local_request()
                .method(method)
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .expect("router response");
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
        .await
        .expect("read body");
    let json: Value = serde_json::from_slice(&bytes).expect("valid json");
    (status, json)
}

struct MockWebListenAlongPlayer {
    played: Mutex<Vec<ListenAlongPlayCommand>>,
    paused: Mutex<u32>,
    seeks: Mutex<Vec<i64>>,
}

impl MockWebListenAlongPlayer {
    fn new() -> Self {
        Self {
            played: Mutex::new(Vec::new()),
            paused: Mutex::new(0),
            seeks: Mutex::new(Vec::new()),
        }
    }
}

impl ListenAlongPlayerAdapter for MockWebListenAlongPlayer {
    fn play(
        &self,
        cmd: ListenAlongPlayCommand,
    ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        Box::pin(async move {
            let dev = cmd
                .device_id
                .clone()
                .unwrap_or_else(|| "dev-mock-1".to_string());
            self.played.lock().await.push(cmd);
            Ok(dev)
        })
    }

    fn pause(
        &self,
        device_id: Option<&str>,
    ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        let dev = device_id.unwrap_or("dev-mock-1").to_string();
        Box::pin(async move {
            *self.paused.lock().await += 1;
            Ok(dev)
        })
    }

    fn resume(
        &self,
        device_id: Option<&str>,
    ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        let dev = device_id.unwrap_or("dev-mock-1").to_string();
        Box::pin(async move { Ok(dev) })
    }

    fn seek(
        &self,
        position_ms: i64,
        device_id: Option<&str>,
    ) -> BoxFuture<'_, Result<String, ListenAlongError>> {
        let dev = device_id.unwrap_or("dev-mock-1").to_string();
        Box::pin(async move {
            self.seeks.lock().await.push(position_ms);
            Ok(dev)
        })
    }

    fn current_observation(&self, _now_ms: i64) -> BoxFuture<'_, OwnPlayerObservation> {
        Box::pin(async move {
            OwnPlayerObservation {
                connected: true,
                active_device_id: Some("dev-mock-1".to_string()),
                has_playable_device: true,
                is_playing: true,
                is_paused: false,
                track_uri: Some("spotify:track:alice1".to_string()),
                estimated_position_ms: 15_000,
                goes_on_from_ms: None,
            }
        })
    }
}

#[tokio::test]
async fn test_player_endpoints_and_sse_contract() {
    let db_path = make_temp_db_path("player-endpoints");
    let _ = Database::open(&db_path).expect("open db");

    // Offline mode: read endpoints succeed, control endpoints return 503 offline
    let offline_live = Arc::new(LiveHub::new(15, true));
    let offline_app = build_router(db_path.clone(), Arc::clone(&offline_live));

    let (status, snap) = get_json(&offline_app, "/api/player").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(snap["connected"], false);
    assert_eq!(snap["repeat_mode"], "off");
    assert_eq!(snap["devices"].as_array().unwrap().len(), 0);

    let (status, devices) = get_json(&offline_app, "/api/player/devices").await;
    assert_eq!(status, StatusCode::OK);
    assert!(devices["active_device_id"].is_null());
    assert_eq!(devices["devices"].as_array().unwrap().len(), 0);

    let (status, err) = post_json(&offline_app, "/api/player/pause").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(err["code"], "offline");

    // Online unauthenticated mode + published snapshot + SSE + validation
    let live = Arc::new(LiveHub::new(15, false));
    let player = Arc::new(PlayerHub::new(false));
    let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
        Arc::clone(&player),
    ))));
    let cache_dir = db_path.parent().unwrap().join("player-test-cache");
    let app = build_router_with_hubs(
        db_path.clone(),
        cache_dir,
        Arc::clone(&live),
        Arc::clone(&player),
        Arc::clone(&listen_along),
        AllowedHosts::default(),
    );

    player
        .publish(PlayerSnapshot {
            connected: true,
            updated_at_ms: 1_700_000_000_000,
            active_device_id: Some("dev-mac".to_string()),
            devices: vec![PlayerDevice {
                id: "dev-mac".to_string(),
                name: "MacBook Pro".to_string(),
                device_type: "computer".to_string(),
                is_active: true,
                is_private_session: false,
                is_social_connect: false,
                is_restricted: false,
                is_offline: false,
                volume_percent: 65,
                volume_raw: 42598,
                supports_volume: true,
                volume_steps: 64,
                is_soloist: false,
            }],
            is_playing: true,
            is_paused: false,
            is_buffering: false,
            playback_speed: 1.0,
            position_ms: 12_000,
            position_timestamp_ms: 1_700_000_000_000,
            duration_ms: 200_000,
            plays_until_ms: None,
            shuffle: true,
            repeat_mode: RepeatMode::Context,
            track: None,
            context: None,
            queue_next: Vec::new(),
            restrictions: Default::default(),
            ..Default::default()
        })
        .await;

    let (status, devices_json) = get_json(&app, "/api/player/devices").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(devices_json["active_device_id"], "dev-mac");
    assert_eq!(devices_json["devices"][0]["name"], "MacBook Pro");
    assert_eq!(devices_json["devices"][0]["volume_percent"], 65);

    // Input validation returns 400 invalid_input
    let (status, bad_vol) = send_json_body(
        &app,
        Method::POST,
        "/api/player/volume",
        serde_json::json!({ "volume_percent": 150 }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(bad_vol["code"], "invalid_input");

    let (status, bad_seek) = send_json_body(
        &app,
        Method::POST,
        "/api/player/seek",
        serde_json::json!({ "position_ms": -5 }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(bad_seek["code"], "invalid_input");

    let (status, bad_queue) = send_json_body(
        &app,
        Method::POST,
        "/api/player/queue",
        serde_json::json!({ "track_uri": "   " }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(bad_queue["code"], "invalid_input");

    let (status, bad_transfer) = send_json_body(
        &app,
        Method::POST,
        "/api/player/transfer",
        serde_json::json!({ "device_id": "" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(bad_transfer["code"], "invalid_input");

    // Control command without active Spotify session returns 401 unauthenticated
    let (status, unauth) = post_json(&app, "/api/player/next").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(unauth["code"], "unauthenticated");

    // Verify /api/player/stream SSE emits event: player
    let resp = app
        .clone()
        .oneshot(
            local_request()
                .uri("/api/player/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("player sse response");
    assert_eq!(resp.status(), StatusCode::OK);
    let mut body_stream = resp.into_body().into_data_stream();
    let first_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
        .await
        .expect("player sse timeout")
        .expect("player sse chunk")
        .expect("player sse bytes");
    let chunk_text = String::from_utf8(first_chunk.to_vec()).expect("utf8");
    assert!(chunk_text.contains("event: player"));
    assert!(chunk_text.contains("\"active_device_id\":\"dev-mac\""));

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn test_listen_along_endpoints_and_sse_flow() {
    let db_path = make_temp_db_path("listen-along-endpoints");
    let _ = Database::open(&db_path).expect("open db");

    let live = Arc::new(LiveHub::new(15, false));
    let player = Arc::new(PlayerHub::new(false));
    let mock_adapter = Arc::new(MockWebListenAlongPlayer::new());
    let listen_along = Arc::new(ListenAlongManager::new(mock_adapter.clone()));
    let cache_dir = db_path.parent().unwrap().join("la-test-cache-missing");

    let app = build_router_with_hubs(
        db_path.clone(),
        cache_dir,
        Arc::clone(&live),
        Arc::clone(&player),
        Arc::clone(&listen_along),
        AllowedHosts::default(),
    );

    // Initial state is idle
    let (status, initial) = get_json(&app, "/api/listen-along").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(initial["active"], false);
    assert_eq!(initial["status"], "idle");

    // Unauthenticated start rejected with 401
    let (status, unauth) = send_json_body(
        &app,
        Method::POST,
        "/api/listen-along/start",
        serde_json::json!({ "user_uri": "alice" }),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(unauth["code"], "unauthenticated");

    // Seed connected live snapshot with self ("me") and friend ("alice") playing
    let now_ms = Utc::now().timestamp_millis();
    live.set_account_profile(Some(AccountProfile {
        user_uri: "spotify:user:me".to_string(),
        username: "me".to_string(),
        display_name: "Me".to_string(),
        image_url: None,
    }))
    .await;
    live.publish(LiveSnapshot {
        connected: true,
        status: "live".to_string(),
        transport: Some("dealer_push".to_string()),
        message: None,
        account: Some("me".to_string()),
        account_uri: Some("spotify:user:me".to_string()),
        account_profile: None,
        updated_at_ms: Some(now_ms),
        poll_interval_secs: 15,
        friends: vec![LiveFriendItem {
            user_uri: "spotify:user:alice".to_string(),
            user_name: "Alice".to_string(),
            user_image_url: Some("https://example.com/alice.jpg".to_string()),
            playing: true,
            timestamp_ms: now_ms - 15_000,
            item_type: "track".to_string(),
            track_uri: "spotify:track:alice1".to_string(),
            track_name: "Midnight City".to_string(),
            all_artists: "M83".to_string(),
            artists: Vec::new(),
            album_name: Some("Hurry Up, We're Dreaming".to_string()),
            album_uri: None,
            cover_url: Some("https://example.com/cover.jpg".to_string()),
            duration_ms: Some(243_000),
            popularity: Some(80),
            explicit: Some(false),
            release_date: Some("2011-10-18".to_string()),
            context_name: Some("Liked Songs".to_string()),
            context_uri: Some("spotify:user:alice:collection".to_string()),
            context_type: Some("liked_songs".to_string()),
            context_owner: Some("Alice".to_string()),
            context_is_private: true,
            context_image_url: None,
            spotify_url: "https://open.spotify.com/track/alice1".to_string(),
            is_self: false,
        }],
    })
    .await;

    // Self-target rejected with 400 self_target
    let (status, self_err) = send_json_body(
        &app,
        Method::POST,
        "/api/listen-along/start",
        serde_json::json!({ "user_uri": "me" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(self_err["code"], "self_target");

    // Start listen-along targeting Alice -> immediately syncs and drops private context
    let (status, started) = send_json_body(
        &app,
        Method::POST,
        "/api/listen-along/start",
        serde_json::json!({ "user_uri": "alice", "device_id": "dev-custom" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(started["active"], true);
    assert_eq!(started["status"], "synced");
    assert_eq!(started["target"]["user_uri"], "spotify:user:alice");
    assert_eq!(started["resolved_device_id"], "dev-custom");
    assert_eq!(started["sync_count"], 1);
    {
        let played = mock_adapter.played.lock().await;
        assert_eq!(played.len(), 1);
        assert_eq!(played[0].track_uri, "spotify:track:alice1");
        assert!(played[0].context_uri.is_none()); // Liked Songs is private
        assert_eq!(played[0].device_id.as_deref(), Some("dev-custom"));
    }

    // PATCH /api/listen-along/settings updates settings and allows clearing device_id to null
    let (status, patched) = send_json_body(
        &app,
        Method::PATCH,
        "/api/listen-along/settings",
        serde_json::json!({ "device_id": null, "drift_threshold_ms": 9000, "sync_pause": false }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(patched["settings"]["device_id"].is_null());
    assert_eq!(patched["settings"]["drift_threshold_ms"], 9000);
    assert_eq!(patched["settings"]["sync_pause"], false);

    // POST /api/listen-along/settings also supported
    let (status, posted) = send_json_body(
        &app,
        Method::POST,
        "/api/listen-along/settings",
        serde_json::json!({ "auto_resync": false }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(posted["settings"]["auto_resync"], false);

    // SSE /api/listen-along/stream emits event: listen_along
    let resp = app
        .clone()
        .oneshot(
            local_request()
                .uri("/api/listen-along/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("la sse response");
    assert_eq!(resp.status(), StatusCode::OK);
    let mut body_stream = resp.into_body().into_data_stream();
    let first_chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
        .await
        .expect("la sse timeout")
        .expect("la sse chunk")
        .expect("la sse bytes");
    let chunk_text = String::from_utf8(first_chunk.to_vec()).expect("utf8");
    assert!(chunk_text.contains("event: listen_along"));
    assert!(chunk_text.contains("\"status\":\"synced\""));

    // Resync works while active
    let (status, resynced) = post_json(&app, "/api/listen-along/resync").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resynced["status"], "synced");

    // Stop with pause_playback: true pauses mock player and returns idle
    let (status, stopped) = send_json_body(
        &app,
        Method::POST,
        "/api/listen-along/stop",
        serde_json::json!({ "pause_playback": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(stopped["active"], false);
    assert_eq!(stopped["status"], "idle");
    assert_eq!(*mock_adapter.paused.lock().await, 1);

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn social_and_social_network_endpoints_return_expected_reports() {
    use crate::spotify::{SocialProfileItem, SocialRelationSnapshot};

    let db_path = make_temp_db_path("social_api");
    {
        let db = Database::open(&db_path).expect("open db");
        for (uri, name) in [
            ("spotify:user:alice", "Alice"),
            ("spotify:user:bob", "Bob"),
        ] {
            db.upsert_profile(&UserProfileSnapshot {
                user_uri: uri.to_string(),
                user_name: name.to_string(),
                ..Default::default()
            })
            .expect("upsert profile");
        }
        db.upsert_social_relations(
            "Alice",
            &SocialRelationSnapshot {
                user_uri: "spotify:user:alice".to_string(),
                relation_type: "follower".to_string(),
                items: vec![SocialProfileItem {
                    uri: "spotify:user:bob".to_string(),
                    name: "Bob".to_string(),
                    image_url: None,
                    color: None,
                    followers_count: None,
                    following_count: None,
                    target_type: "user".to_string(),
                }],
                list_present: true,
            },
        )
        .expect("upsert alice followers");
        db.upsert_social_relations(
            "Alice",
            &SocialRelationSnapshot {
                user_uri: "spotify:user:alice".to_string(),
                relation_type: "following".to_string(),
                items: vec![
                    SocialProfileItem {
                        uri: "spotify:user:bob".to_string(),
                        name: "Bob".to_string(),
                        image_url: None,
                        color: None,
                        followers_count: None,
                        following_count: None,
                        target_type: "user".to_string(),
                    },
                    SocialProfileItem {
                        uri: "spotify:artist:daft".to_string(),
                        name: "Daft Punk".to_string(),
                        image_url: None,
                        color: None,
                        followers_count: None,
                        following_count: None,
                        target_type: "artist".to_string(),
                    },
                ],
                list_present: true,
            },
        )
        .expect("upsert alice following");
        db.upsert_social_relations(
            "Bob",
            &SocialRelationSnapshot {
                user_uri: "spotify:user:bob".to_string(),
                relation_type: "following".to_string(),
                items: vec![SocialProfileItem {
                    uri: "spotify:user:alice".to_string(),
                    name: "Alice".to_string(),
                    image_url: None,
                    color: None,
                    followers_count: None,
                    following_count: None,
                    target_type: "user".to_string(),
                }],
                list_present: true,
            },
        )
        .expect("upsert bob following");
    }

    let live = Arc::new(LiveHub::new(15, true));
    let app = build_router(db_path.clone(), live);

    // Missing user param with no account_profile -> 400
    let (status, _) = get_json(&app, "/api/social").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // GET /api/social?user=spotify:user:alice
    let (status, social) = get_json(&app, "/api/social?user=spotify:user:alice").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(social["user_uri"], "spotify:user:alice");
    assert_eq!(social["counts"]["followers_active"], 1);
    assert_eq!(social["counts"]["following_active"], 1);
    assert_eq!(social["counts"]["mutuals"], 1);

    // include_artists=true includes Daft Punk
    let (status, social_artists) =
        get_json(&app, "/api/social?user=alice&include_artists=true").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(social_artists["counts"]["following_active"], 2);

    // GET /api/social/network
    let (status, network) = get_json(&app, "/api/social/network?days=30").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(network["tracked_user_count"], 2);
    assert_eq!(network["connections"].as_array().unwrap().len(), 2);
    assert!(network["connections"].as_array().unwrap().iter().all(|e| e["is_mutual"] == true));

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn feed_endpoint_reports_facts_about_friends_only() {
    let db_path = make_temp_db_path("feed_api");
    seed_sample_db(&db_path);
    let live = Arc::new(LiveHub::new(15, true));
    let app = build_router(db_path.clone(), Arc::clone(&live));

    // Without a known account only Alice's new playlist is worth telling.
    let (status, feed) = get_json(&app, "/api/feed").await;
    assert_eq!(status, StatusCode::OK);
    let items = feed.as_array().unwrap();
    assert_eq!(items.len(), 1, "{feed:#}");
    assert_eq!(items[0]["kind"], "playlist_added");
    assert_eq!(items[0]["user_uri"], "spotify:user:alice");
    assert_eq!(items[0]["user_name"], "Alice");
    assert_eq!(items[0]["user_image_url"], "https://example.com/alice.jpg");
    assert_eq!(items[0]["context_uri"], "spotify:playlist:p2");
    assert_eq!(items[0]["context_name"], "Morning Coffee");
    assert_eq!(items[0]["count"], 1);
    for key in ["artist_name", "track_name", "track_uri", "cover_url"] {
        assert!(items[0].as_object().unwrap().contains_key(key));
        assert!(items[0][key].is_null());
    }

    // Signed in as Bob, Alice also shares a track and her taste with me.
    live.set_account_profile(Some(AccountProfile {
        user_uri: "spotify:user:bob".to_string(),
        username: "bob".to_string(),
        display_name: "Bob".to_string(),
        image_url: None,
    }))
    .await;
    let (status, feed) = get_json(&app, "/api/feed?limit=50").await;
    assert_eq!(status, StatusCode::OK);
    let items = feed.as_array().unwrap();
    let kinds: Vec<&str> = items.iter().map(|i| i["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["playlist_added", "shared_track", "taste_match"]);
    assert!(items.iter().all(|i| i["user_uri"] == "spotify:user:alice"));
    assert_eq!(items[1]["track_uri"], "spotify:track:111");
    assert_eq!(items[1]["track_name"], "Midnight City");
    assert_eq!(items[1]["artist_name"], "M83");
    assert_eq!(items[1]["cover_url"], "https://example.com/cover1.jpg");
    assert_eq!(items[1]["count"], 2);
    assert_eq!(items[2]["count"], 100);
    assert_eq!(items[2]["at_ms"], 0);

    let (status, limited) = get_json(&app, "/api/feed?limit=2").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(limited.as_array().unwrap().len(), 2);

    // Signed in as Alice, nothing about herself remains except through Bob.
    live.set_account_profile(Some(AccountProfile {
        user_uri: "spotify:user:alice".to_string(),
        username: "alice".to_string(),
        display_name: "Alice".to_string(),
        image_url: None,
    }))
    .await;
    let (_, feed) = get_json(&app, "/api/feed").await;
    let items = feed.as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|i| i["user_uri"] == "spotify:user:bob"));

    let _ = std::fs::remove_file(&db_path);
}

fn notifications_app(db_path: &Path) -> Router {
    let hub = Arc::new(load_notification_hub(db_path));
    let live = Arc::new(LiveHub::new(15, true).with_notifications(hub));
    build_router(db_path.to_path_buf(), live)
}

#[tokio::test]
async fn notifications_settings_get_defaults_and_put_patch() {
    let db_path = make_temp_db_path("notifications-settings");
    let _ = Database::open(&db_path).expect("open db");
    let app = notifications_app(&db_path);

    let (status, body) = get_json(&app, "/api/notifications/settings").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["settings"]["enabled"], true);
    assert_eq!(body["settings"]["friend_started"], true);
    assert_eq!(body["settings"]["started_cooldown_min"], 30);
    assert_eq!(body["settings"]["playlist_removed"], true);
    assert_eq!(body["settings"]["liked_track"], true);
    assert_eq!(body["settings"]["muted_users"], serde_json::json!([]));
    assert_eq!(body["delivery_available"], false);
    assert_eq!(body["liked"]["count"], 0);
    assert_eq!(body["liked"]["syncing"], false);

    let (status, body) = send_json_body(
        &app,
        Method::PUT,
        "/api/notifications/settings",
        serde_json::json!({ "friend_started": false, "started_cooldown_min": 60 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["settings"]["friend_started"], false);
    assert_eq!(body["settings"]["started_cooldown_min"], 60);
    assert_eq!(body["settings"]["liked_track"], true);

    // A later change replaces the stored settings, and both survive a restart.
    let (status, _) = send_json_body(
        &app,
        Method::PUT,
        "/api/notifications/settings",
        serde_json::json!({ "started_cooldown_min": 120 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let reopened = notifications_app(&db_path);
    let (_, body) = get_json(&reopened, "/api/notifications/settings").await;
    assert_eq!(body["settings"]["friend_started"], false);
    assert_eq!(body["settings"]["started_cooldown_min"], 120);

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn embedded_server_exposes_persisted_notification_hub() {
    let db_path = make_temp_db_path("notifications-embedded");
    {
        let db = Database::open(&db_path).expect("open db");
        // As stored by an older version that did not know the other settings yet.
        db.set_setting_json(SETTINGS_KEY, &serde_json::json!({ "friend_started": false }))
            .expect("store settings");
        db.replace_liked_tracks(&["spotify:track:a".to_string()], 1_000)
            .expect("store liked");
    }
    let handle = start_embedded_server(UiConfig {
        cache_dir: db_path.with_extension("cache"),
        db_path: db_path.clone(),
        host: "127.0.0.1".to_string(),
        port: 0,
        open_browser: false,
        poll_interval_secs: 15,
        offline: true,
        log_to_db: false,
        transport: TransportPreference::Auto,
        debug_push: false,
        allowed_hosts: AllowedHosts::default(),
        api_token: None,
        distribution: crate::update::Distribution::Cli,
        no_update_check: true,
        autostart: None,
        hotkeys: None,
        password: false,
        keep_port: false,
    })
    .await
    .expect("start embedded server");

    let hub = Arc::clone(&handle.notifications);
    assert!(!hub.settings().friend_started);
    assert!(hub.settings().liked_track);
    assert_eq!(hub.liked_status().count, 1);
    assert!(!hub.delivery_available());
    let _rx = hub.subscribe();
    assert!(hub.delivery_available());

    handle.shutdown().await;
    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn player_lyrics_endpoint_handles_offline_and_non_track_uris() {
    let db_path = make_temp_db_path("player-lyrics");
    let _ = Database::open(&db_path).expect("open db");

    // Offline archive mode returns empty lyrics without external network calls.
    let offline_live = Arc::new(LiveHub::new(15, true));
    let offline_app = build_router(db_path.clone(), offline_live);
    let (status, body) = get_json(
        &offline_app,
        "/api/player/lyrics?track_uri=spotify:track:4cOdK2wGLETKBW3PvgPWqT",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["sync_type"], "none");
    assert_eq!(body["track_uri"], "spotify:track:4cOdK2wGLETKBW3PvgPWqT");
    assert!(body["lines"].as_array().expect("lines array").is_empty());

    // Online router with no playing track and no query returns empty lyrics.
    let online_live = Arc::new(LiveHub::new(15, false));
    let online_app = build_router(db_path.clone(), online_live);
    let (status, body) = get_json(&online_app, "/api/player/lyrics").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["sync_type"], "none");

    // Episode URIs skip external fetches and return empty lyrics immediately.
    let (status, body) = get_json(
        &online_app,
        "/api/player/lyrics?track_uri=spotify:episode:4cOdK2wGLETKBW3PvgPWqT",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["sync_type"], "none");

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn player_mood_endpoint_knows_nothing_without_spotify() {
    let db_path = make_temp_db_path("player-mood");
    let _ = Database::open(&db_path).expect("open db");
    let offline = build_router(db_path.clone(), Arc::new(LiveHub::new(15, true)));
    let online = build_router(db_path.clone(), Arc::new(LiveHub::new(15, false)));
    let track = "spotify:track:4cOdK2wGLETKBW3PvgPWqT";

    for (app, uri) in [
        (&offline, track),
        (&online, "spotify:episode:4cOdK2wGLETKBW3PvgPWqT"),
    ] {
        let (status, body) = get_json(app, &format!("/api/player/mood?track_uri={uri}")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["track_uri"], uri);
        assert_eq!(body["drops"], serde_json::json!([]));
        assert_eq!(body["energy"], serde_json::json!([]));
    }

    let (status, body) = get_json(&online, &format!("/api/player/mood?track_uri={track}")).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(body["code"], "mood_fetch_failed");

    let (status, body) = get_json(&offline, "/api/player/clock").await;
    assert_eq!(status, StatusCode::OK);
    let off_by = chrono::Utc::now().timestamp_millis() - body["now_ms"].as_i64().expect("a time");
    assert!((0..5_000).contains(&off_by), "{off_by}");

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn test_party_endpoints_lifecycle_moderation_and_sse() {
    use crate::party::{PartyManager, PartyNetworkInfo, PartyPlayerAdapter};
    use crate::spotify::{PlayerError, PlayerTrack, SearchTrackItem};

    struct TestPartyAdapter {
        player: Arc<PlayerHub>,
        tracks: Vec<SearchTrackItem>,
    }

    impl PartyPlayerAdapter for TestPartyAdapter {
        fn add_to_queue(
            &self,
            track_uri: String,
            _device_id: Option<String>,
        ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>> {
            Box::pin(async move { Ok((track_uri, self.player.snapshot().await)) })
        }

        fn search_tracks(
            &self,
            query: String,
            limit: usize,
        ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>> {
            Box::pin(async move {
                let q = query.to_lowercase();
                Ok(self
                    .tracks
                    .iter()
                    .filter(|t| t.name.to_lowercase().contains(&q))
                    .take(limit)
                    .cloned()
                    .collect())
            })
        }

        fn lookup_track(
            &self,
            track_uri: String,
        ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>> {
            Box::pin(async move {
                Ok(self.tracks.iter().find(|t| t.uri == track_uri).cloned())
            })
        }

        fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
            Box::pin(async move { self.player.snapshot().await })
        }
    }

    let db_path = make_temp_db_path("party-endpoints");
    let _ = Database::open(&db_path).expect("open db");
    let live = Arc::new(LiveHub::new(15, false));
    let player = Arc::new(PlayerHub::new(false));
    player
        .publish(PlayerSnapshot {
            connected: true,
            is_playing: true,
            track: Some(PlayerTrack {
                uri: "spotify:track:0000000000000000000000".to_string(),
                name: "Host Song".to_string(),
                artists: vec![],
                all_artists: "Host".to_string(),
                album: None,
                cover_url: None,
                duration_ms: 180_000,
                item_type: "track".to_string(),
                spotify_url: "https://open.spotify.com/track/0000000000000000000000".to_string(),
            }),
            ..PlayerSnapshot::default()
        })
        .await;
    let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
        Arc::clone(&player),
    ))));
    let party = Arc::new(PartyManager::new(
        Arc::new(TestPartyAdapter {
            player: Arc::clone(&player),
            tracks: vec![
                SearchTrackItem {
                    uri: "spotify:track:1111111111111111111111".to_string(),
                    name: "Midnight City".to_string(),
                    artists: vec![],
                    all_artists: "M83".to_string(),
                    album_name: Some("Hurry Up".to_string()),
                    cover_url: None,
                    duration_ms: Some(243_000),
                    explicit: Some(false),
                    spotify_url: "https://open.spotify.com/track/1111111111111111111111"
                        .to_string(),
                },
                SearchTrackItem {
                    uri: "spotify:track:2222222222222222222222".to_string(),
                    name: "Midnight Rain".to_string(),
                    artists: vec![],
                    all_artists: "Taylor".to_string(),
                    album_name: None,
                    cover_url: None,
                    duration_ms: Some(174_000),
                    explicit: Some(false),
                    spotify_url: "https://open.spotify.com/track/2222222222222222222222"
                        .to_string(),
                },
            ],
        }),
        PartyNetworkInfo::default(),
    ));

    let app = build_router_with_options(
        db_path.clone(),
        db_path.parent().unwrap().join("cache"),
        live,
        player,
        listen_along,
        RouterOptions {
            party: Some(party),
            ..Default::default()
        },
    );

    // Initially inactive
    let (status, initial) = get_json(&app, "/api/party").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(initial["active"], false);

    // Start room with cap=1, cooldown=30s
    let start_resp = app
        .clone()
        .oneshot(
            local_request()
                .method(Method::POST)
                .uri("/api/party/start")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    r#"{"room_name":"Test Party","max_tracks_per_guest":1,"cooldown_secs":30}"#,
                ))
                .unwrap(),
        )
        .await
        .expect("start party");
    assert_eq!(start_resp.status(), StatusCode::OK);
    let started: Value = serde_json::from_slice(
        &axum::body::to_bytes(start_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let code = started["code"].as_str().expect("room code").to_string();

    // Guest joins -> receives Set-Cookie + room snapshot
    let join_resp = app
        .clone()
        .oneshot(
            local_request()
                .uri(format!("/api/party/room/{code}?name=Maya"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("guest join");
    assert_eq!(join_resp.status(), StatusCode::OK);
    assert!(join_resp.headers().get(header::SET_COOKIE).is_some());
    let joined: Value = serde_json::from_slice(
        &axum::body::to_bytes(join_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    let guest_id = joined["you"]["guest_id"].as_str().expect("guest id").to_string();
    assert_eq!(joined["room_name"], "Test Party");
    assert_eq!(joined["you"]["name"], "Maya");

    // Guest searches tracks
    let search_resp = app
        .clone()
        .oneshot(
            local_request()
                .uri(format!("/api/party/room/{code}/search?q=midnight"))
                .header("x-party-guest-id", &guest_id)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("guest search");
    assert_eq!(search_resp.status(), StatusCode::OK);
    let searched: Value = serde_json::from_slice(
        &axum::body::to_bytes(search_resp.into_body(), 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(searched["items"].as_array().unwrap().len(), 2);

    // Guest queues first song
    let queue_resp = app
        .clone()
        .oneshot(
            local_request()
                .method(Method::POST)
                .uri(format!("/api/party/room/{code}/queue"))
                .header("x-party-guest-id", &guest_id)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    r#"{"track_uri":"spotify:track:1111111111111111111111"}"#,
                ))
                .unwrap(),
        )
        .await
        .expect("queue 1");
    assert_eq!(queue_resp.status(), StatusCode::OK);

    // Immediate second queue hits rate limit with Retry-After header
    let rl_resp = app
        .clone()
        .oneshot(
            local_request()
                .method(Method::POST)
                .uri(format!("/api/party/room/{code}/queue"))
                .header("x-party-guest-id", &guest_id)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    r#"{"track_uri":"spotify:track:2222222222222222222222"}"#,
                ))
                .unwrap(),
        )
        .await
        .expect("queue 2");
    assert_eq!(rl_resp.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(rl_resp.headers().get(header::RETRY_AFTER).is_some());

    // Host blocks guest -> 403 guest_blocked
    let blk_resp = app
        .clone()
        .oneshot(
            local_request()
                .method(Method::POST)
                .uri("/api/party/guests/block")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(format!(r#"{{"guest_id":"{guest_id}"}}"#)))
                .unwrap(),
        )
        .await
        .expect("block guest");
    assert_eq!(blk_resp.status(), StatusCode::OK);

    let blocked_search = app
        .clone()
        .oneshot(
            local_request()
                .uri(format!("/api/party/room/{code}/search?q=midnight"))
                .header("x-party-guest-id", &guest_id)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("blocked search");
    assert_eq!(blocked_search.status(), StatusCode::FORBIDDEN);

    // Host SSE stream emits initial `event: party`
    let sse_resp = app
        .clone()
        .oneshot(
            local_request()
                .uri("/api/party/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("host sse");
    assert_eq!(sse_resp.status(), StatusCode::OK);
    let mut stream = sse_resp.into_body().into_data_stream();
    let first_chunk = tokio::time::timeout(Duration::from_secs(2), stream.next())
        .await
        .expect("sse chunk")
        .expect("chunk")
        .expect("bytes");
    let text = String::from_utf8_lossy(&first_chunk);
    assert!(text.contains("event: party"));

    // Guest SSE stream emits initial `event: party_room`
    let g_sse = app
        .clone()
        .oneshot(
            local_request()
                .uri(format!("/api/party/room/{code}/stream?guest_id={guest_id}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("guest sse");
    assert_eq!(g_sse.status(), StatusCode::OK);
    let mut g_stream = g_sse.into_body().into_data_stream();
    let g_chunk = tokio::time::timeout(Duration::from_secs(2), g_stream.next())
        .await
        .expect("guest sse chunk")
        .expect("chunk")
        .expect("bytes");
    assert!(String::from_utf8_lossy(&g_chunk).contains("event: party_room"));

    // Stop room -> guest gets 404
    let (status, stopped) = post_json(&app, "/api/party/stop").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(stopped["active"], false);

    // The open guest stream is told the room closed, then ends.
    let closed_chunk = tokio::time::timeout(Duration::from_secs(2), g_stream.next())
        .await
        .expect("guest closed chunk")
        .expect("chunk")
        .expect("bytes");
    assert!(String::from_utf8_lossy(&closed_chunk).contains("event: party_closed"));
    let ended = tokio::time::timeout(Duration::from_secs(2), g_stream.next())
        .await
        .expect("guest stream end");
    assert!(ended.is_none(), "guest stream should end after party_closed");

    let (status, _) = get_json(&app, &format!("/api/party/room/{code}")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn large_answers_are_compressed_and_event_streams_are_not() {
    let db_path = make_temp_db_path("compression");
    seed_sample_db(&db_path);
    let app = build_router(db_path.clone(), Arc::new(LiveHub::new(15, true)));

    let get = |uri: &'static str| {
        app.clone().oneshot(
            local_request()
                .uri(uri)
                .header(header::ACCEPT_ENCODING, "gzip")
                .body(Body::empty())
                .unwrap(),
        )
    };

    let overview = get("/api/overview").await.unwrap();
    assert_eq!(overview.status(), StatusCode::OK);
    assert_eq!(overview.headers()[header::CONTENT_ENCODING], "gzip");

    // A compressed stream would sit in the encoder's buffer instead of reaching the page.
    for uri in ["/api/live/stream", "/api/player/stream", "/embed/stream"] {
        let stream = get(uri).await.unwrap();
        assert!(
            !stream.headers().contains_key(header::CONTENT_ENCODING),
            "{uri} must not be compressed"
        );
    }

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn cached_response_bypasses_a_busy_reader_pool() {
    use super::api::query::{ReadPool, cached_json};

    let path = make_temp_db_path("busy_reader_cache");
    let pool = Arc::new(ReadPool::new(&path));
    let headers = axum::http::HeaderMap::new();
    let uri = "/api/overview".parse::<axum::http::Uri>().unwrap();
    cached_json(pool.clone(), uri.clone(), &headers, None, |_| Ok(42))
        .await
        .unwrap();

    let readers = pool.hold_all_readers();
    let response = tokio::time::timeout(
        Duration::from_secs(2),
        cached_json(pool.clone(), uri, &headers, None, |_| -> anyhow::Result<i32> {
            panic!("cache hit ran the database query")
        }),
    )
    .await
    .expect("cache hit waited for a reader")
    .unwrap();
    let body = axum::body::to_bytes(response.into_body(), 100)
        .await
        .unwrap();
    assert_eq!(body, "42");
    drop(readers);
    drop(pool);
    let _ = std::fs::remove_file(path);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_same_question_at_once_is_one_query() {
    use super::api::query::{ReadPool, cached_json};
    use std::sync::atomic::{AtomicUsize, Ordering};

    let path = make_temp_db_path("one_query");
    let writer = Database::open(&path).unwrap();
    let pool = Arc::new(ReadPool::new(&path));
    let runs = Arc::new(AtomicUsize::new(0));
    let ask = || {
        let (pool, runs) = (pool.clone(), runs.clone());
        tokio::spawn(async move {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(header::ACCEPT_ENCODING, "br, gzip;q=0.8".parse().unwrap());
            let uri = "/api/overview".parse().unwrap();
            let response = cached_json(pool, uri, &headers, None, move |_| {
                let run = runs.fetch_add(1, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(300));
                Ok(format!("{run}").repeat(5_000))
            })
            .await
            .unwrap();
            assert_eq!(response.headers()[header::CONTENT_ENCODING], "gzip");
            let body = axum::body::to_bytes(response.into_body(), 10_000).await.unwrap();
            let mut text = String::new();
            std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(&body[..]), &mut text)
                .unwrap();
            assert_eq!(text.len(), 5_002);
            text.as_bytes()[1]
        })
    };

    // Whoever asked first closes the page. The others still get the answer of that query.
    let first = ask();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let others = [ask(), ask(), ask()];
    tokio::time::sleep(Duration::from_millis(50)).await;
    first.abort();
    // A question asked after an analytics write is not answered with what was there before it.
    writer
        .conn
        .execute(
            "INSERT INTO users (user_uri, user_name) VALUES ('spotify:user:new', 'New')",
            [],
        )
        .unwrap();
    let after_write = ask();
    for other in others {
        assert_eq!(other.await.unwrap(), b'0');
    }
    assert_eq!(after_write.await.unwrap(), b'1');
    assert_eq!(runs.load(Ordering::SeqCst), 2);

    drop((pool, writer));
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn overview_compares_two_windows_and_invalidates_after_external_commits() {
    let path = make_temp_db_path("overview_cache");
    seed_sample_db(&path);
    let writer = Database::open(&path).unwrap();
    let app = build_router(path.clone(), Arc::new(LiveHub::new(15, true)));
    let uri = "/api/overview?days=7&users=spotify:user:alice&include_friends=0";
    let (status, initial) = get_json(&app, uri).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(initial["stats"]["total_plays"], 1);
    assert_eq!(initial["friends_summary"], serde_json::json!([]));
    assert_eq!(initial["previous_period"]["total_plays"], 1);
    assert_eq!(get_json(&app, uri).await.1, initial);
    let old = Utc::now().timestamp_millis() - 10 * 86_400_000;
    writer
        .conn
        .execute(
            "INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id, imported)
         SELECT ?1, ?1, user_id, track_id, 1 FROM listen_events ORDER BY id LIMIT 1",
            [old],
        )
        .unwrap();
    let (_, after_insert) = get_json(&app, uri).await;
    assert_eq!(after_insert["stats"]["total_plays"], 1);
    assert_eq!(
        after_insert["previous_period"],
        serde_json::json!({
            "total_plays": 2, "imported_plays": 1, "first_played_ms": old
        })
    );
    writer
        .conn
        .execute(
            "UPDATE listen_events SET was_skipped = 1 WHERE imported = 1",
            [],
        )
        .unwrap();
    assert_eq!(get_json(&app, uri).await.1, initial);
    let (_, all) = get_json(&app, "/api/overview?include_friends=false").await;
    assert!(all["previous_period"].is_null());
    assert_eq!(all["friends_summary"], serde_json::json!([]));
    assert_eq!(
        get_json(&app, "/api/overview").await.1["friends_summary"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    drop((app, writer));
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn compact_overlap_and_pair_bridge_match_the_full_report() {
    let path = make_temp_db_path("compact_overlap");
    seed_sample_db(&path);
    let db = Database::open(&path).unwrap();
    db.conn
        .execute_batch(
            "INSERT INTO tracks (track_uri, track_name, artist_name, artist_uri)
            VALUES ('spotify:track:extra', 'Extra', 'M83', 'spotify:artist:m83');
         INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id)
            SELECT played_at_ms - 300000, logged_at_ms, user_id, last_insert_rowid()
            FROM listen_events WHERE id = 2;
         INSERT INTO artist_genres (artist_uri, genres_json, fetched_at_ms)
            VALUES ('spotify:artist:m83', '[\"dream pop\"]', 1);",
        )
        .unwrap();
    let app = build_router(path.clone(), Arc::new(LiveHub::new(15, true)));
    let (_, full) = get_json(&app, "/api/overlap?days=30").await;
    let pair = &full["friend_pairs"][0];
    assert_eq!(full["bridges_included"], true);
    assert_eq!(pair["friend_a_uri"], "spotify:user:alice");
    assert_eq!(pair["friend_b_uri"], "spotify:user:bob");
    assert_eq!(
        pair["bridge_for_a"]["shared_artist_tracks"][0]["track_name"],
        "Extra"
    );
    assert_eq!(pair["genre_overlap"][0]["genre"], "dream pop");
    let (status, compact) = get_json(&app, "/api/overlap?days=30&compact=1&shared_limit=0").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(compact["bridges_included"], false);
    assert_eq!(compact["total_shared_artists"], 1);
    assert_eq!(compact["total_shared_tracks"], 1);
    assert_eq!(compact["shared_artists"], full["shared_artists"]);
    assert_eq!(compact["shared_tracks"], full["shared_tracks"]);
    let compact_pair = &compact["friend_pairs"][0];
    assert_eq!(compact_pair["genre_overlap"], serde_json::json!([]));
    assert_eq!(
        compact_pair["top_shared_genres"],
        serde_json::json!(["dream pop"])
    );
    for key in ["friend_a_uri", "friend_b_uri"] {
        assert_eq!(compact_pair[key], pair[key]);
    }
    assert_eq!(
        compact["trendsetter_leaderboard"],
        full["trendsetter_leaderboard"]
    );
    for key in ["bridge_for_a", "bridge_for_b"] {
        assert!(compact_pair.get(key).is_none());
    }
    let (status, bridge) = get_json(
        &app,
        "/api/overlap/bridge?a=Alice&b=Bob&days=30&users=spotify:user:alice,spotify:user:bob",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    for key in ["bridge_for_a", "bridge_for_b", "genre_overlap"] {
        assert_eq!(bridge[key], pair[key]);
    }
    let (_, reverse) = get_json(&app, "/api/overlap/bridge?a=spotify:user:bob&b=Alice").await;
    assert_eq!(reverse["bridge_for_b"], pair["bridge_for_a"]);
    let (status, _) = get_json(
        &app,
        "/api/overlap/bridge?a=Alice&b=Bob&users=spotify:user:alice",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    drop((app, db));
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn compact_overlap_can_fetch_past_the_default_shared_limit() {
    let path = make_temp_db_path("compact_shared_limit");
    seed_sample_db(&path);
    let db = Database::open(&path).unwrap();
    db.conn
        .execute_batch(
            "WITH RECURSIVE numbers(n) AS (
                 VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 400
             )
             INSERT INTO tracks (track_uri, track_name, artist_name)
                 SELECT 'spotify:track:more' || n, 'Track ' || n, 'Artist ' || n FROM numbers;
             INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id)
                 SELECT 1, 1, u.id, t.id FROM users u CROSS JOIN tracks t
                 WHERE t.track_uri LIKE 'spotify:track:more%';",
        )
        .unwrap();
    let app = build_router(path.clone(), Arc::new(LiveHub::new(15, true)));
    for (suffix, expected) in [("", 400), ("&shared_limit=1", 1), ("&shared_limit=0", 401)] {
        let uri = format!("/api/overlap?compact=1{suffix}");
        let (status, report) = get_json(&app, &uri).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(report["total_shared_artists"], 401);
        assert_eq!(report["total_shared_tracks"], 401);
        assert_eq!(report["shared_artists"].as_array().unwrap().len(), expected);
        assert_eq!(report["shared_tracks"].as_array().unwrap().len(), expected);
        assert_eq!(report["bridges_included"], false);
        assert!(report["friend_pairs"][0].get("bridge_for_a").is_none());
    }
    drop((app, db));
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn pair_bridge_prioritizes_uris_over_duplicate_and_colliding_names() {
    let path = make_temp_db_path("pair_identity");
    seed_sample_db(&path);
    let db = Database::open(&path).unwrap();
    db.conn
        .execute_batch(
            "UPDATE users SET user_name = 'Zoe';
             INSERT INTO tracks (track_uri, track_name, artist_name)
                 VALUES ('spotify:track:extra', 'Extra', 'M83');
             INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id)
                 SELECT 1, 1, id, last_insert_rowid() FROM users WHERE user_uri = 'spotify:user:bob';
             INSERT INTO users (user_uri, user_name) VALUES ('spotify:user:other', 'spotify:user:bob');
             INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id)
                 SELECT 1, 1, last_insert_rowid(), id FROM tracks WHERE track_uri = 'spotify:track:111';",
        )
        .unwrap();
    let app = build_router(path.clone(), Arc::new(LiveHub::new(15, true)));
    let (_, compact) = get_json(&app, "/api/overlap?compact=1").await;
    let pair = compact["friend_pairs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|pair| pair["friend_a"] == "Zoe" && pair["friend_b"] == "Zoe")
        .unwrap();
    assert_eq!(pair["friend_a_uri"], "spotify:user:alice");
    assert_eq!(pair["friend_b_uri"], "spotify:user:bob");

    for (query, direction) in [
        ("a=spotify:user:alice&b=SPOTIFY:USER:BOB", "bridge_for_a"),
        ("a=spotify:user:bob&b=spotify:user:alice", "bridge_for_b"),
        ("a=Zoe&b=spotify:user:alice", "bridge_for_b"),
    ] {
        let (status, bridge) = get_json(&app, &format!("/api/overlap/bridge?{query}")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            bridge[direction]["shared_artist_tracks"][0]["track_name"], "Extra",
            "{query}"
        );
    }
    drop((app, db));
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn test_sleep_timer_endpoints_and_sse_stream() {
    let db_path = make_temp_db_path("sleep-timer-endpoints");
    let _ = Database::open(&db_path).expect("open db");

    let live = Arc::new(LiveHub::new(15, false));
    let player = Arc::new(PlayerHub::new(false));
    let listen_along = Arc::new(ListenAlongManager::new(Arc::new(
        MockWebListenAlongPlayer::new(),
    )));
    let app = build_router_with_hubs(
        db_path.clone(),
        db_path.parent().unwrap().to_path_buf(),
        live,
        player.clone(),
        listen_along,
        AllowedHosts::default(),
    );

    // Initially inactive.
    let (status, initial) = get_json(&app, "/api/player/sleep-timer").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(initial["active"], false);
    assert!(initial["mode"].is_null());

    // Invalid duration returns 400 invalid_input.
    let (status, bad) = send_json_body(
        &app,
        Method::POST,
        "/api/player/sleep-timer",
        serde_json::json!({ "mode": "duration", "minutes": 0 }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(bad["code"], "invalid_input");

    // End of track with no track loaded returns 400 no_active_track.
    let (status, no_track) = send_json_body(
        &app,
        Method::POST,
        "/api/player/sleep-timer",
        serde_json::json!({ "mode": "end_of_track" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(no_track["code"], "no_active_track");

    // Set duration timer for 15 minutes.
    let (status, set) = send_json_body(
        &app,
        Method::POST,
        "/api/player/sleep-timer",
        serde_json::json!({ "mode": "duration", "minutes": 15 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(set["active"], true);
    assert_eq!(set["mode"], "duration");
    assert_eq!(set["duration_ms"], 15 * 60_000);
    assert!(set["ends_at_ms"].as_i64().is_some());
    assert!(set["remaining_ms"].as_i64().unwrap_or(0) > 0);

    // Verify /api/stream emits event: sleep_timer with active state.
    let resp = app
        .clone()
        .oneshot(
            local_request()
                .uri("/api/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("stream sse response");
    assert_eq!(resp.status(), StatusCode::OK);
    let mut body_stream = resp.into_body().into_data_stream();
    let mut saw_sleep_timer = false;
    for _ in 0..10 {
        let Some(chunk) = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("sse chunk timeout")
        else {
            break;
        };
        let text = String::from_utf8(chunk.expect("sse bytes").to_vec()).expect("utf8");
        if text.contains("event: sleep_timer") {
            assert!(text.contains("\"active\":true"));
            assert!(text.contains("\"mode\":\"duration\""));
            saw_sleep_timer = true;
            break;
        }
    }
    assert!(saw_sleep_timer, "expected /api/stream to emit event: sleep_timer");

    // Publish a track and switch to end_of_track mode.
    player
        .publish(PlayerSnapshot {
            connected: true,
            is_playing: true,
            is_paused: false,
            duration_ms: 180_000,
            track: Some(crate::spotify::PlayerTrack {
                uri: "spotify:track:night".to_string(),
                name: "Night Song".to_string(),
                artists: Vec::new(),
                all_artists: String::new(),
                album: None,
                cover_url: None,
                duration_ms: 180_000,
                item_type: "track".to_string(),
                spotify_url: String::new(),
            }),
            ..Default::default()
        })
        .await;

    let (status, eot) = send_json_body(
        &app,
        Method::POST,
        "/api/player/sleep-timer",
        serde_json::json!({ "mode": "end_of_track" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(eot["active"], true);
    assert_eq!(eot["mode"], "end_of_track");
    assert_eq!(eot["track_uri"], "spotify:track:night");
    assert_eq!(eot["track_name"], "Night Song");

    // Cancel via DELETE.
    let (status, cancelled) = send_json_body(
        &app,
        Method::DELETE,
        "/api/player/sleep-timer",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cancelled["active"], false);
    assert!(cancelled["mode"].is_null());

    let _ = std::fs::remove_file(&db_path);
}

#[tokio::test]
async fn response_cache_preserves_on_disjoint_writes_and_invalidates_on_data_writes() {
    use super::api::query::{ReadPool, cached_json, cached_json_with_presence};
    use std::sync::atomic::{AtomicUsize, Ordering};

    let path = make_temp_db_path("disjoint_cache");
    seed_sample_db(&path);
    let writer = Database::open(&path).unwrap();
    let pool = Arc::new(ReadPool::new_initialized(&path));
    let headers = axum::http::HeaderMap::new();
    let overview_uri: axum::http::Uri = "/api/overview".parse().unwrap();
    let profiles_uri: axum::http::Uri = "/api/profiles".parse().unwrap();
    let overview_runs = Arc::new(AtomicUsize::new(0));
    let profiles_runs = Arc::new(AtomicUsize::new(0));

    let ask_overview = || {
        let (pool, uri, headers, runs) = (
            pool.clone(),
            overview_uri.clone(),
            headers.clone(),
            overview_runs.clone(),
        );
        async move {
            cached_json_with_presence(pool, uri, &headers, None, move |_| {
                Ok(runs.fetch_add(1, Ordering::SeqCst) + 1)
            })
            .await
            .unwrap()
        }
    };
    let ask_profiles = || {
        let (pool, uri, headers, runs) = (
            pool.clone(),
            profiles_uri.clone(),
            headers.clone(),
            profiles_runs.clone(),
        );
        async move {
            cached_json(pool, uri, &headers, None, move |_| {
                Ok(runs.fetch_add(1, Ordering::SeqCst) + 1)
            })
            .await
            .unwrap()
        }
    };

    // Prime both caches.
    ask_overview().await;
    ask_profiles().await;
    assert_eq!(overview_runs.load(Ordering::SeqCst), 1);
    assert_eq!(profiles_runs.load(Ordering::SeqCst), 1);

    // 1. Disjoint auxiliary writes (app_settings, library_pages, mood_pictures) must NOT flush either cache.
    writer.set_setting_json("theme", &"midnight").unwrap();
    writer
        .keep_library_page("alice", "spotify:album:1", &"cached", 1_000)
        .unwrap();
    writer
        .keep_mood_picture("alice", "chill", "pic-1", b"jpeg")
        .unwrap();
    ask_overview().await;
    ask_profiles().await;
    assert_eq!(overview_runs.load(Ordering::SeqCst), 1);
    assert_eq!(profiles_runs.load(Ordering::SeqCst), 1);

    // 2. presence_sessions write invalidates /api/overview (which reads presence_sessions)
    //    but preserves /api/profiles (and other Analytics-domain endpoints).
    let sid = writer
        .start_session("spotify:user:alice", "Alice", 1_700_000_000_000)
        .unwrap();
    writer.touch_session(sid, 1_700_000_120_000, false).unwrap();
    ask_overview().await;
    ask_profiles().await;
    assert_eq!(overview_runs.load(Ordering::SeqCst), 2);
    assert_eq!(profiles_runs.load(Ordering::SeqCst), 1);

    // 3. A presence-only begin_write() transaction also preserves Analytics-domain caches.
    {
        let tx = writer.begin_write().unwrap();
        writer.touch_session(sid, 1_700_000_300_000, false).unwrap();
        tx.commit().unwrap();
    }
    ask_overview().await;
    ask_profiles().await;
    assert_eq!(overview_runs.load(Ordering::SeqCst), 3);
    assert_eq!(profiles_runs.load(Ordering::SeqCst), 1);

    // 4. Write to listen_events (or any profile/track/liked table) MUST invalidate BOTH immediately.
    writer
        .conn
        .execute(
            "INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id)
             SELECT played_at_ms + 5000, logged_at_ms + 5000, user_id, track_id
             FROM listen_events ORDER BY id LIMIT 1",
            [],
        )
        .unwrap();
    ask_overview().await;
    ask_profiles().await;
    assert_eq!(overview_runs.load(Ordering::SeqCst), 4);
    assert_eq!(profiles_runs.load(Ordering::SeqCst), 2);

    // 5. External write followed by an app_settings write must still invalidate (no missed external commit).
    let external = Database::open(&path).unwrap();
    external
        .conn
        .execute(
            "UPDATE friend_profiles SET user_name = 'Alice Updated' WHERE user_uri = 'spotify:user:alice'",
            [],
        )
        .unwrap();
    writer.set_setting_json("theme", &"day").unwrap();
    ask_overview().await;
    ask_profiles().await;
    assert_eq!(overview_runs.load(Ordering::SeqCst), 5);
    assert_eq!(profiles_runs.load(Ordering::SeqCst), 3);

    drop((pool, writer, external));
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn history_profiles_and_friends_songs_use_cache_and_invalidate_on_writes() {
    let path = make_temp_db_path("cached_endpoints");
    seed_sample_db(&path);
    let writer = Database::open(&path).unwrap();
    let app = build_router(path.clone(), Arc::new(LiveHub::new(15, true)));

    // Paginated /api/history caches both page 0 and page 1 (reusing cached total on offset > 0).
    let (s0, page0) = get_json(&app, "/api/history?limit=1&offset=0").await;
    assert_eq!(s0, StatusCode::OK);
    assert_eq!(page0["total"], 2);
    assert_eq!(page0["items"].as_array().unwrap().len(), 1);
    assert_eq!(page0["has_more"], true);

    let (s1, page1) = get_json(&app, "/api/history?limit=1&offset=1").await;
    assert_eq!(s1, StatusCode::OK);
    assert_eq!(page1["total"], 2);
    assert_eq!(page1["offset"], 1);
    assert_eq!(page1["items"].as_array().unwrap().len(), 1);
    assert_eq!(page1["has_more"], false);

    // /api/profiles & /api/friends/songs return expected results and invalidate on writes.
    let (sp, profiles) = get_json(&app, "/api/profiles").await;
    assert_eq!(sp, StatusCode::OK);
    assert!(profiles.is_array());

    let (sf, friends_songs) = get_json(&app, "/api/friends/songs").await;
    assert_eq!(sf, StatusCode::OK);
    assert!(friends_songs["items"].is_array());

    // Inserting a new listen invalidates /api/history immediately.
    writer
        .conn
        .execute(
            "INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id)
             SELECT played_at_ms + 9999, logged_at_ms + 9999, user_id, track_id
             FROM listen_events ORDER BY id LIMIT 1",
            [],
        )
        .unwrap();
    let (_, page0_after) = get_json(&app, "/api/history?limit=1&offset=0").await;
    assert_eq!(page0_after["total"], 3);
    let (_, page1_after) = get_json(&app, "/api/history?limit=1&offset=1").await;
    assert_eq!(page1_after["total"], 3);
    assert_eq!(page1_after["has_more"], true);

    // Verify Brotli negotiation on non-precompressed responses when client sends Accept-Encoding: br.
    let resp = app
        .clone()
        .oneshot(
            local_request()
                .uri("/api/changes")
                .header(header::ACCEPT_ENCODING, "br")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    drop((app, writer));
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn response_cache_disjoint_writes_never_swallow_concurrent_data_or_presence_writes() {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;

    use axum::http::HeaderMap;

    use crate::db::cache_sync::{self, DisjointTable};
    use crate::spotify::UserProfileSnapshot;
    use crate::web::api::query::{ReadPool, cached_json, cached_json_with_presence};

    let path = make_temp_db_path("disjoint_concurrent_safety");
    seed_sample_db(&path);
    let app = build_router(path.clone(), Arc::new(LiveHub::new(15, true)));

    // Warm /api/profiles, /api/friends/songs, and /api/overview caches.
    let (sp, _) = get_json(&app, "/api/profiles").await;
    assert_eq!(sp, StatusCode::OK);
    let (sf, _) = get_json(&app, "/api/friends/songs").await;
    assert_eq!(sf, StatusCode::OK);
    let (so, _) = get_json(&app, "/api/overview").await;
    assert_eq!(so, StatusCode::OK);

    // Hammer app_settings (Auxiliary) from a background thread while performing non-disjoint
    // profile/liked-track writes and PresenceSessions writes from another connection.
    let stop = Arc::new(AtomicBool::new(false));
    let bg_stop = Arc::clone(&stop);
    let bg_path = path.clone();
    let bg = std::thread::spawn(move || {
        let aux_db = Database::open(&bg_path).unwrap();
        let mut i = 0u64;
        while !bg_stop.load(Ordering::Relaxed) {
            aux_db.set_setting_json("churn_key", &i).unwrap();
            i += 1;
            std::thread::yield_now();
        }
    });

    let writer = Database::open(&path).unwrap();
    let base_now = Utc::now().timestamp_millis();
    for round in 0..15 {
        let name = format!("Alice Round {round}");
        writer
            .upsert_profile(&UserProfileSnapshot {
                user_uri: "spotify:user:alice".to_string(),
                user_name: name.clone(),
                image_url: None,
                color: None,
                followers_count: Some(100 + round as i64),
                following_count: Some(10),
                recently_played_artists: Vec::new(),
                recently_played_artists_present: true,
                public_playlists: Vec::new(),
                public_playlists_present: true,
                total_public_playlists_count: Some(0),
            })
            .unwrap();
        let (_, profiles) = get_json(&app, "/api/profiles").await;
        let alice = profiles
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["user_uri"] == "spotify:user:alice")
            .expect("alice profile");
        assert_eq!(
            alice["user_name"].as_str(),
            Some(name.as_str()),
            "auxiliary writes must never swallow upsert_profile invalidation (round {round})"
        );

        let saved = round % 2 == 0;
        writer
            .change_liked_tracks(
                &["spotify:track:111".to_string()],
                saved,
                base_now + round as i64,
            )
            .unwrap();
        let (_, songs) = get_json(&app, "/api/friends/songs").await;
        let t1 = songs["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["uri"] == "spotify:track:111")
            .expect("spotify:track:111 in friends songs");
        assert_eq!(
            t1["is_saved"].as_bool(),
            Some(saved),
            "auxiliary writes must never swallow change_liked_tracks invalidation (round {round})"
        );

        let sid = writer
            .start_session(
                "spotify:user:alice",
                &name,
                base_now - 3_600_000 + (round as i64) * 60_000,
            )
            .unwrap();
        writer
            .end_session(sid, base_now - 3_570_000 + (round as i64) * 60_000)
            .unwrap();
        let (_, overview) = get_json(&app, "/api/overview").await;
        assert!(
            overview["stats"]["session_count"].as_i64().unwrap() > round as i64,
            "auxiliary writes must never drop PresenceSessions invalidation on /api/overview (round {round})"
        );
        tokio::time::sleep(Duration::from_millis(2)).await;
    }

    stop.store(true, Ordering::Relaxed);
    bg.join().unwrap();

    // Deterministic check: even when PRAGMA data_version has already been observed at the latest
    // value, note_disjoint_commit(PresenceSessions) must still flush AnalyticsWithPresence entries
    // while keeping Analytics-domain entries intact.
    let pool = Arc::new(ReadPool::new(&path));
    let overview_runs = Arc::new(AtomicUsize::new(0));
    let profiles_runs = Arc::new(AtomicUsize::new(0));
    let headers = HeaderMap::new();
    let ask_overview = || {
        let pool = Arc::clone(&pool);
        let runs = Arc::clone(&overview_runs);
        let headers = headers.clone();
        async move {
            cached_json_with_presence(pool, "/api/overview".parse().unwrap(), &headers, None, move |_| {
                Ok(runs.fetch_add(1, Ordering::SeqCst) + 1)
            })
            .await
            .unwrap()
        }
    };
    let ask_profiles = || {
        let pool = Arc::clone(&pool);
        let runs = Arc::clone(&profiles_runs);
        let headers = headers.clone();
        async move {
            cached_json(pool, "/api/profiles".parse().unwrap(), &headers, None, move |_| {
                Ok(runs.fetch_add(1, Ordering::SeqCst) + 1)
            })
            .await
            .unwrap()
        }
    };
    ask_overview().await;
    ask_profiles().await;
    assert_eq!(overview_runs.load(Ordering::SeqCst), 1);
    assert_eq!(profiles_runs.load(Ordering::SeqCst), 1);

    // Notify PresenceSessions with no new SQLite commit (after == self.version): overview MUST flush.
    let canonical = cache_sync::canonical_db_key(&path);
    cache_sync::with_observers(&canonical, |obs| {
        obs.note_disjoint_commit(DisjointTable::PresenceSessions)
    });
    ask_overview().await;
    ask_profiles().await;
    assert_eq!(overview_runs.load(Ordering::SeqCst), 2);
    assert_eq!(profiles_runs.load(Ordering::SeqCst), 1);

    drop((pool, app, writer));
    let _ = std::fs::remove_file(path);
}
