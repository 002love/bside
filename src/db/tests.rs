use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use chrono::{Datelike, Duration, Local, Timelike, Utc};
use rusqlite::{Connection, params};

use super::schema::LISTENS_MIGRATIONS;
use super::*;
use crate::spotify::{
    FriendActivity, FriendTrack, FriendUser, NamedUri, PublicPlaylist, TrackContext,
    UserProfileSnapshot,
};

static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

fn temp_db_path(label: &str) -> (PathBuf, PathBuf) {
    let n = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "bside_test_{}_{}_{}",
        label,
        std::process::id(),
        n
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let db_path = dir.join("test.db");
    (dir, db_path)
}

fn sample_activity(ts: i64, track_uri: &str, track_name: &str) -> FriendActivity {
    FriendActivity {
        timestamp: ts,
        playing: true,
        user: FriendUser {
            uri: "spotify:user:alice123".to_string(),
            name: "Alice".to_string(),
            image_url: None,
        },
        track: FriendTrack {
            uri: track_uri.to_string(),
            name: track_name.to_string(),
            image_url: None,
            album: Some(NamedUri {
                uri: "spotify:album:1".to_string(),
                name: "Test Album".to_string(),
            }),
            artist: Some(NamedUri {
                uri: "spotify:artist:1".to_string(),
                name: "Test Artist".to_string(),
            }),
            context: Some(TrackContext {
                uri: "spotify:playlist:1".to_string(),
                name: "Chill Mix".to_string(),
                index: Some(0),
                context_type: "playlist".to_string(),
                owner: Some("spotify".to_string()),
                is_private: false,
                image_url: None,
            }),
            item_type: "track".to_string(),
            artists: vec![
                NamedUri {
                    uri: "spotify:artist:1".to_string(),
                    name: "Test Artist".to_string(),
                },
                NamedUri {
                    uri: "spotify:artist:2".to_string(),
                    name: "Guest Artist".to_string(),
                },
            ],
            duration_ms: Some(200_000),
            popularity: Some(72),
            explicit: Some(true),
            track_number: Some(3),
            disc_number: Some(1),
            isrc: Some("USRC17607839".to_string()),
            album_type: Some("ALBUM".to_string()),
            release_date: Some("2021-05-14".to_string()),
            album_label: Some("Indie Records".to_string()),
            cover_url: Some("https://i.scdn.co/image/abc123".to_string()),
        },
    }
}

#[test]
fn deduplicates_and_queries_stats() {
    let (dir, db_path) = temp_db_path("dedup");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let mut a1 = sample_activity(now_ms - 60_000, "spotify:track:1", "Song One");
    a1.playing = false;
    let mut a1_live = a1.clone();
    a1_live.playing = true;
    let a2 = sample_activity(now_ms - 30_000, "spotify:track:2", "Song Two");

    assert!(db.insert_listen(&a1).unwrap());
    assert!(!db.insert_listen(&a1_live).unwrap()); // duplicate updates is_playing_seen
    assert!(db.insert_listen(&a2).unwrap());

    let playing_seen: i64 = db
        .conn
        .query_row(
            "SELECT is_playing_seen FROM listens WHERE track_uri = 'spotify:track:1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(playing_seen, 1);

    let hist = db.query_history(Some("alice"), Some(1), Some(10)).unwrap();
    assert_eq!(hist.len(), 2);
    assert_eq!(hist[0].track_name, "Song Two");
    assert_eq!(hist[1].track_name, "Song One");
    assert_eq!(
        hist[0].all_artists.as_deref(),
        Some("Test Artist, Guest Artist")
    );
    assert_eq!(hist[0].duration_ms, Some(200_000));
    assert_eq!(hist[0].popularity, Some(72));
    assert_eq!(hist[0].explicit, Some(true));
    assert_eq!(hist[0].isrc.as_deref(), Some("USRC17607839"));

    let stats = db.query_stats(Some("alice"), Some(1)).unwrap();
    assert_eq!(stats.total_plays, 2);
    assert_eq!(stats.unique_tracks, 2);
    assert_eq!(stats.unique_artists, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn migrates_v1_schema_cleanly() {
    let (dir, db_path) = temp_db_path("migrate_v1");
    std::fs::create_dir_all(&dir).unwrap();

    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "
            CREATE TABLE listens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                played_at_ms INTEGER NOT NULL,
                logged_at_ms INTEGER NOT NULL,
                user_uri TEXT NOT NULL,
                user_name TEXT NOT NULL,
                track_uri TEXT NOT NULL,
                track_name TEXT NOT NULL,
                artist_name TEXT NOT NULL,
                artist_uri TEXT,
                album_name TEXT,
                album_uri TEXT,
                context_name TEXT,
                context_uri TEXT,
                UNIQUE(user_uri, track_uri, played_at_ms)
            );
            INSERT INTO listens (
                played_at_ms, logged_at_ms, user_uri, user_name,
                track_uri, track_name, artist_name
            ) VALUES (
                1700000000000, 1700000001000, 'spotify:user:legacy', 'Legacy User',
                'spotify:track:old1', 'Old Song', 'Old Artist'
            );
            ",
        )
        .unwrap();
    }

    let db = Database::open(&db_path).unwrap();

    let mut cols = HashSet::new();
    {
        let mut stmt = db.conn.prepare("PRAGMA table_info(listens)").unwrap();
        let rows = stmt.query_map([], |row| row.get::<_, String>(1)).unwrap();
        for col in rows {
            cols.insert(col.unwrap());
        }
    }
    for (col_name, _) in LISTENS_MIGRATIONS {
        assert!(cols.contains(*col_name), "Missing migrated column {col_name}");
    }

    let now_ms = Utc::now().timestamp_millis();
    let new_act = sample_activity(now_ms, "spotify:track:new1", "New Song");
    assert!(db.insert_listen(&new_act).unwrap());

    let hist = db.query_history(None, None, None).unwrap();
    assert_eq!(hist.len(), 2);
    assert_eq!(hist[0].track_name, "New Song");
    assert_eq!(hist[1].track_name, "Old Song");
    assert_eq!(hist[1].item_type, "track");
    assert!(!hist[1].context_is_private);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn tracks_skips_and_sessions() {
    let (dir, db_path) = temp_db_path("skips_sessions");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    // Track 1: 200s track, switched after 30s -> skipped
    let t1_start = now_ms - 600_000;
    let a1 = sample_activity(t1_start, "spotify:track:skip1", "Skipped Song");
    db.insert_listen(&a1).unwrap();
    db.finalize_play(
        &a1.user.uri,
        &a1.track.uri,
        t1_start,
        t1_start + 30_000,
        Some(200_000),
        true,
    )
    .unwrap();

    // Track 2: 200s track, switched after 190s -> completed
    let t2_start = now_ms - 400_000;
    let a2 = sample_activity(t2_start, "spotify:track:comp1", "Completed Song");
    db.insert_listen(&a2).unwrap();
    db.finalize_play(
        &a2.user.uri,
        &a2.track.uri,
        t2_start,
        t2_start + 190_000,
        Some(200_000),
        true,
    )
    .unwrap();

    // Track 3: 200s track, stopped (not switched) after 170s (85%) -> completed
    let t3_start = now_ms - 200_000;
    let a3 = sample_activity(t3_start, "spotify:track:comp2", "Stopped Late Song");
    db.insert_listen(&a3).unwrap();
    db.finalize_play(
        &a3.user.uri,
        &a3.track.uri,
        t3_start,
        t3_start + 170_000,
        Some(200_000),
        false,
    )
    .unwrap();

    // Track 4: 200s track, stopped after 40s -> unknown (None)
    let t4_start = now_ms - 100_000;
    let a4 = sample_activity(t4_start, "spotify:track:unk1", "Paused Early Song");
    db.insert_listen(&a4).unwrap();
    db.finalize_play(
        &a4.user.uri,
        &a4.track.uri,
        t4_start,
        t4_start + 40_000,
        Some(200_000),
        false,
    )
    .unwrap();

    let hist = db.query_history(Some("alice"), Some(1), None).unwrap();
    let by_uri: HashMap<_, _> = hist.iter().map(|r| (r.track_uri.as_str(), r)).collect();
    assert_eq!(by_uri["spotify:track:skip1"].was_skipped, Some(true));
    assert_eq!(by_uri["spotify:track:skip1"].listened_ms, Some(30_000));
    assert_eq!(by_uri["spotify:track:comp1"].was_skipped, Some(false));
    assert_eq!(by_uri["spotify:track:comp1"].listened_ms, Some(190_000));
    assert_eq!(by_uri["spotify:track:comp2"].was_skipped, Some(false));
    assert_eq!(by_uri["spotify:track:unk1"].was_skipped, None);

    // Sessions
    let sid = db
        .start_session("spotify:user:alice123", "Alice", now_ms - 600_000)
        .unwrap();
    db.touch_session(sid, now_ms - 400_000, true).unwrap();
    db.touch_session(sid, now_ms - 200_000, true).unwrap();
    db.end_session(sid, now_ms - 100_000).unwrap();

    let (tracks_played, ended_at): (i64, Option<i64>) = db
        .conn
        .query_row(
            "SELECT tracks_played, ended_at_ms FROM presence_sessions WHERE id = ?1",
            params![sid],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(tracks_played, 2);
    assert_eq!(ended_at, Some(now_ms - 100_000));

    let stats = db.query_stats(Some("alice"), Some(1)).unwrap();
    assert_eq!(stats.skipped_plays, 1);
    assert_eq!(stats.completed_plays, 2);
    assert_eq!(stats.most_skipped_tracks.len(), 1);
    assert_eq!(stats.most_skipped_tracks[0].1, "Skipped Song");
    assert_eq!(stats.session_count, 1);
    assert_eq!(stats.avg_session_ms, Some(500_000));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn rebuilds_hidden_playlists_and_lists_contexts() {
    let (dir, db_path) = temp_db_path("rebuild_contexts");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let mut p1 = sample_activity(now_ms - 300_000, "spotify:track:AAA", "Secret Track A");
    p1.track.context = Some(TrackContext {
        uri: "spotify:playlist:secret123".to_string(),
        name: "Late Night Secret".to_string(),
        index: Some(0),
        context_type: "playlist".to_string(),
        owner: Some("alice123".to_string()),
        is_private: true,
        image_url: None,
    });
    let mut p2 = sample_activity(now_ms - 200_000, "spotify:track:AAA", "Secret Track A");
    p2.track.context = p1.track.context.clone();

    let mut p3 = sample_activity(now_ms - 100_000, "spotify:episode:EP99", "Secret Ep");
    p3.track.item_type = "episode".to_string();
    p3.track.context = p1.track.context.clone();

    let mut liked = sample_activity(now_ms - 50_000, "spotify:track:LIKED1", "Liked Track");
    liked.track.context = Some(TrackContext {
        uri: "spotify:user:alice123:collection".to_string(),
        name: "Liked Songs".to_string(),
        index: None,
        context_type: "liked_songs".to_string(),
        owner: Some("alice123".to_string()),
        is_private: true,
        image_url: None,
    });

    let public_pl = sample_activity(now_ms - 10_000, "spotify:track:PUB1", "Public Track");

    for a in [&p1, &p2, &p3, &liked, &public_pl] {
        db.insert_listen(a).unwrap();
    }

    let all_ctx = db.query_contexts(Some("alice"), false).unwrap();
    assert_eq!(all_ctx.len(), 3);

    let priv_ctx = db.query_contexts(Some("alice"), true).unwrap();
    assert_eq!(priv_ctx.len(), 2);
    assert_eq!(priv_ctx[0].context_name, "Late Night Secret");
    assert_eq!(priv_ctx[0].unique_tracks, 2);
    assert_eq!(priv_ctx[0].total_plays, 3);
    assert!(priv_ctx[0].is_private);

    let rebuilt = db.rebuild_playlist(Some("alice"), "secret123").unwrap();
    assert_eq!(rebuilt.len(), 2);
    assert_eq!(rebuilt[0].track_name, "Secret Track A");
    assert_eq!(rebuilt[0].play_count, 2);
    assert_eq!(rebuilt[0].spotify_url, "https://open.spotify.com/track/AAA");
    assert_eq!(rebuilt[1].track_name, "Secret Ep");
    assert_eq!(
        rebuilt[1].spotify_url,
        "https://open.spotify.com/episode/EP99"
    );

    let rebuilt_liked = db.rebuild_playlist(Some("alice"), "liked_songs").unwrap();
    assert_eq!(rebuilt_liked.len(), 1);
    assert_eq!(rebuilt_liked[0].track_name, "Liked Track");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn tracks_profile_changes_and_public_playlists() {
    let (dir, db_path) = temp_db_path("profiles");
    let db = Database::open(&db_path).unwrap();

    let snap1 = UserProfileSnapshot {
        user_uri: "spotify:user:bob".to_string(),
        user_name: "Bob".to_string(),
        image_url: Some("https://img/bob1.jpg".to_string()),
        color: Some(12345),
        followers_count: Some(10),
        following_count: Some(25),
        public_playlists: vec![PublicPlaylist {
            uri: "spotify:playlist:pl1".to_string(),
            name: "Gym Mix".to_string(),
            owner_name: Some("Bob".to_string()),
            owner_uri: Some("spotify:user:bob".to_string()),
            followers_count: Some(5),
            image_url: None,
        }],
        recently_played_artists: vec![NamedUri {
            uri: "spotify:artist:a1".to_string(),
            name: "Daft Punk".to_string(),
        }],
    };

    let diff1 = db.upsert_profile(&snap1).unwrap();
    assert_eq!(diff1.renamed_from, None);
    assert!(diff1.new_playlists.is_empty());
    assert_eq!(diff1.followers_delta, None);

    let snap2 = UserProfileSnapshot {
        user_uri: "spotify:user:bob".to_string(),
        user_name: "Bobby".to_string(),
        image_url: Some("https://img/bob2.jpg".to_string()),
        color: Some(12345),
        followers_count: Some(14),
        following_count: Some(26),
        public_playlists: vec![
            PublicPlaylist {
                uri: "spotify:playlist:pl1".to_string(),
                name: "Gym Mix".to_string(),
                owner_name: Some("Bobby".to_string()),
                owner_uri: Some("spotify:user:bob".to_string()),
                followers_count: Some(7),
                image_url: None,
            },
            PublicPlaylist {
                uri: "spotify:playlist:pl2".to_string(),
                name: "Road Trip".to_string(),
                owner_name: Some("Bobby".to_string()),
                owner_uri: Some("spotify:user:bob".to_string()),
                followers_count: Some(1),
                image_url: None,
            },
        ],
        recently_played_artists: vec![
            NamedUri {
                uri: "spotify:artist:a1".to_string(),
                name: "Daft Punk".to_string(),
            },
            NamedUri {
                uri: "spotify:artist:a2".to_string(),
                name: "Justice".to_string(),
            },
        ],
    };

    let diff2 = db.upsert_profile(&snap2).unwrap();
    assert_eq!(diff2.renamed_from.as_deref(), Some("Bob"));
    assert_eq!(diff2.new_playlists, vec!["Road Trip".to_string()]);
    assert_eq!(diff2.followers_delta, Some(4));

    let profiles = db.query_profiles(Some("bobby")).unwrap();
    assert_eq!(profiles.len(), 1);
    assert_eq!(profiles[0].user_name, "Bobby");
    assert_eq!(profiles[0].followers_count, Some(14));
    assert_eq!(profiles[0].public_playlists.len(), 2);
    assert_eq!(profiles[0].recently_played_artists.len(), 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn computes_enhanced_stats_and_streaks() {
    let (dir, db_path) = temp_db_path("enhanced_stats");
    let db = Database::open(&db_path).unwrap();

    let now = Local::now();
    let day0 = now.timestamp_millis();
    let day1 = (now - Duration::days(1)).timestamp_millis();
    let day2 = (now - Duration::days(2)).timestamp_millis();
    // gap on day 3
    let day4 = (now - Duration::days(4)).timestamp_millis();
    let day5 = (now - Duration::days(5)).timestamp_millis();

    let mut a0 = sample_activity(day0, "spotify:track:s0", "Mainstream Hit");
    a0.track.popularity = Some(95);
    a0.track.release_date = Some("2023-01-01".to_string());
    a0.track.explicit = Some(true);
    a0.track.duration_ms = Some(180_000);

    let mut a1 = sample_activity(day1, "spotify:track:s1", "Obscure Gem");
    a1.track.popularity = Some(12);
    a1.track.release_date = Some("1998-06-10".to_string());
    a1.track.explicit = Some(false);
    a1.track.duration_ms = Some(240_000);

    let mut a2 = sample_activity(day2, "spotify:track:s2", "Mid Track");
    a2.track.popularity = Some(50);
    a2.track.release_date = Some("2021-11-20".to_string());
    a2.track.explicit = Some(false);
    a2.track.duration_ms = Some(200_000);

    let mut a4 = sample_activity(day4, "spotify:track:s4", "Older Track 1");
    a4.track.popularity = Some(43);
    a4.track.release_date = Some("2015-03-01".to_string());
    a4.track.explicit = Some(false);
    a4.track.duration_ms = Some(210_000);

    let mut a5 = sample_activity(day5, "spotify:track:s5", "Older Track 2");
    a5.track.popularity = None;
    a5.track.release_date = None;
    a5.track.explicit = None;
    a5.track.duration_ms = None;

    for a in [&a0, &a1, &a2, &a4, &a5] {
        db.insert_listen(a).unwrap();
    }

    let stats = db.query_stats(Some("alice"), Some(30)).unwrap();
    assert_eq!(stats.total_plays, 5);
    assert_eq!(stats.total_listened_ms, 180_000 + 240_000 + 200_000 + 210_000);
    assert_eq!(stats.known_duration_plays, 4);
    assert_eq!(stats.explicit_plays, 1);
    assert_eq!(stats.avg_popularity, Some(50.0));
    assert_eq!(
        stats.most_obscure_track,
        Some(("Test Artist".to_string(), "Obscure Gem".to_string(), 12))
    );
    assert_eq!(
        stats.most_mainstream_track,
        Some(("Test Artist".to_string(), "Mainstream Hit".to_string(), 95))
    );
    assert_eq!(stats.release_decades[0], ("2020s".to_string(), 2));
    assert_eq!(stats.context_breakdown, vec![("playlist".to_string(), 5)]);
    assert_eq!(stats.active_days, 5);
    assert_eq!(stats.longest_streak_days, 3);
    assert_eq!(stats.current_streak_days, 3);
    assert_eq!(stats.weekday.iter().sum::<i64>(), 5);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn computes_friend_overlap_and_trendsetters() {
    let (dir, db_path) = temp_db_path("overlap");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let make_play = |user_uri: &str,
                     user_name: &str,
                     artist: &str,
                     track_uri: &str,
                     track_name: &str,
                     ts: i64| {
        let mut a = sample_activity(ts, track_uri, track_name);
        a.user.uri = user_uri.to_string();
        a.user.name = user_name.to_string();
        a.track.artist = Some(NamedUri {
            uri: format!("spotify:artist:{artist}"),
            name: artist.to_string(),
        });
        a.track.artists = vec![NamedUri {
            uri: format!("spotify:artist:{artist}"),
            name: artist.to_string(),
        }];
        a
    };

    // Alice plays SharedTrack1 first, Bob plays it later, Carol plays it last
    // Bob plays SharedTrack2 first, Alice plays it later
    // Carol also shares ArtistB with Bob only
    let plays = vec![
        make_play(
            "spotify:user:alice",
            "Alice",
            "ArtistA",
            "spotify:track:shared1",
            "Shared One",
            now_ms - 500_000,
        ),
        make_play(
            "spotify:user:bob",
            "Bob",
            "ArtistA",
            "spotify:track:shared1",
            "Shared One",
            now_ms - 400_000,
        ),
        make_play(
            "spotify:user:carol",
            "Carol",
            "ArtistA",
            "spotify:track:shared1",
            "Shared One",
            now_ms - 300_000,
        ),
        make_play(
            "spotify:user:bob",
            "Bob",
            "ArtistB",
            "spotify:track:shared2",
            "Shared Two",
            now_ms - 250_000,
        ),
        make_play(
            "spotify:user:alice",
            "Alice",
            "ArtistB",
            "spotify:track:shared2",
            "Shared Two",
            now_ms - 200_000,
        ),
        make_play(
            "spotify:user:alice",
            "Alice",
            "ArtistA",
            "spotify:track:shared3",
            "Shared Three",
            now_ms - 150_000,
        ),
        make_play(
            "spotify:user:bob",
            "Bob",
            "ArtistA",
            "spotify:track:shared3",
            "Shared Three",
            now_ms - 100_000,
        ),
        make_play(
            "spotify:user:carol",
            "Carol",
            "ArtistC",
            "spotify:track:carol_only",
            "Carol Only",
            now_ms - 50_000,
        ),
    ];

    for p in &plays {
        db.insert_listen(p).unwrap();
    }

    let report = db.query_overlap(Some(7), &[]).unwrap();
    assert_eq!(report.friend_pairs.len(), 3);
    // Alice & Bob have identical artist & track sets -> compatibility 1.0
    assert_eq!(report.friend_pairs[0].friend_a, "Alice");
    assert_eq!(report.friend_pairs[0].friend_b, "Bob");
    assert!((report.friend_pairs[0].artist_jaccard - 1.0).abs() < 1e-9);
    assert!((report.friend_pairs[0].track_jaccard - 1.0).abs() < 1e-9);
    assert!((report.friend_pairs[0].compatibility_score - 1.0).abs() < 1e-9);

    assert_eq!(report.shared_artists.len(), 2);
    assert_eq!(report.shared_artists[0].0, "ArtistA");
    assert_eq!(report.shared_artists[0].1.len(), 3);

    assert_eq!(report.shared_tracks.len(), 3);
    assert_eq!(report.shared_tracks[0].track_name, "Shared One");
    assert_eq!(report.shared_tracks[0].first_player_name, "Alice");
    assert_eq!(report.shared_tracks[0].friends_who_played.len(), 3);

    // Alice played Shared One and Shared Three first (2); Bob played Shared Two first (1)
    assert_eq!(
        report.trendsetter_leaderboard,
        vec![("Alice".to_string(), 2), ("Bob".to_string(), 1)]
    );

    // Filtered overlap (only Alice & Carol)
    let filtered = db
        .query_overlap(Some(7), &["alice".to_string(), "carol".to_string()])
        .unwrap();
    assert_eq!(filtered.friend_pairs.len(), 1);
    assert_eq!(filtered.shared_tracks.len(), 1);
    assert_eq!(filtered.shared_tracks[0].track_name, "Shared One");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn tracks_inferred_repeats() {
    let (dir, db_path) = temp_db_path("inferred_repeats");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let base_ts = now_ms - 500_000;
    let a = sample_activity(base_ts, "spotify:track:loop1", "Looping Track");
    assert!(db.insert_listen(&a).unwrap());

    let cycle2_ts = base_ts + 200_000;
    assert!(db.insert_inferred_repeat(&a, cycle2_ts).unwrap());
    // Duplicate repeat cycle is ignored
    assert!(!db.insert_inferred_repeat(&a, cycle2_ts).unwrap());

    let hist = db.query_history(Some("alice"), Some(1), Some(10)).unwrap();
    assert_eq!(hist.len(), 2);
    assert_eq!(hist[0].played_at_ms, cycle2_ts);
    assert!(hist[0].inferred_repeat);
    assert_eq!(hist[1].played_at_ms, base_ts);
    assert!(!hist[1].inferred_repeat);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn populates_heatmap_grid_in_stats() {
    let (dir, db_path) = temp_db_path("heatmap_grid");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let ts1 = now_ms - 60_000;
    let ts2 = now_ms - 30_000;
    let a1 = sample_activity(ts1, "spotify:track:h1", "Heat 1");
    let a2 = sample_activity(ts2, "spotify:track:h2", "Heat 2");
    db.insert_listen(&a1).unwrap();
    db.insert_listen(&a2).unwrap();

    let stats = db.query_stats(Some("alice"), Some(1)).unwrap();
    let total_cells: i64 = stats
        .heatmap_grid
        .iter()
        .flat_map(|row| row.iter())
        .sum();
    assert_eq!(total_cells, 2);

    for ts in [ts1, ts2] {
        let dt = millis_to_local(ts).unwrap();
        let wd = dt.weekday().num_days_from_monday() as usize;
        let hour = dt.hour() as usize;
        assert!(stats.heatmap_grid[wd][hour] >= 1);
        assert_eq!(stats.weekday[wd], stats.heatmap_grid[wd].iter().sum::<i64>());
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn records_profile_changelog_events() {
    let (dir, db_path) = temp_db_path("profile_events");
    let db = Database::open(&db_path).unwrap();

    let snap1 = UserProfileSnapshot {
        user_uri: "spotify:user:bob".to_string(),
        user_name: "Bob".to_string(),
        image_url: None,
        color: None,
        followers_count: Some(10),
        following_count: Some(20),
        public_playlists: vec![
            PublicPlaylist {
                uri: "spotify:playlist:pl1".to_string(),
                name: "Gym Mix".to_string(),
                owner_name: Some("Bob".to_string()),
                owner_uri: Some("spotify:user:bob".to_string()),
                followers_count: Some(5),
                image_url: None,
            },
            PublicPlaylist {
                uri: "spotify:playlist:pl_old".to_string(),
                name: "Old Mix".to_string(),
                owner_name: Some("Bob".to_string()),
                owner_uri: Some("spotify:user:bob".to_string()),
                followers_count: Some(1),
                image_url: None,
            },
        ],
        recently_played_artists: vec![NamedUri {
            uri: "spotify:artist:a1".to_string(),
            name: "Daft Punk".to_string(),
        }],
    };

    // First insert should not create changelog events.
    let diff1 = db.upsert_profile(&snap1).unwrap();
    assert!(diff1.renamed_from.is_none());
    assert!(diff1.new_playlists.is_empty());
    assert!(diff1.removed_playlists.is_empty());
    assert!(diff1.new_recent_artists.is_empty());
    assert!(db.query_profile_events(None, None, None).unwrap().is_empty());

    // Second snapshot: rename, follower delta -2, pl_old removed, pl2 added, new artist Justice.
    let snap2 = UserProfileSnapshot {
        user_uri: "spotify:user:bob".to_string(),
        user_name: "Bobby".to_string(),
        image_url: None,
        color: None,
        followers_count: Some(8),
        following_count: Some(20),
        public_playlists: vec![
            PublicPlaylist {
                uri: "spotify:playlist:pl1".to_string(),
                name: "Gym Mix".to_string(),
                owner_name: Some("Bobby".to_string()),
                owner_uri: Some("spotify:user:bob".to_string()),
                followers_count: Some(5),
                image_url: None,
            },
            PublicPlaylist {
                uri: "spotify:playlist:pl2".to_string(),
                name: "Road Trip".to_string(),
                owner_name: Some("Bobby".to_string()),
                owner_uri: Some("spotify:user:bob".to_string()),
                followers_count: Some(2),
                image_url: None,
            },
        ],
        recently_played_artists: vec![
            NamedUri {
                uri: "spotify:artist:a1".to_string(),
                name: "Daft Punk".to_string(),
            },
            NamedUri {
                uri: "spotify:artist:a2".to_string(),
                name: "Justice".to_string(),
            },
        ],
    };

    let diff2 = db.upsert_profile(&snap2).unwrap();
    assert_eq!(diff2.renamed_from.as_deref(), Some("Bob"));
    assert_eq!(diff2.followers_delta, Some(-2));
    assert_eq!(diff2.new_playlists, vec!["Road Trip".to_string()]);
    assert_eq!(diff2.removed_playlists, vec!["Old Mix".to_string()]);
    assert_eq!(diff2.new_recent_artists, vec!["Justice".to_string()]);

    let events = db.query_profile_events(Some("bobby"), Some(1), Some(20)).unwrap();
    assert_eq!(events.len(), 5);
    let types: HashSet<&str> = events.iter().map(|e| e.event_type.as_str()).collect();
    assert!(types.contains("rename"));
    assert!(types.contains("followers"));
    assert!(types.contains("playlist_added"));
    assert!(types.contains("playlist_removed"));
    assert!(types.contains("recent_artist"));

    // Re-upserting identical snapshot should produce no new diffs or events.
    let diff3 = db.upsert_profile(&snap2).unwrap();
    assert!(diff3.renamed_from.is_none());
    assert!(diff3.followers_delta.is_none());
    assert!(diff3.new_playlists.is_empty());
    assert!(diff3.removed_playlists.is_empty());
    assert!(diff3.new_recent_artists.is_empty());
    assert_eq!(db.query_profile_events(None, None, None).unwrap().len(), 5);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn query_stats_for_users_supports_multiple_users() {
    let (dir, db_path) = temp_db_path("stats_multi_user");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let mut alice = sample_activity(now_ms - 60_000, "spotify:track:a1", "Alice Song");
    alice.user.uri = "spotify:user:alice".to_string();
    alice.user.name = "Alice".to_string();

    let mut bob = sample_activity(now_ms - 50_000, "spotify:track:b1", "Bob Song");
    bob.user.uri = "spotify:user:bob".to_string();
    bob.user.name = "Bob".to_string();

    let mut carol = sample_activity(now_ms - 40_000, "spotify:track:c1", "Carol Song");
    carol.user.uri = "spotify:user:carol".to_string();
    carol.user.name = "Carol".to_string();

    for a in [&alice, &bob, &carol] {
        db.insert_listen(a).unwrap();
    }

    let stats_ab = db
        .query_stats_for_users(
            &["spotify:user:alice".to_string(), "spotify:user:bob".to_string()],
            Some(7),
        )
        .unwrap();
    assert_eq!(stats_ab.total_plays, 2);
    assert_eq!(stats_ab.unique_tracks, 2);

    let stats_all = db.query_stats_for_users(&[], Some(7)).unwrap();
    assert_eq!(stats_all.total_plays, 3);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn query_contexts_and_rebuild_for_users_support_days_covers_and_listeners() {
    let (dir, db_path) = temp_db_path("contexts_multi_user");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();
    let old_ms = (Utc::now() - Duration::days(20)).timestamp_millis();

    // Seed friend profiles with avatars and a public playlist image
    db.upsert_profile(&UserProfileSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        user_name: "Alice".to_string(),
        image_url: Some("https://img/alice.jpg".to_string()),
        color: None,
        followers_count: None,
        following_count: None,
        public_playlists: vec![PublicPlaylist {
            uri: "spotify:playlist:pl_fpp".to_string(),
            name: "FPP Playlist".to_string(),
            owner_name: Some("Alice".to_string()),
            owner_uri: Some("spotify:user:alice".to_string()),
            followers_count: None,
            image_url: Some("https://img/fpp_cover.jpg".to_string()),
        }],
        recently_played_artists: vec![],
    })
    .unwrap();
    db.upsert_profile(&UserProfileSnapshot {
        user_uri: "spotify:user:bob".to_string(),
        user_name: "Bob".to_string(),
        image_url: Some("https://img/bob.jpg".to_string()),
        color: None,
        followers_count: None,
        following_count: None,
        public_playlists: vec![],
        recently_played_artists: vec![],
    })
    .unwrap();

    // Recent listen on pl_fpp without context_image_url -> should fallback to fpp.image_url
    let mut a_recent = sample_activity(now_ms - 60_000, "spotify:track:t1", "Recent Track");
    a_recent.user.uri = "spotify:user:alice".to_string();
    a_recent.user.name = "Alice".to_string();
    a_recent.track.cover_url = Some("https://img/track_cover.jpg".to_string());
    a_recent.track.context = Some(TrackContext {
        uri: "spotify:playlist:pl_fpp".to_string(),
        name: "FPP Playlist".to_string(),
        index: None,
        context_type: "playlist".to_string(),
        owner: Some("Alice".to_string()),
        is_private: false,
        image_url: None,
    });

    // Bob also listens to pl_fpp -> listeners should have both Alice and Bob
    let mut b_recent = a_recent.clone();
    b_recent.timestamp = now_ms - 30_000;
    b_recent.user.uri = "spotify:user:bob".to_string();
    b_recent.user.name = "Bob".to_string();

    // Old listen (20 days ago) -> excluded when days = Some(7)
    let mut a_old = sample_activity(old_ms, "spotify:track:t_old", "Old Track");
    a_old.user.uri = "spotify:user:alice".to_string();
    a_old.user.name = "Alice".to_string();
    a_old.track.context = Some(TrackContext {
        uri: "spotify:playlist:pl_old".to_string(),
        name: "Old Playlist".to_string(),
        index: None,
        context_type: "playlist".to_string(),
        owner: Some("Alice".to_string()),
        is_private: false,
        image_url: Some("https://img/direct_ctx.jpg".to_string()),
    });

    for a in [&a_recent, &b_recent, &a_old] {
        db.insert_listen(a).unwrap();
    }

    let recent_ctx = db
        .query_contexts_for_users(
            &["spotify:user:alice".to_string(), "spotify:user:bob".to_string()],
            Some(7),
            false,
        )
        .unwrap();
    // Both Alice and Bob have a ContextSummary row for pl_fpp; pl_old is filtered out by days=7
    assert_eq!(recent_ctx.len(), 2);
    assert!(recent_ctx.iter().all(|c| c.context_uri == "spotify:playlist:pl_fpp"));
    assert_eq!(
        recent_ctx[0].image_url.as_deref(),
        Some("https://img/fpp_cover.jpg")
    );
    assert_eq!(recent_ctx[0].listeners.len(), 2);
    let listener_imgs: HashMap<&str, Option<&str>> = recent_ctx[0]
        .listeners
        .iter()
        .map(|l| (l.user_uri.as_str(), l.image_url.as_deref()))
        .collect();
    assert_eq!(listener_imgs["spotify:user:alice"], Some("https://img/alice.jpg"));
    assert_eq!(listener_imgs["spotify:user:bob"], Some("https://img/bob.jpg"));

    // All-time includes pl_old with its direct context_image_url
    let all_ctx = db
        .query_contexts_for_users(&["spotify:user:alice".to_string()], None, false)
        .unwrap();
    assert_eq!(all_ctx.len(), 2);
    let old_ctx = all_ctx
        .iter()
        .find(|c| c.context_uri == "spotify:playlist:pl_old")
        .unwrap();
    assert_eq!(old_ctx.image_url.as_deref(), Some("https://img/direct_ctx.jpg"));

    // rebuild_playlist_for_users with days filter + cover_url
    let rebuilt_recent = db
        .rebuild_playlist_for_users(
            &["spotify:user:alice".to_string(), "spotify:user:bob".to_string()],
            Some(7),
            "pl_fpp",
        )
        .unwrap();
    assert_eq!(rebuilt_recent.len(), 1);
    assert_eq!(rebuilt_recent[0].play_count, 2);
    assert_eq!(
        rebuilt_recent[0].cover_url.as_deref(),
        Some("https://img/track_cover.jpg")
    );

    let rebuilt_old_filtered = db
        .rebuild_playlist_for_users(&["spotify:user:alice".to_string()], Some(7), "pl_old")
        .unwrap();
    assert!(rebuilt_old_filtered.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn query_profiles_and_events_for_users() {
    let (dir, db_path) = temp_db_path("profiles_multi_user");
    let db = Database::open(&db_path).unwrap();

    let make_snap = |uri: &str, name: &str, followers: i64| UserProfileSnapshot {
        user_uri: uri.to_string(),
        user_name: name.to_string(),
        image_url: None,
        color: None,
        followers_count: Some(followers),
        following_count: None,
        public_playlists: vec![],
        recently_played_artists: vec![],
    };

    db.upsert_profile(&make_snap("spotify:user:alice", "Alice", 10)).unwrap();
    db.upsert_profile(&make_snap("spotify:user:alice", "Alice", 15)).unwrap();
    db.upsert_profile(&make_snap("spotify:user:bob", "Bob", 20)).unwrap();
    db.upsert_profile(&make_snap("spotify:user:bob", "Bob", 22)).unwrap();
    db.upsert_profile(&make_snap("spotify:user:carol", "Carol", 30)).unwrap();
    db.upsert_profile(&make_snap("spotify:user:carol", "Carol", 35)).unwrap();

    let profiles = db
        .query_profiles_for_users(&[
            "spotify:user:alice".to_string(),
            "spotify:user:carol".to_string(),
        ])
        .unwrap();
    assert_eq!(profiles.len(), 2);
    assert_eq!(profiles[0].user_name, "Alice");
    assert_eq!(profiles[1].user_name, "Carol");

    let by_uri = db.get_profile_by_uri("spotify:user:bob").unwrap().unwrap();
    assert_eq!(by_uri.user_name, "Bob");
    assert!(db.get_profile_by_uri("spotify:user:nobody").unwrap().is_none());

    let events = db
        .query_profile_events_for_users(
            &[
                "spotify:user:alice".to_string(),
                "spotify:user:bob".to_string(),
            ],
            Some(7),
            10,
        )
        .unwrap();
    assert_eq!(events.len(), 2);
    let event_users: HashSet<&str> = events.iter().map(|e| e.user_uri.as_str()).collect();
    assert!(event_users.contains("spotify:user:alice"));
    assert!(event_users.contains("spotify:user:bob"));
    assert!(!event_users.contains("spotify:user:carol"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn per_user_liked_songs_stay_separate_and_private() {
    let (dir, db_path) = temp_db_path("per_user_liked_songs");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    // Alice listens to shared/unscoped `spotify:collection` with `is_private = false`
    let mut alice_liked = sample_activity(now_ms - 60_000, "spotify:track:alice_only", "Alice Gem");
    alice_liked.user.uri = "spotify:user:alice".to_string();
    alice_liked.user.name = "Alice".to_string();
    alice_liked.track.context = Some(TrackContext {
        uri: "spotify:collection".to_string(),
        name: "Liked Songs".to_string(),
        index: None,
        context_type: "collection".to_string(),
        owner: Some("spotify".to_string()),
        is_private: false,
        image_url: None,
    });

    // Bob listens to `spotify:user:spotify:collection` with `is_private = false`
    let mut bob_liked = sample_activity(now_ms - 30_000, "spotify:track:bob_only", "Bob Gem");
    bob_liked.user.uri = "spotify:user:bob".to_string();
    bob_liked.user.name = "Bob".to_string();
    bob_liked.track.context = Some(TrackContext {
        uri: "spotify:user:spotify:collection".to_string(),
        name: "Liked Songs".to_string(),
        index: None,
        context_type: "collection".to_string(),
        owner: Some("spotify".to_string()),
        is_private: false,
        image_url: None,
    });

    db.insert_listen(&alice_liked).unwrap();
    db.insert_listen(&bob_liked).unwrap();

    // Both must appear as separate private contexts with per-user canonical URIs
    let contexts = db.query_contexts_for_users(&[], None, true).unwrap();
    assert_eq!(contexts.len(), 2);

    let alice_ctx = contexts
        .iter()
        .find(|c| c.user_uri == "spotify:user:alice")
        .expect("Alice Liked Songs context missing");
    assert_eq!(alice_ctx.context_uri, "spotify:user:alice:collection");
    assert_eq!(alice_ctx.context_name, "Liked Songs");
    assert_eq!(alice_ctx.context_owner.as_deref(), Some("Alice"));
    assert!(alice_ctx.is_private);
    assert_eq!(alice_ctx.unique_tracks, 1);
    assert_eq!(alice_ctx.listeners.len(), 1);
    assert_eq!(alice_ctx.listeners[0].user_uri, "spotify:user:alice");

    let bob_ctx = contexts
        .iter()
        .find(|c| c.user_uri == "spotify:user:bob")
        .expect("Bob Liked Songs context missing");
    assert_eq!(bob_ctx.context_uri, "spotify:user:bob:collection");
    assert_eq!(bob_ctx.context_name, "Liked Songs");
    assert_eq!(bob_ctx.context_owner.as_deref(), Some("Bob"));
    assert!(bob_ctx.is_private);
    assert_eq!(bob_ctx.unique_tracks, 1);
    assert_eq!(bob_ctx.listeners.len(), 1);
    assert_eq!(bob_ctx.listeners[0].user_uri, "spotify:user:bob");

    // Rebuilding each user's Liked Songs without a user filter must return ONLY that user's tracks
    let alice_tracks = db
        .rebuild_playlist_for_users(&[], None, "spotify:user:alice:collection")
        .unwrap();
    assert_eq!(alice_tracks.len(), 1);
    assert_eq!(alice_tracks[0].track_uri, "spotify:track:alice_only");

    let bob_tracks = db
        .rebuild_playlist_for_users(&[], None, "spotify:user:bob:collection")
        .unwrap();
    assert_eq!(bob_tracks.len(), 1);
    assert_eq!(bob_tracks[0].track_uri, "spotify:track:bob_only");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repair_v3_migrates_legacy_shared_liked_songs_rows() {
    let (dir, db_path) = temp_db_path("repair_v3_liked_songs");
    {
        let db = Database::open(&db_path).unwrap();
        // Remove v3 marker and insert legacy shared/non-private collection rows directly
        db.conn
            .execute(
                "DELETE FROM schema_meta WHERE key = 'repair_v3_per_user_liked_songs'",
                [],
            )
            .unwrap();

        let now_ms = Utc::now().timestamp_millis();
        db.conn
            .execute(
                "
                INSERT INTO listens (
                    played_at_ms, logged_at_ms, user_uri, user_name,
                    track_uri, track_name, artist_name,
                    context_name, context_uri, context_type, context_owner, context_is_private
                ) VALUES
                    (?1, ?1, 'spotify:user:alice', 'Alice', 'spotify:track:t_a', 'Alice Track', 'Artist A',
                     'Liked Songs', 'spotify:collection', 'collection', 'spotify', 0),
                    (?2, ?2, 'spotify:user:bob', 'Bob', 'spotify:track:t_b', 'Bob Track', 'Artist B',
                     'Liked Songs', 'spotify:user:spotify:collection', 'collection', 'spotify', 0)
                ",
                params![now_ms - 60_000, now_ms - 30_000],
            )
            .unwrap();
    }

    // Re-opening runs repair_v3_per_user_liked_songs automatically
    let db = Database::open(&db_path).unwrap();

    let marker: String = db
        .conn
        .query_row(
            "SELECT value FROM schema_meta WHERE key = 'repair_v3_per_user_liked_songs'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(marker, "1");

    let contexts = db.query_contexts_for_users(&[], None, true).unwrap();
    assert_eq!(contexts.len(), 2);

    let alice_ctx = contexts
        .iter()
        .find(|c| c.user_uri == "spotify:user:alice")
        .unwrap();
    assert_eq!(alice_ctx.context_uri, "spotify:user:alice:collection");
    assert_eq!(alice_ctx.context_name, "Liked Songs");
    assert_eq!(alice_ctx.context_owner.as_deref(), Some("Alice"));
    assert!(alice_ctx.is_private);

    let bob_ctx = contexts
        .iter()
        .find(|c| c.user_uri == "spotify:user:bob")
        .unwrap();
    assert_eq!(bob_ctx.context_uri, "spotify:user:bob:collection");
    assert_eq!(bob_ctx.context_name, "Liked Songs");
    assert_eq!(bob_ctx.context_owner.as_deref(), Some("Bob"));
    assert!(bob_ctx.is_private);

    let alice_rebuilt = db
        .rebuild_playlist_for_users(&[], None, "spotify:user:alice:collection")
        .unwrap();
    assert_eq!(alice_rebuilt.len(), 1);
    assert_eq!(alice_rebuilt[0].track_uri, "spotify:track:t_a");

    let bob_rebuilt = db
        .rebuild_playlist_for_users(&[], None, "spotify:user:bob:collection")
        .unwrap();
    assert_eq!(bob_rebuilt.len(), 1);
    assert_eq!(bob_rebuilt[0].track_uri, "spotify:track:t_b");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn per_user_spotify_dj_stays_separate_and_private() {
    let (dir, db_path) = temp_db_path("per_user_spotify_dj");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    // Alice listens to canonical Spotify AI DJ playlist URI marked public by upstream
    let mut alice_dj = sample_activity(now_ms - 90_000, "spotify:track:alice_dj_only", "Alice DJ Track");
    alice_dj.user.uri = "spotify:user:alice".to_string();
    alice_dj.user.name = "Alice".to_string();
    alice_dj.track.context = Some(TrackContext {
        uri: format!("spotify:playlist:{}", crate::spotify::SPOTIFY_DJ_PLAYLIST_ID),
        name: "DJ".to_string(),
        index: None,
        context_type: "playlist".to_string(),
        owner: Some("spotify".to_string()),
        is_private: false,
        image_url: Some("https://i.scdn.co/image/dj_cover".to_string()),
    });

    // Bob listens to user-prefixed canonical Spotify DJ URI (plus a shared track for overlap)
    let mut bob_dj = sample_activity(now_ms - 60_000, "spotify:track:bob_dj_only", "Bob DJ Track");
    bob_dj.user.uri = "spotify:user:bob".to_string();
    bob_dj.user.name = "Bob".to_string();
    bob_dj.track.context = Some(TrackContext {
        uri: format!(
            "spotify:user:spotify:playlist:{}",
            crate::spotify::SPOTIFY_DJ_PLAYLIST_ID
        ),
        name: "DJ".to_string(),
        index: None,
        context_type: "playlist".to_string(),
        owner: Some("spotify".to_string()),
        is_private: false,
        image_url: Some("https://i.scdn.co/image/dj_cover".to_string()),
    });

    // A regular public playlist with "DJ" in its name must NOT be treated as Spotify DJ
    let mut normal_dj_pl = sample_activity(now_ms - 30_000, "spotify:track:club_track", "Club Track");
    normal_dj_pl.user.uri = "spotify:user:alice".to_string();
    normal_dj_pl.user.name = "Alice".to_string();
    normal_dj_pl.track.context = Some(TrackContext {
        uri: "spotify:playlist:customuserplaylist999".to_string(),
        name: "DJ Mix 2026".to_string(),
        index: None,
        context_type: "playlist".to_string(),
        owner: Some("Alice".to_string()),
        is_private: false,
        image_url: None,
    });

    db.insert_listen(&alice_dj).unwrap();
    db.insert_listen(&bob_dj).unwrap();
    db.insert_listen(&normal_dj_pl).unwrap();

    // Private contexts must contain Alice's DJ and Bob's DJ separately, and NOT the normal DJ Mix playlist
    let priv_contexts = db.query_contexts_for_users(&[], None, true).unwrap();
    assert_eq!(priv_contexts.len(), 2);

    let alice_ctx = priv_contexts
        .iter()
        .find(|c| c.user_uri == "spotify:user:alice")
        .expect("Alice DJ context missing");
    assert_eq!(alice_ctx.context_uri, "spotify:user:alice:dj");
    assert_eq!(alice_ctx.context_name, "DJ");
    assert_eq!(alice_ctx.context_type, "dj");
    assert_eq!(alice_ctx.context_owner.as_deref(), Some("Alice"));
    assert!(alice_ctx.is_private);
    assert_eq!(alice_ctx.unique_tracks, 1);
    assert_eq!(alice_ctx.listeners.len(), 1);
    assert_eq!(alice_ctx.listeners[0].user_uri, "spotify:user:alice");

    let bob_ctx = priv_contexts
        .iter()
        .find(|c| c.user_uri == "spotify:user:bob")
        .expect("Bob DJ context missing");
    assert_eq!(bob_ctx.context_uri, "spotify:user:bob:dj");
    assert_eq!(bob_ctx.context_name, "DJ");
    assert_eq!(bob_ctx.context_type, "dj");
    assert_eq!(bob_ctx.context_owner.as_deref(), Some("Bob"));
    assert!(bob_ctx.is_private);
    assert_eq!(bob_ctx.unique_tracks, 1);
    assert_eq!(bob_ctx.listeners.len(), 1);
    assert_eq!(bob_ctx.listeners[0].user_uri, "spotify:user:bob");

    // Rebuilding each user's DJ without a user filter must return ONLY that user's tracks
    let alice_tracks = db
        .rebuild_playlist_for_users(&[], None, "spotify:user:alice:dj")
        .unwrap();
    assert_eq!(alice_tracks.len(), 1);
    assert_eq!(alice_tracks[0].track_uri, "spotify:track:alice_dj_only");

    let bob_tracks = db
        .rebuild_playlist_for_users(&[], None, "spotify:user:bob:dj")
        .unwrap();
    assert_eq!(bob_tracks.len(), 1);
    assert_eq!(bob_tracks[0].track_uri, "spotify:track:bob_dj_only");

    // Normal playlist named "DJ Mix 2026" stays public and unmodified
    let all_contexts = db.query_contexts_for_users(&[], None, false).unwrap();
    let normal_ctx = all_contexts
        .iter()
        .find(|c| c.context_uri == "spotify:playlist:customuserplaylist999")
        .expect("Normal DJ Mix playlist missing");
    assert!(!normal_ctx.is_private);
    assert_eq!(normal_ctx.context_type, "playlist");
    assert_eq!(normal_ctx.context_name, "DJ Mix 2026");

    // Stats context_breakdown includes "dj" and overlap still compares artists across users
    let stats = db.query_stats_for_users(&[], Some(7)).unwrap();
    assert!(stats.context_breakdown.iter().any(|(ct, cnt)| ct == "dj" && *cnt == 2));
    let overlap = db.query_overlap(Some(7), &[]).unwrap();
    assert_eq!(overlap.friend_pairs.len(), 1);
    assert_eq!(overlap.shared_artists.len(), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repair_v4_migrates_legacy_shared_dj_rows_idempotently() {
    let (dir, db_path) = temp_db_path("repair_v4_dj");
    {
        let db = Database::open(&db_path).unwrap();
        db.conn
            .execute(
                "DELETE FROM schema_meta WHERE key = 'repair_v4_per_user_dj'",
                [],
            )
            .unwrap();

        let now_ms = Utc::now().timestamp_millis();
        let dj_uri = format!("spotify:playlist:{}", crate::spotify::SPOTIFY_DJ_PLAYLIST_ID);
        let dj_user_uri = format!(
            "spotify:user:spotify:playlist:{}",
            crate::spotify::SPOTIFY_DJ_PLAYLIST_ID
        );
        db.conn
            .execute(
                "
                INSERT INTO listens (
                    played_at_ms, logged_at_ms, user_uri, user_name,
                    track_uri, track_name, artist_name,
                    context_name, context_uri, context_type, context_owner, context_is_private, context_image_url
                ) VALUES
                    (?1, ?1, 'spotify:user:alice', 'Alice', 'spotify:track:dj_a', 'Alice DJ', 'Artist A',
                     'DJ', ?4, 'playlist', 'spotify', 0, 'https://i.scdn.co/image/dj'),
                    (?2, ?2, 'spotify:user:bob', 'Bob', 'spotify:track:dj_b', 'Bob DJ', 'Artist B',
                     'DJ', ?5, 'playlist', 'spotify', 0, 'https://i.scdn.co/image/dj'),
                    (?3, ?3, 'spotify:user:alice', 'Alice', 'spotify:track:normal_pl', 'Normal Track', 'Artist C',
                     'DJ', 'spotify:playlist:ordinary123', 'playlist', 'Alice', 0, 'https://i.scdn.co/image/ordinary')
                ",
                params![now_ms - 90_000, now_ms - 60_000, now_ms - 30_000, dj_uri, dj_user_uri],
            )
            .unwrap();
    }

    // Re-opening runs repair_v4_per_user_dj automatically
    let db = Database::open(&db_path).unwrap();

    let marker: String = db
        .conn
        .query_row(
            "SELECT value FROM schema_meta WHERE key = 'repair_v4_per_user_dj'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(marker, "1");

    let priv_contexts = db.query_contexts_for_users(&[], None, true).unwrap();
    assert_eq!(priv_contexts.len(), 2);

    let alice_ctx = priv_contexts
        .iter()
        .find(|c| c.user_uri == "spotify:user:alice")
        .unwrap();
    assert_eq!(alice_ctx.context_uri, "spotify:user:alice:dj");
    assert_eq!(alice_ctx.context_name, "DJ");
    assert_eq!(alice_ctx.context_type, "dj");
    assert_eq!(alice_ctx.context_owner.as_deref(), Some("Alice"));
    assert!(alice_ctx.is_private);

    let bob_ctx = priv_contexts
        .iter()
        .find(|c| c.user_uri == "spotify:user:bob")
        .unwrap();
    assert_eq!(bob_ctx.context_uri, "spotify:user:bob:dj");
    assert_eq!(bob_ctx.context_name, "DJ");
    assert_eq!(bob_ctx.context_type, "dj");
    assert_eq!(bob_ctx.context_owner.as_deref(), Some("Bob"));
    assert!(bob_ctx.is_private);

    // Verify context_image_url was cleared on migrated DJ rows and untouched on ordinary playlist
    let dj_img: Option<String> = db
        .conn
        .query_row(
            "SELECT context_image_url FROM listens WHERE track_uri = 'spotify:track:dj_a'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(dj_img.is_none());

    let (ord_uri, ord_priv, ord_img): (String, i64, Option<String>) = db
        .conn
        .query_row(
            "SELECT context_uri, context_is_private, context_image_url FROM listens WHERE track_uri = 'spotify:track:normal_pl'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(ord_uri, "spotify:playlist:ordinary123");
    assert_eq!(ord_priv, 0);
    assert_eq!(ord_img.as_deref(), Some("https://i.scdn.co/image/ordinary"));

    // Running repair again is idempotent
    super::listens::repair_per_user_dj_conn(&db.conn).unwrap();
    let priv_contexts_after = db.query_contexts_for_users(&[], None, true).unwrap();
    assert_eq!(priv_contexts_after.len(), 2);

    let alice_rebuilt = db
        .rebuild_playlist_for_users(&[], None, "spotify:user:alice:dj")
        .unwrap();
    assert_eq!(alice_rebuilt.len(), 1);
    assert_eq!(alice_rebuilt[0].track_uri, "spotify:track:dj_a");

    let bob_rebuilt = db
        .rebuild_playlist_for_users(&[], None, "spotify:user:bob:dj")
        .unwrap();
    assert_eq!(bob_rebuilt.len(), 1);
    assert_eq!(bob_rebuilt[0].track_uri, "spotify:track:dj_b");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn query_contexts_excludes_track_search_and_unnamed_other_but_keeps_valid_contexts() {
    let (dir, db_path) = temp_db_path("contexts_filter");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let make_ctx_play = |offset_ms: i64, track_uri: &str, ctx: TrackContext| {
        let mut a = sample_activity(now_ms - offset_ms, track_uri, "Song");
        a.track.context = Some(ctx);
        a
    };

    // Should be EXCLUDED:
    let track_ctx = make_ctx_play(
        90_000,
        "spotify:track:t_single",
        TrackContext {
            uri: "spotify:track:t_single".to_string(),
            name: "Single Track".to_string(),
            index: None,
            context_type: "track".to_string(),
            owner: None,
            is_private: false,
            image_url: None,
        },
    );
    let search_ctx = make_ctx_play(
        85_000,
        "spotify:track:t_search",
        TrackContext {
            uri: "spotify:search:daft+punk".to_string(),
            name: String::new(),
            index: None,
            context_type: "search".to_string(),
            owner: None,
            is_private: false,
            image_url: None,
        },
    );
    let unnamed_other = make_ctx_play(
        80_000,
        "spotify:track:t_other_unnamed",
        TrackContext {
            uri: "spotify:unknown:opaque123".to_string(),
            name: String::new(),
            index: None,
            context_type: "other".to_string(),
            owner: None,
            is_private: false,
            image_url: None,
        },
    );

    // Should be INCLUDED:
    let public_playlist = make_ctx_play(
        70_000,
        "spotify:track:t_pub_pl",
        TrackContext {
            uri: "spotify:playlist:pub1".to_string(),
            name: "Public Mix".to_string(),
            index: None,
            context_type: "playlist".to_string(),
            owner: Some("spotify".to_string()),
            is_private: false,
            image_url: None,
        },
    );
    let private_unnamed_playlist = make_ctx_play(
        60_000,
        "spotify:track:t_priv_pl",
        TrackContext {
            uri: "spotify:playlist:priv1".to_string(),
            name: String::new(),
            index: None,
            context_type: "playlist".to_string(),
            owner: None,
            is_private: true,
            image_url: None,
        },
    );
    let liked_songs = make_ctx_play(
        50_000,
        "spotify:track:t_liked",
        TrackContext {
            uri: "spotify:user:alice123:collection".to_string(),
            name: "Liked Songs".to_string(),
            index: None,
            context_type: "liked_songs".to_string(),
            owner: Some("Alice".to_string()),
            is_private: true,
            image_url: None,
        },
    );
    let dj_ctx = make_ctx_play(
        40_000,
        "spotify:track:t_dj",
        TrackContext {
            uri: "spotify:user:alice123:dj".to_string(),
            name: "DJ".to_string(),
            index: None,
            context_type: "dj".to_string(),
            owner: Some("Alice".to_string()),
            is_private: true,
            image_url: None,
        },
    );
    let album_ctx = make_ctx_play(
        30_000,
        "spotify:track:t_album",
        TrackContext {
            uri: "spotify:album:al1".to_string(),
            name: "Great Album".to_string(),
            index: None,
            context_type: "album".to_string(),
            owner: None,
            is_private: false,
            image_url: None,
        },
    );
    let artist_ctx = make_ctx_play(
        20_000,
        "spotify:track:t_artist",
        TrackContext {
            uri: "spotify:artist:ar1".to_string(),
            name: "Great Artist".to_string(),
            index: None,
            context_type: "artist".to_string(),
            owner: None,
            is_private: false,
            image_url: None,
        },
    );
    let named_other = make_ctx_play(
        10_000,
        "spotify:track:t_other_named",
        TrackContext {
            uri: "spotify:custom:named".to_string(),
            name: "Custom Mix".to_string(),
            index: None,
            context_type: "other".to_string(),
            owner: None,
            is_private: false,
            image_url: None,
        },
    );

    for a in [
        &track_ctx,
        &search_ctx,
        &unnamed_other,
        &public_playlist,
        &private_unnamed_playlist,
        &liked_songs,
        &dj_ctx,
        &album_ctx,
        &artist_ctx,
        &named_other,
    ] {
        db.insert_listen(a).unwrap();
    }

    let contexts = db.query_contexts_for_users(&[], None, false).unwrap();
    let uris: HashSet<&str> = contexts.iter().map(|c| c.context_uri.as_str()).collect();

    assert!(!uris.contains("spotify:track:t_single"));
    assert!(!uris.contains("spotify:search:daft+punk"));
    assert!(!uris.contains("spotify:unknown:opaque123"));

    assert!(uris.contains("spotify:playlist:pub1"));
    assert!(uris.contains("spotify:playlist:priv1"));
    assert!(uris.contains("spotify:user:alice123:collection"));
    assert!(uris.contains("spotify:user:alice123:dj"));
    assert!(uris.contains("spotify:album:al1"));
    assert!(uris.contains("spotify:artist:ar1"));
    assert!(uris.contains("spotify:custom:named"));
    assert_eq!(contexts.len(), 7);

    // Every included context should also have its listener populated.
    for ctx in &contexts {
        assert_eq!(ctx.listeners.len(), 1, "missing listener for {}", ctx.context_uri);
    }

    let _ = std::fs::remove_dir_all(&dir);
}
