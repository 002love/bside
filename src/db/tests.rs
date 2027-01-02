use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Utc};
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

/// Local noon, so a play lands on its own calendar day at any hour and across DST changes.
fn local_noon(days_ago: i64) -> i64 {
    (Local::now().date_naive() - Duration::days(days_ago))
        .and_hms_opt(12, 0, 0)
        .unwrap()
        .and_local_timezone(Local)
        .earliest()
        .unwrap()
        .timestamp_millis()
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
            isrc: None,
            album_type: Some("ALBUM".to_string()),
            release_date: Some("2021-05-14".to_string()),
            album_label: Some("Indie Records".to_string()),
            cover_url: Some("https://i.scdn.co/image/abc123".to_string()),
            skipped_intro_ms: 0,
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
    let mut a2 = sample_activity(now_ms - 30_000, "spotify:track:2", "Song Two");
    a2.track.isrc = Some("USRC17607839".to_string());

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
        std::fs::create_dir_all(&dir).unwrap();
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
fn computes_enhanced_stats_and_streaks() {
    let (dir, db_path) = temp_db_path("enhanced_stats");
    let db = Database::open(&db_path).unwrap();

    let day0 = local_noon(0);
    let day1 = local_noon(1);
    let day2 = local_noon(2);
    // gap on day 3
    let day4 = local_noon(4);
    let day5 = local_noon(5);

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
    let today = millis_to_local(day0).unwrap().weekday().num_days_from_monday() as usize;
    assert_eq!(stats.heatmap_grid[today][12], 1);
    assert_eq!(stats.heatmap_grid.iter().flatten().sum::<i64>(), 5);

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
    assert!((report.friend_pairs[0].artist_similarity - 1.0).abs() < 1e-9);
    assert!((report.friend_pairs[0].track_jaccard - 1.0).abs() < 1e-9);
    assert!((report.friend_pairs[0].track_similarity - 1.0).abs() < 1e-9);
    assert!((report.friend_pairs[0].compatibility_score - 1.0).abs() < 1e-9);
    assert_eq!(
        report.friend_pairs[0].top_shared_artists,
        vec!["ArtistA".to_string(), "ArtistB".to_string()]
    );

    assert_eq!(report.shared_artists.len(), 2);
    assert_eq!(report.shared_artists[0].0, "ArtistA");
    assert_eq!(report.shared_artists[0].1.len(), 3);

    assert_eq!(report.shared_tracks.len(), 3);
    assert_eq!(report.shared_tracks[0].track_name, "Shared One");
    assert_eq!(report.shared_tracks[0].first_player_name.as_deref(), Some("Alice"));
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
fn overlap_weighted_cosine_favors_core_taste_over_broad_tail() {
    let (dir, db_path) = temp_db_path("overlap_weighted_cosine");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let mut ts = now_ms - 10_000_000;
    let mut insert = |user_uri: &str, user_name: &str, artist: &str, track_uri: &str| {
        ts += 1_000;
        let mut a = sample_activity(ts, track_uri, track_uri);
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
        db.insert_listen(&a).unwrap();
    };

    // Alice & Roma share two core artists heavily played by both, even though Roma also has
    // a wide tail of 20 one-off artists that would tank raw Jaccard.
    for _ in 0..20 {
        insert("spotify:user:alice", "Alice", "CoreA", "spotify:track:core_a1");
        insert("spotify:user:roma", "Roma", "CoreA", "spotify:track:core_a1");
    }
    for _ in 0..10 {
        insert("spotify:user:alice", "Alice", "CoreB", "spotify:track:core_b1");
        insert("spotify:user:roma", "Roma", "CoreB", "spotify:track:core_b1");
    }
    for i in 0..20 {
        let artist = format!("RomaTail{i}");
        let track = format!("spotify:track:roma_tail_{i}");
        insert("spotify:user:roma", "Roma", &artist, &track);
    }

    // Alice & Bob have tiny libraries and only share 1 single one-off artist/track.
    insert("spotify:user:alice", "Alice", "OneOff", "spotify:track:oneoff");
    insert("spotify:user:bob", "Bob", "OneOff", "spotify:track:oneoff");
    insert("spotify:user:bob", "Bob", "BobOnly1", "spotify:track:bob1");
    insert("spotify:user:bob", "Bob", "BobOnly2", "spotify:track:bob2");

    let report = db.query_overlap(Some(7), &[]).unwrap();
    let alice_roma = report
        .friend_pairs
        .iter()
        .find(|p| {
            (p.friend_a == "Alice" && p.friend_b == "Roma")
                || (p.friend_a == "Roma" && p.friend_b == "Alice")
        })
        .expect("Alice & Roma pair");
    let alice_bob = report
        .friend_pairs
        .iter()
        .find(|p| {
            (p.friend_a == "Alice" && p.friend_b == "Bob")
                || (p.friend_a == "Bob" && p.friend_b == "Alice")
        })
        .expect("Alice & Bob pair");

    // Raw Jaccard would mistakenly rank Alice & Bob higher than Alice & Roma!
    assert!(alice_bob.artist_jaccard > alice_roma.artist_jaccard);
    // Play-weighted cosine similarity ranks Alice & Roma much higher.
    assert!(alice_roma.artist_similarity > alice_bob.artist_similarity);
    assert!(alice_roma.compatibility_score > alice_bob.compatibility_score);
    assert_eq!(
        alice_roma.top_shared_artists,
        vec!["CoreA".to_string(), "CoreB".to_string()]
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn overlap_builds_taste_bridge_recommendations_in_both_directions() {
    let (dir, db_path) = temp_db_path("overlap_taste_bridge");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let mut ts = now_ms - 10_000_000;
    let mut insert =
        |user_uri: &str, user_name: &str, artist: &str, track_uri: &str, track_name: &str| {
            ts += 1_000;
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
            db.insert_listen(&a).unwrap();
        };

    // Shared artist: Both Alice and Roma play SharedArtist, on SharedHit.
    for _ in 0..8 {
        insert(
            "spotify:user:alice",
            "Alice",
            "SharedArtist",
            "spotify:track:shared_hit",
            "Shared Hit",
        );
        insert(
            "spotify:user:roma",
            "Roma",
            "SharedArtist",
            "spotify:track:shared_hit",
            "Shared Hit",
        );
    }
    // Roma also heavily plays two other tracks by SharedArtist that Alice hasn't heard.
    for _ in 0..10 {
        insert(
            "spotify:user:roma",
            "Roma",
            "SharedArtist",
            "spotify:track:roma_deep_cut",
            "Roma Deep Cut",
        );
    }
    for _ in 0..3 {
        insert(
            "spotify:user:roma",
            "Roma",
            "SharedArtist",
            "spotify:track:roma_b_side",
            "Roma B-Side",
        );
    }

    // Roma's core artist completely new to Alice: RomaCore (6 plays on Signature, 2 on Secondary)
    for _ in 0..6 {
        insert(
            "spotify:user:roma",
            "Roma",
            "RomaCore",
            "spotify:track:roma_sig",
            "Signature Anthem",
        );
    }
    for _ in 0..2 {
        insert(
            "spotify:user:roma",
            "Roma",
            "RomaCore",
            "spotify:track:roma_sec",
            "Secondary Song",
        );
    }
    // Minor unseen artist by Roma
    insert(
        "spotify:user:roma",
        "Roma",
        "RomaMinor",
        "spotify:track:roma_minor",
        "Minor Track",
    );

    // Alice's core artist completely new to Roma: AliceCore
    for _ in 0..5 {
        insert(
            "spotify:user:alice",
            "Alice",
            "AliceCore",
            "spotify:track:alice_sig",
            "Alice Signature",
        );
    }

    let report = db.query_overlap(Some(7), &[]).unwrap();
    assert_eq!(report.friend_pairs.len(), 1);
    let pair = &report.friend_pairs[0];
    assert_eq!(pair.friend_a, "Alice");
    assert_eq!(pair.friend_b, "Roma");

    let for_a = pair.bridge_for_a.as_ref().unwrap();
    let for_b = pair.bridge_for_b.as_ref().unwrap();
    // Recommendations for Alice to get closer to Roma:
    assert_eq!(for_a.shared_artist_tracks.len(), 2);
    assert_eq!(for_a.shared_artist_tracks[0].track_name, "Roma Deep Cut");
    assert_eq!(for_a.shared_artist_tracks[0].target_plays, 10);
    assert_eq!(for_a.shared_artist_tracks[1].track_name, "Roma B-Side");

    assert_eq!(for_a.core_artists.len(), 2);
    assert_eq!(for_a.core_artists[0].artist_name, "RomaCore");
    assert_eq!(for_a.core_artists[0].target_plays, 8);
    assert_eq!(for_a.core_artists[0].sample_track_name, "Signature Anthem");
    assert_eq!(for_a.core_artists[0].sample_track_plays, 6);
    assert_eq!(for_a.core_artists[1].artist_name, "RomaMinor");

    // Recommendations for Roma to get closer to Alice:
    assert!(for_b.shared_artist_tracks.is_empty());
    assert_eq!(for_b.core_artists.len(), 1);
    assert_eq!(for_b.core_artists[0].artist_name, "AliceCore");
    assert_eq!(for_b.core_artists[0].sample_track_name, "Alice Signature");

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
        ..Default::default()
    };

    // First insert should not create changelog events.
    let diff1 = db.upsert_profile(&snap1).unwrap();
    assert!(diff1.renamed_from.is_none());
    assert!(diff1.new_playlists.is_empty());
    assert!(diff1.removed_playlists.is_empty());
    assert!(diff1.new_recent_artists.is_empty());
    assert!(db.query_profile_events(None, None, None).unwrap().is_empty());

    // Second snapshot: rename, follower delta -2, pl_old missing (1st miss), pl2 added, new artist Justice.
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
        ..Default::default()
    };

    // 1st missing poll for pl_old should NOT falsely remove it.
    let diff2 = db.upsert_profile(&snap2).unwrap();
    assert_eq!(diff2.renamed_from.as_deref(), Some("Bob"));
    assert_eq!(diff2.followers_delta, Some(-2));
    assert_eq!(diff2.new_playlists, vec!["Road Trip".to_string()]);
    assert!(diff2.removed_playlists.is_empty());
    assert_eq!(diff2.new_recent_artists, vec!["Justice".to_string()]);

    let events_after_first_miss = db.query_profile_events(Some("bobby"), Some(1), Some(20)).unwrap();
    assert_eq!(events_after_first_miss.len(), 4);

    // 2nd consecutive missing poll for pl_old DOES confirm removal.
    let diff3 = db.upsert_profile(&snap2).unwrap();
    assert!(diff3.renamed_from.is_none());
    assert!(diff3.followers_delta.is_none());
    assert!(diff3.new_playlists.is_empty());
    assert_eq!(diff3.removed_playlists, vec!["Old Mix".to_string()]);
    assert!(diff3.new_recent_artists.is_empty());

    let events = db.query_profile_events(Some("bobby"), Some(1), Some(20)).unwrap();
    assert_eq!(events.len(), 5);
    let types: HashSet<&str> = events.iter().map(|e| e.event_type.as_str()).collect();
    assert!(types.contains("rename"));
    assert!(types.contains("followers"));
    assert!(types.contains("playlist_added"));
    assert!(types.contains("playlist_removed"));
    assert!(types.contains("recent_artist"));

    // Re-upserting identical snapshot after removal should produce no new diffs or events.
    let diff4 = db.upsert_profile(&snap2).unwrap();
    assert!(diff4.renamed_from.is_none());
    assert!(diff4.followers_delta.is_none());
    assert!(diff4.new_playlists.is_empty());
    assert!(diff4.removed_playlists.is_empty());
    assert!(diff4.new_recent_artists.is_empty());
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
fn full_user_uris_match_one_person_and_names_still_match_in_part() {
    let (dir, db_path) = temp_db_path("exact_user_uri");
    let db = Database::open(&db_path).unwrap();
    let now = Utc::now().timestamp_millis();
    for (i, (uri, name)) in [
        ("spotify:user:anna", "Anna"),
        ("spotify:user:anna123", "Hannah"),
    ]
    .into_iter()
    .enumerate()
    {
        let mut play = sample_activity(now - 60_000 * (i as i64 + 1), "spotify:track:1", "Song");
        play.user.uri = uri.to_string();
        play.user.name = name.to_string();
        db.insert_listen(&play).unwrap();
    }

    let plays = |user: &str| {
        db.query_stats_for_users(&[user.to_string()], None)
            .unwrap()
            .total_plays
    };
    assert_eq!(plays("spotify:user:anna"), 1);
    assert_eq!(plays("SPOTIFY:USER:Anna123"), 1);
    assert_eq!(plays("ann"), 2, "a typed name still matches in part");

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
        ..Default::default()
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
        ..Default::default()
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
        ..Default::default()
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
        let alice_id = super::listens::upsert_user_conn(&db.conn, "spotify:user:alice", "Alice").unwrap();
        let bob_id = super::listens::upsert_user_conn(&db.conn, "spotify:user:bob", "Bob").unwrap();
        let t_a = super::listens::upsert_track_conn(
            &db.conn, "spotify:track:t_a", "Alice Track", "Artist A",
            None, None, None, "track", None, None, None, None, None, None, None, None, None, None,
        ).unwrap();
        let t_b = super::listens::upsert_track_conn(
            &db.conn, "spotify:track:t_b", "Bob Track", "Artist B",
            None, None, None, "track", None, None, None, None, None, None, None, None, None, None,
        ).unwrap();
        let c_a = super::listens::upsert_context_conn(
            &db.conn, Some("spotify:collection"), Some("Liked Songs"), Some("collection"), Some("spotify"), 0, None,
        ).unwrap();
        let c_b = super::listens::upsert_context_conn(
            &db.conn, Some("spotify:user:spotify:collection"), Some("Liked Songs"), Some("collection"), Some("spotify"), 0, None,
        ).unwrap();
        db.conn
            .execute(
                "
                INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id, context_id)
                VALUES (?1, ?1, ?3, ?4, ?5), (?2, ?2, ?6, ?7, ?8)
                ",
                params![now_ms - 60_000, now_ms - 30_000, alice_id, t_a, c_a, bob_id, t_b, c_b],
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
        let alice_id = super::listens::upsert_user_conn(&db.conn, "spotify:user:alice", "Alice").unwrap();
        let bob_id = super::listens::upsert_user_conn(&db.conn, "spotify:user:bob", "Bob").unwrap();
        let t_a = super::listens::upsert_track_conn(
            &db.conn, "spotify:track:dj_a", "Alice DJ", "Artist A",
            None, None, None, "track", None, None, None, None, None, None, None, None, None, None,
        ).unwrap();
        let t_b = super::listens::upsert_track_conn(
            &db.conn, "spotify:track:dj_b", "Bob DJ", "Artist B",
            None, None, None, "track", None, None, None, None, None, None, None, None, None, None,
        ).unwrap();
        let t_c = super::listens::upsert_track_conn(
            &db.conn, "spotify:track:normal_pl", "Normal Track", "Artist C",
            None, None, None, "track", None, None, None, None, None, None, None, None, None, None,
        ).unwrap();
        let c_a = super::listens::upsert_context_conn(
            &db.conn, Some(&dj_uri), Some("DJ"), Some("playlist"), Some("spotify"), 0, Some("https://i.scdn.co/image/dj"),
        ).unwrap();
        let c_b = super::listens::upsert_context_conn(
            &db.conn, Some(&dj_user_uri), Some("DJ"), Some("playlist"), Some("spotify"), 0, Some("https://i.scdn.co/image/dj"),
        ).unwrap();
        let c_c = super::listens::upsert_context_conn(
            &db.conn, Some("spotify:playlist:ordinary123"), Some("DJ"), Some("playlist"), Some("Alice"), 0, Some("https://i.scdn.co/image/ordinary"),
        ).unwrap();
        db.conn
            .execute(
                "
                INSERT INTO listen_events (played_at_ms, logged_at_ms, user_id, track_id, context_id)
                VALUES (?1, ?1, ?4, ?5, ?6), (?2, ?2, ?7, ?8, ?9), (?3, ?3, ?4, ?10, ?11)
                ",
                params![now_ms - 90_000, now_ms - 60_000, now_ms - 30_000, alice_id, t_a, c_a, bob_id, t_b, c_b, t_c, c_c],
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

#[test]
fn skips_playlist_and_artist_wipe_when_fields_missing_or_total_count_nonzero() {
    let (dir, db_path) = temp_db_path("profile_missing_fields");
    let db = Database::open(&db_path).unwrap();

    let baseline = UserProfileSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        user_name: "Alice".to_string(),
        public_playlists: vec![
            PublicPlaylist {
                uri: "spotify:playlist:p1".to_string(),
                name: "Chill".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_uri: Some("spotify:user:alice".to_string()),
                followers_count: Some(2),
                image_url: None,
            },
            PublicPlaylist {
                uri: "spotify:playlist:p2".to_string(),
                name: "Focus".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_uri: Some("spotify:user:alice".to_string()),
                followers_count: Some(4),
                image_url: None,
            },
        ],
        public_playlists_present: true,
        total_public_playlists_count: Some(2),
        recently_played_artists: vec![NamedUri {
            uri: "spotify:artist:a1".to_string(),
            name: "Daft Punk".to_string(),
        }],
        recently_played_artists_present: true,
        ..Default::default()
    };
    db.upsert_profile(&baseline).unwrap();

    // Poll with missing public_playlists and missing recently_played_artists
    let missing_snap = UserProfileSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        user_name: "Alice".to_string(),
        public_playlists: vec![],
        public_playlists_present: false,
        total_public_playlists_count: None,
        recently_played_artists: vec![],
        recently_played_artists_present: false,
        ..Default::default()
    };
    let diff1 = db.upsert_profile(&missing_snap).unwrap();
    assert!(diff1.removed_playlists.is_empty());
    assert!(diff1.new_playlists.is_empty());

    // Poll with public_playlists: [] but total_public_playlists_count: Some(2) and empty artists
    let inconsistent_snap = UserProfileSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        user_name: "Alice".to_string(),
        public_playlists: vec![],
        public_playlists_present: true,
        total_public_playlists_count: Some(2),
        recently_played_artists: vec![],
        recently_played_artists_present: true,
        ..Default::default()
    };
    for _ in 0..5 {
        let diff = db.upsert_profile(&inconsistent_snap).unwrap();
        assert!(diff.removed_playlists.is_empty());
    }

    let stored = db.get_profile_by_uri("spotify:user:alice").unwrap().unwrap();
    assert_eq!(stored.public_playlists.len(), 2);
    assert_eq!(stored.recently_played_artists.len(), 1);
    assert_eq!(stored.recently_played_artists[0].name, "Daft Punk");
    assert!(db.query_profile_events(None, None, None).unwrap().is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn transient_empty_playlist_wipeout_recovers_with_zero_events_and_confirms_on_third_miss() {
    let (dir, db_path) = temp_db_path("profile_transient_wipeout");
    let db = Database::open(&db_path).unwrap();

    let full = UserProfileSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        user_name: "Alice".to_string(),
        public_playlists: vec![
            PublicPlaylist {
                uri: "spotify:playlist:p1".to_string(),
                name: "Chill".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_uri: Some("spotify:user:alice".to_string()),
                followers_count: None,
                image_url: None,
            },
            PublicPlaylist {
                uri: "spotify:playlist:p2".to_string(),
                name: "Focus".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_uri: Some("spotify:user:alice".to_string()),
                followers_count: None,
                image_url: None,
            },
        ],
        ..Default::default()
    };
    let empty = UserProfileSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        user_name: "Alice".to_string(),
        public_playlists: vec![],
        ..Default::default()
    };

    db.upsert_profile(&full).unwrap();

    // Two consecutive empty polls should NOT remove playlists or emit events
    assert!(db.upsert_profile(&empty).unwrap().removed_playlists.is_empty());
    assert!(db.upsert_profile(&empty).unwrap().removed_playlists.is_empty());
    assert_eq!(
        db.get_profile_by_uri("spotify:user:alice")
            .unwrap()
            .unwrap()
            .public_playlists
            .len(),
        2
    );

    // Recovery poll resets missed_polls to 0 with 0 events emitted
    let rec = db.upsert_profile(&full).unwrap();
    assert!(rec.new_playlists.is_empty());
    assert!(rec.removed_playlists.is_empty());
    assert!(db.query_profile_events(None, None, None).unwrap().is_empty());

    // Now 3 consecutive empty polls confirm total wipeout
    assert!(db.upsert_profile(&empty).unwrap().removed_playlists.is_empty());
    assert!(db.upsert_profile(&empty).unwrap().removed_playlists.is_empty());
    let third = db.upsert_profile(&empty).unwrap();
    assert_eq!(
        third.removed_playlists,
        vec!["Chill".to_string(), "Focus".to_string()]
    );
    assert!(
        db.get_profile_by_uri("spotify:user:alice")
            .unwrap()
            .unwrap()
            .public_playlists
            .is_empty()
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repair_v6_cleans_phantom_playlist_bounce_pairs_and_preserves_real_events() {
    let (dir, db_path) = temp_db_path("repair_v6_churn");
    let db = Database::open(&db_path).unwrap();
    let base_ms = Utc::now().timestamp_millis() - 24 * 3_600_000;

    // Bounce pair within 1 hour -> should BOTH be deleted
    db.insert_profile_event(
        base_ms,
        "spotify:user:alice",
        "Alice",
        "playlist_removed",
        "Removed public playlist 'Late Night'",
    )
    .unwrap();
    db.insert_profile_event(
        base_ms + 30 * 60_000,
        "spotify:user:alice",
        "Alice",
        "playlist_added",
        "Added public playlist 'Late Night'",
    )
    .unwrap();

    // Real standalone removal -> preserved
    db.insert_profile_event(
        base_ms + 10_000,
        "spotify:user:alice",
        "Alice",
        "playlist_removed",
        "Removed public playlist 'Truly Deleted'",
    )
    .unwrap();

    // Real removal and re-add 10 hours later (> 6h) -> both preserved
    db.insert_profile_event(
        base_ms,
        "spotify:user:bob",
        "Bob",
        "playlist_removed",
        "Removed public playlist 'Long Gap'",
    )
    .unwrap();
    db.insert_profile_event(
        base_ms + 10 * 3_600_000,
        "spotify:user:bob",
        "Bob",
        "playlist_added",
        "Added public playlist 'Long Gap'",
    )
    .unwrap();

    // Standalone non-playlist event -> preserved
    db.insert_profile_event(
        base_ms + 20_000,
        "spotify:user:alice",
        "Alice",
        "followers",
        "Followers +2 (now 12)",
    )
    .unwrap();

    // Reset schema_meta key and re-open DB to verify one-time migration executes
    db.conn
        .execute(
            "DELETE FROM schema_meta WHERE key = 'repair_v6_phantom_playlist_churn'",
            [],
        )
        .unwrap();
    drop(db);

    let db2 = Database::open(&db_path).unwrap();
    let remaining = db2.query_profile_events(None, None, None).unwrap();
    assert_eq!(remaining.len(), 4);
    assert!(
        remaining
            .iter()
            .all(|e| !e.summary.contains("Late Night")),
        "phantom bounce pair should be removed"
    );
    assert!(
        remaining
            .iter()
            .any(|e| e.summary.contains("Truly Deleted")),
        "standalone removal should be preserved"
    );
    assert_eq!(
        remaining
            .iter()
            .filter(|e| e.summary.contains("Long Gap"))
            .count(),
        2
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn stats_summary_includes_top_track_covers_daily_plays_and_recent_hourly_grid() {
    let (dir, db_path) = temp_db_path("stats_enriched");
    let db = Database::open(&db_path).unwrap();

    let play = |ts: i64, id: &str, cover: Option<&str>, duration_ms: i64| {
        let mut a = sample_activity(ts, &format!("spotify:track:{id}"), id);
        a.track.cover_url = cover.map(str::to_string);
        a.track.duration_ms = Some(duration_ms);
        db.insert_listen(&a).unwrap();
    };
    // Only the play outside the 7-day window knows AAA's cover; every play should show it.
    play(local_noon(1), "AAA", None, 180_000);
    play(local_noon(20), "AAA", Some("https://i.scdn.co/image/fallback_aaa"), 180_000);
    play(local_noon(0), "AAA", None, 180_000);
    play(local_noon(0) + 200_000, "BBB", Some("https://i.scdn.co/image/direct_bbb"), 200_000);

    let stats = db.query_stats(None, Some(7)).unwrap();
    assert_eq!(stats.top_tracks_detailed.len(), 2);
    assert_eq!(stats.top_tracks_detailed[0].track_uri, "spotify:track:AAA");
    assert_eq!(stats.top_tracks_detailed[0].play_count, 2);
    assert_eq!(
        stats.top_tracks_detailed[0].cover_url.as_deref(),
        Some("https://i.scdn.co/image/fallback_aaa")
    );
    assert_eq!(
        stats.top_tracks_detailed[0].spotify_url,
        "https://open.spotify.com/track/AAA"
    );
    assert_eq!(
        stats.top_tracks_detailed[1].cover_url.as_deref(),
        Some("https://i.scdn.co/image/direct_bbb")
    );

    // daily_plays sorted ascending by local date
    assert_eq!(stats.daily_plays.len(), 2);
    let date = |ts| millis_to_local(ts).unwrap().format("%Y-%m-%d").to_string();
    let yday_str = date(local_noon(1));
    let today_str = date(local_noon(0));
    assert_eq!(stats.daily_plays[0].date, yday_str);
    assert_eq!(stats.daily_plays[0].plays, 1);
    assert_eq!(stats.daily_plays[0].listened_ms, 180_000);
    assert_eq!(stats.daily_plays[1].date, today_str);
    assert_eq!(stats.daily_plays[1].plays, 2);
    assert_eq!(stats.daily_plays[1].listened_ms, 380_000);

    // recent_hourly_grid always has 7 entries ending today
    assert_eq!(stats.recent_hourly_grid.len(), 7);
    assert_eq!(stats.recent_hourly_grid[6].date, today_str);
    assert_eq!(stats.recent_hourly_grid[5].date, yday_str);
    assert_eq!(stats.recent_hourly_grid[6].hours.iter().sum::<i64>(), 2);
    assert_eq!(stats.recent_hourly_grid[5].hours.iter().sum::<i64>(), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn social_relations_baseline_diff_antichurn_mutuals_and_network() {
    use crate::spotify::{SocialProfileItem, SocialRelationSnapshot};

    let (dir, db_path) = temp_db_path("social_tracking");
    let db = Database::open(&db_path).unwrap();

    // Seed tracked friend profiles (Alice, Bob, Carol)
    for (uri, name) in [
        ("spotify:user:alice", "Alice"),
        ("spotify:user:bob", "Bob"),
        ("spotify:user:carol", "Carol"),
    ] {
        db.upsert_profile(&UserProfileSnapshot {
            user_uri: uri.to_string(),
            user_name: name.to_string(),
            image_url: Some(format!("https://img/{name}.jpg")),
            ..Default::default()
        })
        .unwrap();
    }

    let make_item = |uri: &str, name: &str, target_type: &str| SocialProfileItem {
        uri: uri.to_string(),
        name: name.to_string(),
        image_url: None,
        color: None,
        followers_count: None,
        following_count: None,
        target_type: target_type.to_string(),
    };

    // Baseline sync for Alice's followers (Bob) & following (Bob + Daft Punk) -> 0 events emitted
    let alice_followers_v1 = SocialRelationSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        relation_type: "follower".to_string(),
        items: vec![make_item("spotify:user:bob", "Bob", "user")],
        list_present: true,
    };
    let diff_base = db.upsert_social_relations("Alice", &alice_followers_v1).unwrap();
    assert!(diff_base.is_baseline);
    assert!(diff_base.added.is_empty());
    assert!(db.query_profile_events(None, None, None).unwrap().is_empty());

    let alice_following_v1 = SocialRelationSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        relation_type: "following".to_string(),
        items: vec![
            make_item("spotify:user:bob", "Bob", "user"),
            make_item("spotify:artist:daft", "Daft Punk", "artist"),
        ],
        list_present: true,
    };
    db.upsert_social_relations("Alice", &alice_following_v1).unwrap();

    // Missing list_present should be a complete no-op
    let missing_snap = SocialRelationSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        relation_type: "follower".to_string(),
        items: vec![],
        list_present: false,
    };
    let diff_noop = db.upsert_social_relations("Alice", &missing_snap).unwrap();
    assert!(!diff_noop.is_baseline);
    assert!(diff_noop.removed.is_empty());

    // Followers only count as new when first seen after the initial sync, so move that sync back.
    db.conn
        .execute_batch(
            "UPDATE user_social_sync_state SET initial_sync_ms = initial_sync_ms - 1000;
             UPDATE user_social_edges SET first_seen_ms = first_seen_ms - 1000;",
        )
        .unwrap();

    // Subsequent sync: Carol follows Alice, Dave (untracked) follows Alice, Bob is missing (1st miss -> not removed yet)
    let alice_followers_v2 = SocialRelationSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        relation_type: "follower".to_string(),
        items: vec![
            make_item("spotify:user:carol", "Carol", "user"),
            make_item("spotify:user:dave", "Dave", "user"),
        ],
        list_present: true,
    };
    let diff_f2 = db.upsert_social_relations("Alice", &alice_followers_v2).unwrap();
    assert_eq!(diff_f2.added, vec!["Carol".to_string(), "Dave".to_string()]);
    assert!(diff_f2.removed.is_empty());

    // 2nd consecutive miss for Bob -> confirmed removed
    let diff_f3 = db.upsert_social_relations("Alice", &alice_followers_v2).unwrap();
    assert!(diff_f3.added.is_empty());
    assert_eq!(diff_f3.removed, vec!["Bob".to_string()]);

    // Alice also follows Carol -> Carol is now a mutual!
    let alice_following_v2 = SocialRelationSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        relation_type: "following".to_string(),
        items: vec![
            make_item("spotify:user:bob", "Bob", "user"),
            make_item("spotify:user:carol", "Carol", "user"),
            make_item("spotify:artist:daft", "Daft Punk", "artist"),
        ],
        list_present: true,
    };
    db.upsert_social_relations("Alice", &alice_following_v2).unwrap();

    // Carol follows Alice -> mutual edge in social network
    let carol_following = SocialRelationSnapshot {
        user_uri: "spotify:user:carol".to_string(),
        relation_type: "following".to_string(),
        items: vec![make_item("spotify:user:alice", "Alice", "user")],
        list_present: true,
    };
    db.upsert_social_relations("Carol", &carol_following).unwrap();

    // Query user social (excluding artists)
    let report = db
        .query_user_social("spotify:user:alice", Some(7), false)
        .unwrap();
    assert_eq!(report.counts.followers_active, 2); // Carol, Dave
    assert_eq!(report.counts.lost_followers, 1); // Bob
    assert_eq!(report.counts.new_followers, 2); // Carol, Dave
    assert_eq!(report.counts.following_active, 2); // Bob, Carol (Daft Punk excluded)
    assert_eq!(report.counts.mutuals, 1); // Carol

    let carol_follower = report
        .followers
        .iter()
        .find(|e| e.target_uri == "spotify:user:carol")
        .unwrap();
    assert!(carol_follower.is_mutual);
    assert!(carol_follower.is_new);
    assert!(carol_follower.is_tracked_friend);

    let dave_follower = report
        .followers
        .iter()
        .find(|e| e.target_uri == "spotify:user:dave")
        .unwrap();
    assert!(!dave_follower.is_tracked_friend);
    assert!(!dave_follower.is_mutual);

    // Include artists -> following_active becomes 3
    let report_with_artists = db
        .query_user_social("spotify:user:alice", Some(7), true)
        .unwrap();
    assert_eq!(report_with_artists.counts.following_active, 3);

    // Query social network
    let network = db.query_social_network(&[], Some(7)).unwrap();
    assert_eq!(network.tracked_user_count, 3);
    // Tracked following edges: Alice->Bob (non-mutual), Alice->Carol (mutual), Carol->Alice (mutual)
    assert_eq!(network.connections.len(), 3);
    let alice_to_carol = network
        .connections
        .iter()
        .find(|e| e.from_uri == "spotify:user:alice" && e.to_uri == "spotify:user:carol")
        .unwrap();
    assert!(alice_to_carol.is_mutual);
    let alice_to_bob = network
        .connections
        .iter()
        .find(|e| e.from_uri == "spotify:user:alice" && e.to_uri == "spotify:user:bob")
        .unwrap();
    assert!(!alice_to_bob.is_mutual);
    assert!(!network.recent_changes.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

fn insert_artist_listen(
    db: &Database,
    ts: i64,
    user_uri: &str,
    user_name: &str,
    artist_id: &str,
    track_id: &str,
) {
    let mut a = sample_activity(ts, &format!("spotify:track:{track_id}"), track_id);
    a.user.uri = user_uri.to_string();
    a.user.name = user_name.to_string();
    let artist = NamedUri {
        uri: format!("spotify:artist:{artist_id}"),
        name: artist_id.to_string(),
    };
    a.track.artist = Some(artist.clone());
    a.track.artists = vec![artist];
    db.insert_listen(&a).unwrap();
}

fn artist_genres(artist_id: &str, genres: &[&str]) -> crate::spotify::ArtistGenres {
    crate::spotify::ArtistGenres {
        artist_uri: format!("spotify:artist:{artist_id}"),
        artist_name: Some(artist_id.to_string()),
        genres: genres.iter().map(|g| g.to_string()).collect(),
    }
}

#[test]
fn genre_cache_tracks_pending_refresh_and_missing_artists() {
    let (dir, db_path) = temp_db_path("genre_cache");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();

    let mut ts = now_ms - 1_000_000;
    for _ in 0..3 {
        ts += 1_000;
        insert_artist_listen(&db, ts, "spotify:user:a", "A", "Popular", "p1");
    }
    ts += 1_000;
    insert_artist_listen(&db, ts, "spotify:user:a", "A", "Rare", "r1");
    ts += 1_000;
    insert_artist_listen(&db, ts, "spotify:user:a", "A", "Ghost", "g1");

    // Never-fetched artists come back most-played first.
    let pending = db.pending_genre_artists(now_ms, 10).unwrap();
    let uris: Vec<&str> = pending.iter().map(|p| p.artist_uri.as_str()).collect();
    assert_eq!(uris[0], "spotify:artist:Popular");
    assert_eq!(pending[0].plays, 3);
    assert_eq!(pending.len(), 3);

    // Sample tracks are batched per pending artist for internal TRACK_DESCRIPTOR lookups.
    let with_tracks = db.pending_genre_artists_with_tracks(now_ms, 10, 4).unwrap();
    assert_eq!(with_tracks.len(), 3);
    assert_eq!(with_tracks[0].artist_uri, "spotify:artist:Popular");
    assert_eq!(
        with_tracks[0].sample_track_uris,
        vec!["spotify:track:p1".to_string()]
    );

    db.store_artist_genres(
        &[artist_genres("Popular", &["indie pop"]), artist_genres("Rare", &[])],
        &["spotify:artist:Ghost".to_string()],
        now_ms,
    )
    .unwrap();
    assert!(db.pending_genre_artists(now_ms, 10).unwrap().is_empty());

    // Missing artists retry after a week; fetched ones only after the refresh window.
    let week_later = now_ms + GENRE_MISSING_RETRY_AFTER_MS + 1;
    let retry: Vec<String> = db
        .pending_genre_artists(week_later, 10)
        .unwrap()
        .into_iter()
        .map(|p| p.artist_uri)
        .collect();
    assert_eq!(retry, vec!["spotify:artist:Ghost".to_string()]);
    let stale = db
        .pending_genre_artists(now_ms + GENRE_REFRESH_AFTER_MS + 1, 10)
        .unwrap();
    assert_eq!(stale.len(), 3);

    // A transient miss on refresh keeps previously known genres.
    db.store_artist_genres(&[], &["spotify:artist:Popular".to_string()], now_ms + 5)
        .unwrap();
    assert!(db.artist_genre_states_since(i64::MAX).unwrap().is_empty());
    let states = db.artist_genre_states_since(0).unwrap();
    assert_eq!(
        states.get("spotify:artist:Popular"),
        Some(&ArtistGenreState::Known(vec!["indie pop".to_string()]))
    );
    assert_eq!(
        states.get("spotify:artist:Rare"),
        Some(&ArtistGenreState::Known(Vec::new()))
    );
    assert_eq!(
        states.get("spotify:artist:Ghost"),
        Some(&ArtistGenreState::Missing)
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn overlap_uses_genres_to_match_friends_without_shared_artists() {
    let (dir, db_path) = temp_db_path("overlap_genres");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();
    let mut ts = now_ms - 5_000_000;
    let mut play = |user: &str, name: &str, artist: &str, track: &str, n: usize| {
        for _ in 0..n {
            ts += 1_000;
            insert_artist_listen(&db, ts, user, name, artist, track);
        }
    };

    // Alice and Bob never share an artist, but both live in shoegaze / dream pop.
    play("spotify:user:alice", "Alice", "Slowdive", "s1", 6);
    play("spotify:user:alice", "Alice", "Beach House", "bh1", 4);
    play("spotify:user:bob", "Bob", "Ride", "r1", 5);
    play("spotify:user:bob", "Bob", "Cocteau Twins", "ct1", 5);
    // Carol shares nothing with either of them, genre-wise or otherwise.
    play("spotify:user:carol", "Carol", "Metallica", "m1", 8);
    play("spotify:user:carol", "Carol", "Untagged Local Band", "u1", 2);

    let before = db.query_overlap(Some(7), &[]).unwrap();
    let ab_before = before
        .friend_pairs
        .iter()
        .find(|p| p.friend_a == "Alice" && p.friend_b == "Bob")
        .unwrap();
    assert_eq!(ab_before.compatibility_score, 0.0);
    assert!(ab_before.genre_similarity.is_none());
    assert_eq!(before.genre_map.coverage.artists_pending, 6);
    assert!(before.genre_map.friends.is_empty());

    db.store_artist_genres(
        &[
            artist_genres("Slowdive", &["shoegaze", "dream pop"]),
            artist_genres("Beach House", &["dream pop", "indie pop"]),
            artist_genres("Ride", &["shoegaze", "britpop"]),
            artist_genres("Cocteau Twins", &["dream pop", "ethereal wave"]),
            artist_genres("Metallica", &["thrash metal", "hard rock"]),
            artist_genres("Untagged Local Band", &[]),
        ],
        &[],
        now_ms,
    )
    .unwrap();

    let report = db.query_overlap(Some(7), &[]).unwrap();
    let pair = |a: &str, b: &str| {
        report
            .friend_pairs
            .iter()
            .find(|p| p.friend_a == a && p.friend_b == b)
            .unwrap()
            .clone()
    };
    let ab = pair("Alice", "Bob");
    let ac = pair("Alice", "Carol");

    assert_eq!(ab.shared_artists, 0);
    assert!(ab.genre_similarity.unwrap() > 0.4);
    assert!(ab.genre_weight > 0.0);
    assert!(ab.compatibility_score > 0.0);
    assert_eq!(ab.top_shared_genres[0], "dream pop");
    assert!(ab.top_shared_genres.contains(&"shoegaze".to_string()));
    assert!(ab.genre_overlap.iter().any(|g| g.genre == "dream pop"
        && g.share_a > 0.0
        && g.share_b > 0.0));
    assert!(ab.compatibility_score > ac.compatibility_score);
    assert_eq!(ac.genre_similarity, Some(0.0));
    assert!(ac.top_shared_genres.is_empty());

    let map = &report.genre_map;
    assert_eq!(map.coverage.artists_total, 6);
    assert_eq!(map.coverage.artists_tagged, 5);
    assert_eq!(map.coverage.artists_untagged, 1);
    assert_eq!(map.coverage.artists_pending, 0);
    assert_eq!(map.genres[0], "dream pop");
    let carol = map.friends.iter().find(|f| f.friend == "Carol").unwrap();
    assert!((carol.coverage - 0.8).abs() < 1e-9);
    assert_eq!(carol.top_genres[0].top_artists, vec!["Metallica".to_string()]);
    for profile in &map.friends {
        assert_eq!(profile.shares.len(), map.genres.len());
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn migrates_legacy_denormalized_listens_table_losslessly() {
    let (dir, db_path) = temp_db_path("legacy_denormalized_migration");
    let base_ts = Utc::now().timestamp_millis() - 1_000_000;

    {
        std::fs::create_dir_all(&dir).unwrap();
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
                item_type TEXT NOT NULL DEFAULT 'track',
                all_artists TEXT,
                duration_ms INTEGER,
                popularity INTEGER,
                explicit INTEGER,
                track_number INTEGER,
                disc_number INTEGER,
                isrc TEXT,
                album_type TEXT,
                release_date TEXT,
                album_label TEXT,
                cover_url TEXT,
                context_type TEXT,
                context_owner TEXT,
                context_is_private INTEGER NOT NULL DEFAULT 0,
                context_image_url TEXT,
                is_playing_seen INTEGER NOT NULL DEFAULT 0,
                ended_at_ms INTEGER,
                listened_ms INTEGER,
                was_skipped INTEGER,
                inferred_repeat INTEGER NOT NULL DEFAULT 0,
                UNIQUE(user_uri, track_uri, played_at_ms)
            );
            ",
        )
        .unwrap();

        conn.execute(
            "
            INSERT INTO listens (
                id, played_at_ms, logged_at_ms, user_uri, user_name,
                track_uri, track_name, artist_name, artist_uri,
                album_name, album_uri, context_name, context_uri, context_type,
                duration_ms, popularity, cover_url, is_playing_seen, ended_at_ms, listened_ms
            ) VALUES
                (10, ?1, ?1, 'spotify:user:alice', 'Alice',
                 'spotify:track:t1', 'Song One', 'Artist One', 'spotify:artist:a1',
                 'Album One', 'spotify:album:al1', 'Roadtrip', 'spotify:playlist:p1', 'playlist',
                 200000, 70, 'https://img/1', 1, ?4, 200000),
                (20, ?2, ?2, 'spotify:user:alice', 'Alice',
                 'spotify:track:t1', 'Song One', 'Artist One', 'spotify:artist:a1',
                 'Album One', 'spotify:album:al1', 'Roadtrip', 'spotify:playlist:p1', 'playlist',
                 200000, 72, 'https://img/1', 1, ?5, 200000),
                (30, ?3, ?3, 'spotify:user:bob', 'Bob',
                 'spotify:track:t1', 'Song One', 'Artist One', 'spotify:artist:a1',
                 'Album One', 'spotify:album:al1', NULL, NULL, NULL,
                 200000, 75, NULL, 1, ?6, 200000)
            ",
            params![
                base_ts,
                base_ts + 400_000,
                base_ts + 800_000,
                base_ts + 200_000,
                base_ts + 600_000,
                base_ts + 1_000_000,
            ],
        )
        .unwrap();
    }

    let db = Database::open(&db_path).unwrap();

    // `listens` is now a compatibility VIEW backed by `listen_events`.
    let listens_type: String = db
        .conn
        .query_row(
            "SELECT type FROM sqlite_master WHERE name = 'listens'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(listens_type, "view");

    let event_cnt: i64 = db
        .conn
        .query_row("SELECT COUNT(*) FROM listen_events", [], |r| r.get(0))
        .unwrap();
    let user_cnt: i64 = db
        .conn
        .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
        .unwrap();
    let track_cnt: i64 = db
        .conn
        .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
        .unwrap();
    let ctx_cnt: i64 = db
        .conn
        .query_row("SELECT COUNT(*) FROM contexts", [], |r| r.get(0))
        .unwrap();

    assert_eq!(event_cnt, 3);
    assert_eq!(user_cnt, 2);
    assert_eq!(track_cnt, 1);
    assert_eq!(ctx_cnt, 1);

    let hist = db.query_history(None, None, None).unwrap();
    assert_eq!(hist.len(), 3);
    assert_eq!(hist[0].id, 30);
    assert_eq!(hist[0].popularity, Some(75));
    assert_eq!(hist[0].context_uri, None);
    assert_eq!(hist[0].cover_url.as_deref(), Some("https://img/1"));
    assert_eq!(hist[1].id, 20);
    assert_eq!(hist[1].popularity, Some(72));
    assert_eq!(hist[2].id, 10);
    assert_eq!(hist[2].popularity, Some(70));

    let stats = db.query_stats(Some("Alice"), None).unwrap();
    assert_eq!(stats.total_plays, 2);
    assert_eq!(stats.unique_tracks, 1);

    let _ = std::fs::remove_dir_all(&dir);
}

const SELF: (&str, &str) = ("spotify:user:me", "Me");
const MAYA: (&str, &str) = ("spotify:user:maya", "Maya");
const THEO: (&str, &str) = ("spotify:user:theo", "Theo");
const KIKI: (&str, &str) = ("spotify:user:kiki", "Kiki");

/// Local wall-clock time `days_ago` days before a fixed Wednesday, clear of DST changes.
fn feed_time(days_ago: i64, hour: u32, minute: u32) -> i64 {
    let date = NaiveDate::from_ymd_opt(2026, 6, 17).unwrap() - Duration::days(days_ago);
    Local
        .from_local_datetime(&date.and_hms_opt(hour, minute, 0).unwrap())
        .unwrap()
        .timestamp_millis()
}

fn feed_now() -> i64 {
    feed_time(0, 12, 0)
}

fn feed_play(db: &Database, user: (&str, &str), artist: &str, track: &str, ts: i64) {
    insert_artist_listen(db, ts, user.0, user.1, artist, track);
}

fn feed_skip(db: &Database, user: (&str, &str), artist: &str, track: &str, ts: i64) {
    feed_play(db, user, artist, track, ts);
    mark_play(db, user, ts, "was_skipped = 1");
}

fn mark_play(db: &Database, user: (&str, &str), ts: i64, set: &str) {
    let changed = db
        .conn
        .execute(
            &format!(
                "UPDATE listen_events SET {set} WHERE played_at_ms = ?1
                 AND user_id = (SELECT id FROM users WHERE user_uri = ?2)"
            ),
            params![ts, user.0],
        )
        .unwrap();
    assert_eq!(changed, 1);
}

fn mark_as_episode(db: &Database, track: &str) {
    db.conn
        .execute(
            "UPDATE tracks SET item_type = 'episode' WHERE track_uri = ?1",
            params![format!("spotify:track:{track}")],
        )
        .unwrap();
}

fn feed_of_kind(items: &[FeedItem], kind: FeedKind) -> Vec<&FeedItem> {
    items.iter().filter(|item| item.kind == kind).collect()
}

#[test]
fn feed_artist_streak_needs_three_consecutive_days_up_to_yesterday() {
    let (dir, db_path) = temp_db_path("feed_streak");
    let db = Database::open(&db_path).unwrap();

    // Maya: Mitski for three days ending yesterday, Big Thief for four days ending today.
    for day in 1..=3 {
        feed_play(&db, MAYA, "Mitski", "m1", feed_time(day, 9, 0));
    }
    for day in 0..=3 {
        feed_play(&db, MAYA, "Big Thief", "b1", feed_time(day, 8, 0));
        feed_play(&db, MAYA, "Big Thief", "b2", feed_time(day, 10, 0));
    }
    // Theo: two days, a gap, then more days; and a streak that ended the day before yesterday.
    for day in [0, 1, 3, 4, 5] {
        feed_play(&db, THEO, "Gap", "g1", feed_time(day, 9, 0));
    }
    for day in 2..=6 {
        feed_play(&db, THEO, "Over", "o1", feed_time(day, 9, 0));
    }
    // Kiki: the middle day was only a skip, and a daily podcast is not music.
    feed_play(&db, KIKI, "Skippy", "s1", feed_time(0, 9, 0));
    feed_skip(&db, KIKI, "Skippy", "s1", feed_time(1, 9, 0));
    feed_play(&db, KIKI, "Skippy", "s1", feed_time(2, 9, 0));
    for day in 0..=4 {
        feed_play(&db, KIKI, "Daily News", "ep", feed_time(day, 7, 0));
    }
    mark_as_episode(&db, "ep");

    let items = db.query_feed(feed_now(), None, 50).unwrap();
    let streaks = feed_of_kind(&items, FeedKind::ArtistStreak);
    assert_eq!(streaks.len(), 1, "{streaks:#?}");
    assert_eq!(streaks[0].user_uri, MAYA.0);
    assert_eq!(streaks[0].user_name, "Maya");
    assert_eq!(streaks[0].artist_name.as_deref(), Some("Big Thief"));
    assert_eq!(streaks[0].count, 4);
    assert_eq!(streaks[0].at_ms, feed_time(0, 10, 0));
    // The latest play lends the fact its cover and something to press play on.
    assert_eq!(streaks[0].track_uri.as_deref(), Some("spotify:track:b2"));
    assert_eq!(
        streaks[0].cover_url.as_deref(),
        Some("https://i.scdn.co/image/abc123")
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_artist_streak_ending_yesterday_counts_local_days_and_caps_at_thirty() {
    let (dir, db_path) = temp_db_path("feed_streak_days");
    let db = Database::open(&db_path).unwrap();

    // Late and early plays on neighbouring local dates are separate days.
    feed_play(&db, MAYA, "Mitski", "m1", feed_time(3, 23, 50));
    feed_play(&db, MAYA, "Mitski", "m1", feed_time(2, 0, 10));
    feed_play(&db, MAYA, "Mitski", "m1", feed_time(1, 23, 59));
    for day in 0..45 {
        feed_play(&db, THEO, "Always", "a1", feed_time(day, 9, 0));
    }

    let items = db.query_feed(feed_now(), None, 50).unwrap();
    let streaks = feed_of_kind(&items, FeedKind::ArtistStreak);
    assert_eq!(streaks.len(), 2);
    assert_eq!(
        (streaks[0].user_name.as_str(), streaks[0].count),
        ("Theo", 30)
    );
    assert_eq!(
        (streaks[1].user_name.as_str(), streaks[1].count),
        ("Maya", 3)
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_on_repeat_needs_four_real_plays_in_two_days() {
    let (dir, db_path) = temp_db_path("feed_repeat");
    let db = Database::open(&db_path).unwrap();

    // Maya: five plays of one track beat four of another.
    for minute in 0..5 {
        feed_play(&db, MAYA, "Mitski", "m1", feed_time(1, 20, minute));
    }
    for minute in 0..4 {
        feed_play(&db, MAYA, "Big Thief", "b1", feed_time(0, 8, minute));
    }
    // Theo: three in the window plus one just before it.
    feed_play(&db, THEO, "Slowdive", "s1", feed_time(2, 11, 59));
    for minute in 0..3 {
        feed_play(&db, THEO, "Slowdive", "s1", feed_time(0, 9, minute));
    }
    // Kiki: four plays, one of them skipped, and a podcast episode restarted a lot.
    feed_skip(&db, KIKI, "Ride", "r1", feed_time(0, 9, 0));
    for minute in 1..4 {
        feed_play(&db, KIKI, "Ride", "r1", feed_time(0, 9, minute));
    }
    for minute in 0..6 {
        feed_play(&db, KIKI, "Daily News", "ep", feed_time(0, 7, minute));
    }
    mark_as_episode(&db, "ep");

    let items = db.query_feed(feed_now(), None, 50).unwrap();
    let repeats = feed_of_kind(&items, FeedKind::OnRepeat);
    assert_eq!(repeats.len(), 1, "{repeats:#?}");
    assert_eq!(repeats[0].user_name, "Maya");
    assert_eq!(repeats[0].track_uri.as_deref(), Some("spotify:track:m1"));
    assert_eq!(repeats[0].track_name.as_deref(), Some("m1"));
    assert_eq!(repeats[0].count, 5);
    assert_eq!(repeats[0].at_ms, feed_time(1, 20, 4));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_new_artist_needs_a_recent_first_play_and_enough_history() {
    let (dir, db_path) = temp_db_path("feed_new_artist");
    let db = Database::open(&db_path).unwrap();

    // Maya: 14 days of history before the first Mitski play, which then stuck.
    feed_play(&db, MAYA, "Old", "old1", feed_time(16, 9, 0));
    feed_play(&db, MAYA, "Mitski", "m1", feed_time(2, 9, 0));
    feed_play(&db, MAYA, "Mitski", "m2", feed_time(2, 9, 5));
    feed_skip(&db, MAYA, "Mitski", "m3", feed_time(2, 9, 8));
    feed_play(&db, MAYA, "Mitski", "m3", feed_time(0, 9, 0));
    // Also new to Maya, but only two plays that count.
    feed_play(&db, MAYA, "Barely", "x1", feed_time(1, 9, 0));
    feed_play(&db, MAYA, "Barely", "x2", feed_time(1, 9, 5));
    feed_skip(&db, MAYA, "Barely", "x3", feed_time(1, 9, 9));
    // Theo: heard (and skipped) another track by the artist a month ago.
    feed_skip(&db, THEO, "Mitski", "m9", feed_time(30, 9, 0));
    for minute in 0..5 {
        feed_play(&db, THEO, "Mitski", "m1", feed_time(1, 9, minute));
    }
    // Kiki: logged for a day less than required before the first play.
    feed_play(&db, KIKI, "Old", "old1", feed_time(15, 9, 0));
    for minute in 0..5 {
        feed_play(&db, KIKI, "Mitski", "m1", feed_time(2, 9, minute));
    }

    let items = db.query_feed(feed_now(), None, 50).unwrap();
    let discoveries = feed_of_kind(&items, FeedKind::NewArtist);
    assert_eq!(discoveries.len(), 1, "{discoveries:#?}");
    assert_eq!(discoveries[0].user_name, "Maya");
    assert_eq!(discoveries[0].artist_name.as_deref(), Some("Mitski"));
    assert_eq!(discoveries[0].count, 3);
    assert_eq!(discoveries[0].at_ms, feed_time(0, 9, 0));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_new_artist_ignores_artists_first_played_over_a_week_ago() {
    let (dir, db_path) = temp_db_path("feed_new_artist_week");
    let db = Database::open(&db_path).unwrap();

    feed_play(&db, MAYA, "Old", "old1", feed_time(40, 9, 0));
    feed_play(&db, MAYA, "Mitski", "m1", feed_time(8, 9, 0));
    for minute in 0..3 {
        feed_play(&db, MAYA, "Mitski", "m1", feed_time(1, 9, minute));
    }

    let items = db.query_feed(feed_now(), None, 50).unwrap();
    assert!(feed_of_kind(&items, FeedKind::NewArtist).is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_shared_track_needs_both_sides_within_a_week() {
    let (dir, db_path) = temp_db_path("feed_shared");
    let db = Database::open(&db_path).unwrap();

    feed_play(&db, SELF, "Mitski", "m1", feed_time(3, 9, 0));
    feed_play(&db, SELF, "Mitski", "m1", feed_time(0, 9, 0));
    feed_play(&db, SELF, "Big Thief", "b1", feed_time(3, 10, 0));
    feed_play(&db, SELF, "Slowdive", "s1", feed_time(3, 11, 0));
    feed_play(&db, SELF, "Ride", "r1", feed_time(9, 9, 0));
    feed_skip(&db, SELF, "Skippy", "k1", feed_time(3, 12, 0));
    // Maya shares two tracks; the one with more combined plays wins.
    feed_play(&db, MAYA, "Mitski", "m1", feed_time(2, 9, 0));
    feed_play(&db, MAYA, "Big Thief", "b1", feed_time(1, 9, 0));
    // Theo's plays only line up with old or skipped ones.
    feed_play(&db, THEO, "Slowdive", "s1", feed_time(8, 9, 0));
    feed_play(&db, THEO, "Ride", "r1", feed_time(2, 9, 0));
    feed_play(&db, THEO, "Skippy", "k1", feed_time(2, 10, 0));
    // Kiki shares nothing with me, only with Maya.
    feed_play(&db, KIKI, "Other", "o1", feed_time(2, 9, 0));
    feed_play(&db, MAYA, "Other", "o1", feed_time(2, 9, 30));

    let items = db.query_feed(feed_now(), Some(SELF.0), 50).unwrap();
    let shared = feed_of_kind(&items, FeedKind::SharedTrack);
    assert_eq!(shared.len(), 1, "{shared:#?}");
    assert_eq!(shared[0].user_name, "Maya");
    assert_eq!(shared[0].track_uri.as_deref(), Some("spotify:track:m1"));
    assert_eq!(shared[0].count, 3);
    assert_eq!(shared[0].at_ms, feed_time(0, 9, 0));

    // Without a known account there is no "both of you".
    let anonymous = db.query_feed(feed_now(), None, 50).unwrap();
    assert!(feed_of_kind(&anonymous, FeedKind::SharedTrack).is_empty());
    assert!(feed_of_kind(&anonymous, FeedKind::TasteMatch).is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_playlist_added_resolves_recent_playlists() {
    let (dir, db_path) = temp_db_path("feed_playlist");
    let db = Database::open(&db_path).unwrap();

    let playlist = |id: &str, name: &str| PublicPlaylist {
        uri: format!("spotify:playlist:{id}"),
        name: name.to_string(),
        owner_name: None,
        owner_uri: None,
        followers_count: None,
        image_url: Some(format!("https://example.com/{id}.jpg")),
    };
    let mut snapshot = UserProfileSnapshot {
        user_uri: MAYA.0.to_string(),
        user_name: MAYA.1.to_string(),
        image_url: Some("https://example.com/maya.jpg".to_string()),
        public_playlists: vec![playlist("p1", "Always There")],
        public_playlists_present: true,
        ..Default::default()
    };
    db.upsert_profile(&snapshot).unwrap();
    snapshot
        .public_playlists
        .push(playlist("p2", "don't cry 'til dawn"));
    db.upsert_profile(&snapshot).unwrap();

    let now_ms = Utc::now().timestamp_millis();
    let day = 24 * 60 * 60 * 1000;
    let event = |user: (&str, &str), at_ms: i64, kind: &str, summary: &str| {
        db.insert_profile_event(at_ms, user.0, user.1, kind, summary)
            .unwrap();
    };
    event(
        SELF,
        now_ms - day,
        "playlist_added",
        "Added public playlist 'Mine'",
    );
    event(
        THEO,
        now_ms - 8 * day,
        "playlist_added",
        "Added public playlist 'Too Old'",
    );
    event(
        THEO,
        now_ms - 3 * day,
        "playlist_added",
        "Added public playlist 'Deleted'",
    );
    event(
        THEO,
        now_ms - 2 * day,
        "playlist_removed",
        "Removed public playlist 'Deleted'",
    );
    event(THEO, now_ms - day, "playlist_added", "Added a playlist");
    event(THEO, now_ms - day, "rename", "Renamed from 'T' to 'Theo'");
    event(
        KIKI,
        now_ms - 2 * day,
        "playlist_added",
        "Added public playlist 'Only A Name'",
    );

    let items = db.query_feed(now_ms, Some(SELF.0), 50).unwrap();
    assert!(items.iter().all(|i| i.kind == FeedKind::PlaylistAdded));
    assert_eq!(items.len(), 2, "{items:#?}");
    assert_eq!(items[0].user_name, "Maya");
    assert_eq!(
        items[0].context_name.as_deref(),
        Some("don't cry 'til dawn")
    );
    assert_eq!(items[0].context_uri.as_deref(), Some("spotify:playlist:p2"));
    assert_eq!(
        items[0].cover_url.as_deref(),
        Some("https://example.com/p2.jpg")
    );
    assert_eq!(
        items[0].user_image_url.as_deref(),
        Some("https://example.com/maya.jpg")
    );
    assert_eq!(items[0].count, 1);
    assert_eq!(items[1].user_name, "Kiki");
    assert_eq!(items[1].context_name.as_deref(), Some("Only A Name"));
    assert_eq!(items[1].context_uri, None);
    assert_eq!(items[1].at_ms, now_ms - 2 * day);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_taste_match_agrees_with_the_overlap_report() {
    let (dir, db_path) = temp_db_path("feed_taste");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();
    let mut ts = now_ms - 10 * 24 * 60 * 60 * 1000;
    let mut play = |user: (&str, &str), artist: &str, track: &str, plays: usize| {
        for _ in 0..plays {
            ts += 60_000;
            feed_play(&db, user, artist, track, ts);
        }
    };
    play(SELF, "Slowdive", "s1", 6);
    play(SELF, "Ride", "r1", 3);
    play(MAYA, "Slowdive", "s1", 4);
    play(MAYA, "Beach House", "bh1", 5);
    play(THEO, "Ride", "r2", 1);
    play(THEO, "Metallica", "mt1", 8);
    // The closest pair overall does not involve me.
    play(KIKI, "Metallica", "mt1", 8);
    play(KIKI, "Ride", "r2", 1);
    db.store_artist_genres(
        &[
            artist_genres("Slowdive", &["shoegaze", "dream pop"]),
            artist_genres("Ride", &["shoegaze", "britpop"]),
            artist_genres("Beach House", &["dream pop"]),
            artist_genres("Metallica", &["thrash metal"]),
        ],
        &[],
        now_ms,
    )
    .unwrap();

    let items = db.query_feed(now_ms, Some(SELF.0), 50).unwrap();
    let matches = feed_of_kind(&items, FeedKind::TasteMatch);
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0].user_name, "Maya");
    assert_eq!(matches[0].at_ms, 0);
    assert_eq!(items.last().unwrap().kind, FeedKind::TasteMatch);

    let report = db.query_overlap(Some(30), &[]).unwrap();
    let pair = report
        .friend_pairs
        .iter()
        .find(|p| p.friend_a == "Maya" && p.friend_b == "Me")
        .unwrap();
    assert!(pair.genre_weight > 0.0);
    assert_eq!(
        matches[0].count,
        (pair.compatibility_score * 100.0).round() as i64
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_taste_match_is_left_out_when_nobody_overlaps() {
    let (dir, db_path) = temp_db_path("feed_no_taste");
    let db = Database::open(&db_path).unwrap();
    feed_play(&db, SELF, "Slowdive", "s1", feed_time(1, 9, 0));
    feed_play(&db, MAYA, "Metallica", "mt1", feed_time(1, 9, 0));

    assert!(
        db.query_feed(feed_now(), Some(SELF.0), 50)
            .unwrap()
            .is_empty()
    );
    // A known account that never logged a play has nothing to compare either.
    let unlogged = Some("spotify:user:nobody");
    assert!(db.query_feed(feed_now(), unlogged, 50).unwrap().is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_never_features_the_account_owner() {
    let (dir, db_path) = temp_db_path("feed_self");
    let db = Database::open(&db_path).unwrap();

    // Every play-based fact holds for me and for Maya alike.
    for user in [SELF, MAYA] {
        feed_play(&db, user, "Old", "old1", feed_time(40, 9, 0));
        for day in 0..4 {
            feed_play(&db, user, "Mitski", "m1", feed_time(day, 9, 0));
        }
        for minute in 0..6 {
            feed_play(&db, user, "Ride", "r1", feed_time(1, 20, minute));
        }
    }
    db.insert_profile_event(
        feed_time(1, 9, 0),
        SELF.0,
        SELF.1,
        "playlist_added",
        "Added public playlist 'Mine'",
    )
    .unwrap();

    for self_uri in [SELF.0, "spotify:user:ME"] {
        let items = db.query_feed(feed_now(), Some(self_uri), 50).unwrap();
        assert!(!items.is_empty());
        assert!(items.iter().all(|i| i.user_uri == MAYA.0), "{items:#?}");
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_keeps_one_fact_per_friend_and_artist() {
    let (dir, db_path) = temp_db_path("feed_dedupe");
    let db = Database::open(&db_path).unwrap();

    // Mitski is a three-day streak, on repeat and shared with me; repeat is the strongest.
    feed_play(&db, SELF, "Mitski", "m1", feed_time(1, 7, 0));
    feed_play(&db, MAYA, "Mitski", "m1", feed_time(2, 9, 0));
    feed_play(&db, MAYA, "Mitski", "m1", feed_time(1, 9, 0));
    for minute in 0..11 {
        feed_play(&db, MAYA, "Mitski", "m2", feed_time(0, 9, minute));
    }

    let items = db.query_feed(feed_now(), Some(SELF.0), 50).unwrap();
    let mitski: Vec<FeedKind> = items
        .iter()
        .filter(|i| i.artist_name.as_deref() == Some("Mitski"))
        .map(|i| i.kind)
        .collect();
    assert_eq!(mitski, vec![FeedKind::OnRepeat], "{items:#?}");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn feed_caps_facts_per_friend_and_mixes_kinds() {
    let (dir, db_path) = temp_db_path("feed_mix");
    let db = Database::open(&db_path).unwrap();

    // Maya alone qualifies for every kind, with a different artist each time.
    feed_play(&db, MAYA, "Old", "old1", feed_time(40, 9, 0));
    feed_play(&db, MAYA, "Streaky", "st1", feed_time(40, 10, 0));
    for day in 0..5 {
        feed_play(&db, MAYA, "Streaky", "st1", feed_time(day, 6, 0));
    }
    for minute in 0..8 {
        feed_play(&db, MAYA, "Old", "old1", feed_time(0, 7, minute));
    }
    for minute in 0..4 {
        feed_play(&db, MAYA, "Fresh", "f1", feed_time(3, 7, minute));
    }
    feed_play(&db, MAYA, "Common", "c1", feed_time(1, 5, 0));
    feed_play(&db, SELF, "Common", "c1", feed_time(1, 4, 0));
    for (minute, name) in ["One", "Two", "Three"].into_iter().enumerate() {
        db.insert_profile_event(
            feed_time(1, 3, minute as u32),
            MAYA.0,
            MAYA.1,
            "playlist_added",
            &format!("Added public playlist '{name}'"),
        )
        .unwrap();
    }

    let items = db.query_feed(feed_now(), Some(SELF.0), 50).unwrap();
    assert_eq!(items.len(), 3, "{items:#?}");
    assert!(items.iter().all(|i| i.user_uri == MAYA.0));
    let kinds: HashSet<&str> = items
        .iter()
        .map(|i| match i.kind {
            FeedKind::ArtistStreak => "streak",
            FeedKind::OnRepeat => "repeat",
            FeedKind::NewArtist => "new",
            FeedKind::SharedTrack => "shared",
            FeedKind::PlaylistAdded => "playlist",
            FeedKind::TasteMatch => "taste",
        })
        .collect();
    assert_eq!(kinds.len(), 3, "one fact per kind before any repeats");
    // The single taste match survives the cap and closes the list.
    assert_eq!(items.last().unwrap().kind, FeedKind::TasteMatch);
    assert!(items.windows(2).all(|w| w[0].at_ms >= w[1].at_ms));

    // Eight more friends on a streak do not push out the rest of the kinds.
    for n in 0..8 {
        let (uri, name) = (format!("spotify:user:f{n}"), format!("Friend {n}"));
        for day in 0..20 {
            feed_play(
                &db,
                (&uri, &name),
                "Everywhere",
                "e1",
                feed_time(day, 11, n),
            );
        }
    }
    let items = db.query_feed(feed_now(), Some(SELF.0), 5).unwrap();
    assert_eq!(items.len(), 5);
    assert_eq!(
        feed_of_kind(&items, FeedKind::ArtistStreak).len(),
        2,
        "{items:#?}"
    );
    assert_eq!(feed_of_kind(&items, FeedKind::TasteMatch).len(), 1);

    // With room for a single fact, prefer something that just happened.
    let single = db.query_feed(feed_now(), Some(SELF.0), 1).unwrap();
    assert_eq!(single.len(), 1);
    assert_ne!(single[0].kind, FeedKind::TasteMatch);

    let _ = std::fs::remove_dir_all(&dir);
}

/// Logs a play by `user` that ended after `listened_ms` because the next track came on.
fn finished_play(
    db: &Database,
    user: &str,
    artist: &str,
    track: &str,
    ts: i64,
    listened_ms: i64,
) {
    let track_uri = format!("spotify:track:{track}");
    let mut play = sample_activity(ts, &track_uri, track);
    play.user.uri = format!("spotify:user:{user}");
    play.user.name = user.to_string();
    let artist = NamedUri {
        uri: format!("spotify:artist:{artist}"),
        name: artist.to_string(),
    };
    play.track.artist = Some(artist.clone());
    play.track.artists = vec![artist];
    db.insert_listen(&play).unwrap();
    db.finalize_play_with_listened(
        &play.user.uri,
        &track_uri,
        ts,
        ts + listened_ms,
        listened_ms,
        Some(200_000),
        true,
    )
    .unwrap();
}

#[test]
fn skips_stay_in_history_and_rebuilds_but_out_of_the_stats() {
    let (dir, db_path) = temp_db_path("skips_out_of_stats");
    let db = Database::open(&db_path).unwrap();

    finished_play(&db, "alice", "Loved", "heard", local_noon(1), 200_000);
    for minute in 0..3 {
        let ts = local_noon(2) + minute * 60_000;
        finished_play(&db, "alice", "Disliked", "skipped", ts, 3_000);
    }

    let stats = db.query_stats(Some("alice"), Some(30)).unwrap();
    assert_eq!(stats.total_plays, 1);
    assert_eq!(stats.unique_tracks, 1);
    assert_eq!(stats.unique_artists, 1);
    assert_eq!(stats.total_listened_ms, 200_000);
    assert_eq!(stats.known_duration_plays, 1);
    assert_eq!(stats.explicit_plays, 1);
    assert_eq!(stats.first_played_ms, Some(local_noon(1)));
    assert_eq!(stats.top_tracks.len(), 1);
    assert_eq!(stats.top_artists, vec![("Loved".to_string(), 1)]);
    assert_eq!(stats.context_breakdown, vec![("playlist".to_string(), 1)]);
    assert_eq!(stats.release_decades, vec![("2020s".to_string(), 1)]);
    assert_eq!(stats.hourly.iter().sum::<i64>(), 1);
    assert_eq!(stats.active_days, 1);
    assert_eq!(stats.daily_plays.len(), 1);
    // Skips are still reported as skips.
    assert_eq!((stats.skipped_plays, stats.completed_plays), (3, 1));
    assert_eq!(stats.most_skipped_tracks[0].2, 3);

    assert_eq!(db.query_friends_summary().unwrap()[0].total_plays, 1);
    let activity = db.query_listen_activity(Some("alice"), 7, 1).unwrap();
    assert_eq!(activity.artists.len(), 1);

    assert_eq!(db.query_history(Some("alice"), None, None).unwrap().len(), 4);
    let contexts = db.query_contexts(Some("alice"), false).unwrap();
    assert_eq!((contexts[0].unique_tracks, contexts[0].total_plays), (2, 1));
    let rebuilt = db.rebuild_playlist(Some("alice"), "Chill Mix").unwrap();
    let tracks: Vec<_> = rebuilt
        .iter()
        .map(|t| (t.track_name.as_str(), t.play_count))
        .collect();
    assert_eq!(tracks, vec![("heard", 1), ("skipped", 0)]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn overlap_ignores_skips_and_never_suggests_a_skipped_track() {
    let (dir, db_path) = temp_db_path("overlap_skips");
    let db = Database::open(&db_path).unwrap();
    let t0 = Utc::now().timestamp_millis() - 3_600_000;

    finished_play(&db, "alice", "Shared", "common", t0, 200_000);
    finished_play(&db, "bob", "Shared", "common", t0 + 1_000, 200_000);
    // Alice skips these before Bob gets to know them.
    finished_play(&db, "alice", "Shared", "rejected", t0 + 300_000, 2_000);
    finished_play(&db, "alice", "BobOnly", "bob_song", t0 + 310_000, 2_000);
    finished_play(&db, "bob", "Shared", "rejected", t0 + 600_000, 200_000);
    finished_play(&db, "bob", "BobOnly", "bob_song", t0 + 900_000, 200_000);

    let report = db.query_overlap(Some(1), &[]).unwrap();
    let pair = &report.friend_pairs[0];
    assert_eq!((pair.shared_artists, pair.total_union_artists), (1, 2));
    assert_eq!((pair.shared_tracks, pair.total_union_tracks), (1, 3));
    assert_eq!(report.shared_tracks.len(), 1);
    assert_eq!(report.trendsetter_leaderboard, vec![("alice".to_string(), 1)]);
    assert_eq!(pair.friend_a, "alice");
    assert!(
        pair.bridge_for_a
            .as_ref()
            .unwrap()
            .shared_artist_tracks
            .is_empty()
    );
    assert!(pair.bridge_for_a.as_ref().unwrap().core_artists.is_empty());

    assert_same_score_for_the_feed(&db, pair);

    let _ = std::fs::remove_dir_all(&dir);
}

fn set_isrc(db: &Database, track: &str, isrc: &str) {
    let changed = db
        .conn
        .execute(
            "UPDATE tracks SET isrc = ?2 WHERE track_uri = ?1",
            params![format!("spotify:track:{track}"), isrc],
        )
        .unwrap();
    assert_eq!(changed, 1);
}

#[test]
fn versions_of_one_recording_count_as_one_track_in_the_stats() {
    let (dir, db_path) = temp_db_path("recording_stats");
    let db = Database::open(&db_path).unwrap();
    let mut ts = local_noon(1);
    let mut play = |artist: &str, track: &str, listened_ms: i64, times: usize| {
        for _ in 0..times {
            ts += 300_000;
            finished_play(&db, "alice", artist, track, ts, listened_ms);
        }
    };
    play("Band", "album cut", 200_000, 2);
    play("Band", "single", 200_000, 1);
    play("Band", "b-side", 200_000, 2);
    play("Cover Band", "mislabelled", 200_000, 1);
    play("Band", "no code", 200_000, 1);
    play("Band", "no code either", 200_000, 1);
    play("Band", "single", 3_000, 2);
    play("Band", "album cut", 3_000, 1);
    set_isrc(&db, "album cut", "USRC17607839");
    set_isrc(&db, "single", "us-rc1-76-07839");
    set_isrc(&db, "b-side", "USRC17607840");
    // Labels do reuse codes by mistake; another artist's song stays another song.
    set_isrc(&db, "mislabelled", "USRC17607839");
    set_isrc(&db, "no code", "");
    set_isrc(&db, "no code either", "");

    let stats = db.query_stats(Some("alice"), Some(30)).unwrap();
    assert_eq!((stats.total_plays, stats.unique_tracks), (8, 5));
    let top: Vec<_> = stats
        .top_tracks_detailed
        .iter()
        .map(|t| (t.track_uri.as_str(), t.track_name.as_str(), t.play_count))
        .collect();
    assert_eq!(top.len(), 5);
    assert_eq!(top[0], ("spotify:track:album cut", "album cut", 3));
    assert_eq!(top[1], ("spotify:track:b-side", "b-side", 2));
    assert_eq!(
        stats.most_skipped_tracks,
        vec![("Band".to_string(), "single".to_string(), 3)]
    );

    let activity = db.query_listen_activity(Some("alice"), 7, 7).unwrap();
    let band = &activity.artists[0];
    assert_eq!((band.name.as_str(), band.totals.plays), ("Band", 7));
    assert_eq!(band.totals.tracks, 4);
    assert_eq!(band.buckets[0].1.tracks, 4);

    // The log itself keeps every version, and so does a rebuilt playlist.
    assert_eq!(db.query_history(Some("alice"), None, None).unwrap().len(), 11);
    let rebuilt = db.rebuild_playlist(Some("alice"), "Chill Mix").unwrap();
    assert_eq!(rebuilt.len(), 6);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn overlap_withholds_first_player_when_an_import_ties_for_first() {
    let (dir, path) = temp_db_path("overlap_import_tie");
    let db = Database::open(&path).unwrap();
    let t = local_noon(1);
    finished_play(&db, "bob", "Band", "import first", t, 200_000);
    finished_play(&db, "alice", "Band", "import first", t, 200_000);
    finished_play(&db, "alice", "Band", "live first", t, 200_000);
    finished_play(&db, "bob", "Band", "live first", t, 200_000);
    finished_play(&db, "alice", "Band", "later import", t, 200_000);
    finished_play(&db, "bob", "Band", "later import", t + 1, 200_000);
    db.conn
        .execute(
            "UPDATE listen_events SET imported = 1
             WHERE user_id = (SELECT id FROM users WHERE user_uri = 'spotify:user:bob')",
            [],
        )
        .unwrap();

    let report = db.query_overlap(None, &[]).unwrap();
    assert_eq!(report.shared_tracks.len(), 3);
    for track in report.shared_tracks {
        let expected = (track.track_name == "later import").then_some("alice");
        assert_eq!(
            track.first_player_name.as_deref(),
            expected,
            "{}",
            track.track_name
        );
        assert_eq!(track.first_played_ms, t);
    }
    assert_eq!(report.trendsetter_leaderboard, vec![("alice".into(), 1)]);
    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn overlap_sees_the_same_recording_behind_different_versions() {
    let (dir, db_path) = temp_db_path("recording_overlap");
    let db = Database::open(&db_path).unwrap();
    let t0 = Utc::now().timestamp_millis() - 7_200_000;

    finished_play(&db, "alice", "Band", "single", t0, 200_000);
    finished_play(&db, "bob", "Band", "album cut", t0 + 300_000, 200_000);
    finished_play(&db, "bob", "Band", "album cut", t0 + 600_000, 200_000);
    // Alice already turned down the song Bob knows from the deluxe edition.
    finished_play(&db, "alice", "Band", "rejected", t0 + 900_000, 2_000);
    finished_play(&db, "bob", "Band", "rejected deluxe", t0 + 1_200_000, 200_000);
    finished_play(&db, "bob", "Band", "fresh", t0 + 1_500_000, 200_000);
    set_isrc(&db, "single", "USRC17607839");
    set_isrc(&db, "album cut", "usrc17607839");
    set_isrc(&db, "rejected", "USRC17607840");
    set_isrc(&db, "rejected deluxe", "USRC17607840");

    let report = db.query_overlap(Some(1), &[]).unwrap();
    let pair = &report.friend_pairs[0];
    assert_eq!((pair.shared_tracks, pair.total_union_tracks), (1, 3));
    assert!(pair.track_similarity > 0.0);

    assert_eq!(report.shared_tracks.len(), 1);
    let shared = &report.shared_tracks[0];
    assert_eq!(shared.track_uri, "spotify:track:album cut");
    assert_eq!(shared.track_name, "album cut");
    assert_eq!(shared.total_plays, 3);
    assert_eq!((shared.first_player_name.as_deref(), shared.first_played_ms), (Some("alice"), t0));

    assert_eq!(pair.friend_a, "alice");
    let suggested: Vec<_> = pair
        .bridge_for_a
        .as_ref()
        .unwrap()
        .shared_artist_tracks
        .iter()
        .map(|t| t.track_uri.as_str())
        .collect();
    assert_eq!(suggested, vec!["spotify:track:fresh"]);
    assert!(
        pair.bridge_for_b
            .as_ref()
            .unwrap()
            .shared_artist_tracks
            .is_empty()
    );

    assert_same_score_for_the_feed(&db, pair);

    let _ = std::fs::remove_dir_all(&dir);
}

/// The feed scores one listener's pairs on its own; both ways must agree.
fn assert_same_score_for_the_feed(db: &Database, pair: &FriendPairOverlap) {
    let id = |name: &str| -> i64 {
        db.conn
            .query_row("SELECT id FROM users WHERE user_name = ?1", [name], |row| row.get(0))
            .unwrap()
    };
    let scores = db.compatibility_with(id(&pair.friend_a), 0).unwrap();
    assert!((scores[&id(&pair.friend_b)] - pair.compatibility_score).abs() < 1e-9);
}

#[test]
fn dj_voice_clips_are_never_logged() {
    let (dir, db_path) = temp_db_path("dj_voice_insert");
    let db = Database::open(&db_path).unwrap();
    let clip = sample_activity(1_000, "spotify:media:6i3It0rVKEvoaTkzIxGOpg", "Up next");
    assert!(!db.insert_listen(&clip).unwrap());
    assert!(db.query_history(None, None, None).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repair_v7_drops_dj_voice_clips_and_settles_unjudged_plays() {
    let (dir, db_path) = temp_db_path("repair_v7");
    let t0 = 1_790_000_000_000i64;
    // (track, start offset, listened, verdict) as older versions left them; tracks are 200 s long.
    let rows: [(&str, i64, Option<i64>, Option<i64>); 8] = [
        ("heard", 0, Some(0), None),
        ("flicked", 200_000, Some(0), None),
        ("paused_early", 202_000, Some(10_000), None),
        ("paused_late", 300_000, Some(150_000), None),
        ("before_a_break", 500_000, Some(0), None),
        ("restored", 9_000_000, None, None),
        ("judged", 9_300_000, Some(5_000), Some(1)),
        ("latest", 9_400_000, Some(10_000), None),
    ];
    {
        let db = Database::open(&db_path).unwrap();
        for (track, offset, listened, verdict) in rows {
            let uri = format!("spotify:track:{track}");
            db.insert_listen(&sample_activity(t0 + offset, &uri, track)).unwrap();
            db.conn
                .execute(
                    "
                    UPDATE listen_events
                    SET listened_ms = ?1, ended_at_ms = played_at_ms + ?1, was_skipped = ?2
                    WHERE played_at_ms = ?3
                    ",
                    params![listened, verdict, t0 + offset],
                )
                .unwrap();
        }
        // A clip between "heard" and "flicked", stored under a track the guard lets through.
        db.insert_listen(&sample_activity(t0 + 198_000, "spotify:track:clip", "Up next"))
            .unwrap();
        db.conn
            .execute_batch(
                "
                UPDATE tracks SET track_uri = 'spotify:media:clip', artist_name = 'DJ X'
                WHERE track_uri = 'spotify:track:clip';
                DELETE FROM schema_meta WHERE key = 'repair_v7_voice_clips_and_verdicts';
                ",
            )
            .unwrap();
    }

    let snapshot = |db: &Database| -> HashMap<String, (Option<i64>, Option<bool>)> {
        db.query_history(None, None, None)
            .unwrap()
            .into_iter()
            .map(|r| (r.track_name, (r.listened_ms, r.was_skipped)))
            .collect()
    };

    let db = Database::open(&db_path).unwrap();
    let repaired = snapshot(&db);
    assert_eq!(repaired["heard"], (Some(200_000), Some(false)));
    assert_eq!(repaired["flicked"], (Some(2_000), Some(true)));
    assert_eq!(repaired["paused_early"], (Some(10_000), Some(true)));
    assert_eq!(repaired["paused_late"], (Some(150_000), Some(false)));
    assert_eq!(repaired["before_a_break"], (Some(0), None), "nothing to infer it from");
    assert_eq!(repaired["restored"], (None, None));
    assert_eq!(repaired["judged"], (Some(5_000), Some(true)));
    assert_eq!(repaired["latest"], (Some(10_000), None), "may still be resumed");
    assert!(!repaired.contains_key("Up next"));
    let clips: i64 = db
        .conn
        .query_row("SELECT COUNT(*) FROM tracks WHERE artist_name = 'DJ X'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(clips, 0);

    super::listens::repair_voice_clips_and_verdicts_conn(&db.conn).unwrap();
    assert_eq!(snapshot(&db), repaired, "repairing again changes nothing");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn dj_and_liked_songs_never_borrow_a_track_cover() {
    let (dir, db_path) = temp_db_path("personal_context_covers");
    let db = Database::open(&db_path).unwrap();
    let now_ms = Utc::now().timestamp_millis();
    for (i, context_type) in ["dj", "liked_songs", "playlist"].into_iter().enumerate() {
        let track_uri = format!("spotify:track:{context_type}");
        let mut play = sample_activity(now_ms - i as i64 * 1_000, &track_uri, context_type);
        play.track.context.as_mut().unwrap().context_type = context_type.to_string();
        db.insert_listen(&play).unwrap();
    }

    let covers: HashMap<String, Option<String>> = db
        .query_contexts(None, false)
        .unwrap()
        .into_iter()
        .map(|c| (c.context_type, c.image_url))
        .collect();
    assert_eq!(covers["dj"], None);
    assert_eq!(covers["liked_songs"], None);
    assert!(covers["playlist"].is_some(), "other playlists still fall back to a track");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn existing_database_rebuild_uses_context_and_time_indexes() {
    let (dir, path) = temp_db_path("rebuild_plan");
    let db = Database::open(&path).unwrap();
    db.insert_listen(&sample_activity(local_noon(1), "spotify:track:1", "Song"))
        .unwrap();
    db.conn
        .execute_batch(
            "DROP INDEX idx_listen_events_context_time;
         DROP INDEX idx_contexts_uri_nocase;
         DELETE FROM schema_meta WHERE key = 'dashboard_read_indexes_v2';",
        )
        .unwrap();
    drop(db);
    let db = Database::open(&path).unwrap();
    let users = ["spotify:user:alice123".to_owned()];
    for context in ["SPOTIFY:PLAYLIST:1", "Chill Mix"] {
        let tracks = db
            .rebuild_playlist_for_users(&users, Some(7), context)
            .unwrap();
        assert_eq!(tracks.len(), 1);
        let (sql, params) = db.rebuild_query(&users, Some(7), context).unwrap();
        let plan = db
            .conn
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap()
            .query_map(rusqlite::params_from_iter(params), |row| {
                row.get::<_, String>(3)
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
            .join("\n");
        println!("{context}\n{plan}");
        assert!(plan.contains("SEARCH e USING INDEX idx_listen_events_context_time (context_id=? AND played_at_ms>?)"), "{plan}");
        if context.starts_with("SPOTIFY:") {
            assert!(
                plan.contains("idx_contexts_uri_nocase (context_uri=?)"),
                "{plan}"
            );
        }
    }
    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn hourly_aggregates_match_local_instants_across_clock_changes() {
    use chrono::Timelike;
    let (dir, path) = temp_db_path("hourly_localtime");
    let db = Database::open(&path).unwrap();
    let mut grid = [[0i64; 24]; 7];
    let mut daily = std::collections::BTreeMap::new();
    for (i, ts) in [
        1_711_845_000_123,
        1_711_848_600_456,
        1_729_989_000_789,
        1_729_992_600_123,
        1_730_615_400_000,
        1_730_619_000_000,
        local_noon(1) - 43_200_001,
        local_noon(1),
    ]
    .into_iter()
    .enumerate()
    {
        let dt = millis_to_local(ts).unwrap();
        grid[dt.weekday().num_days_from_monday() as usize][dt.hour() as usize] += 1;
        *daily.entry(dt.date_naive().to_string()).or_insert(0) += 1;
        db.insert_listen(&sample_activity(ts, &format!("spotify:track:{i}"), "Song"))
            .unwrap();
    }
    let stats = db.query_stats(None, None).unwrap();
    assert_eq!(stats.heatmap_grid, grid);
    assert_eq!(
        stats
            .daily_plays
            .iter()
            .map(|d| (d.date.clone(), d.plays))
            .collect::<Vec<_>>(),
        daily.into_iter().collect::<Vec<_>>()
    );
    assert_eq!(stats.release_decades, vec![("2020s".into(), 8)]);
    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn pair_bridge_uses_the_selected_circles_recording_versions() {
    let (dir, path) = temp_db_path("pair_versions");
    let db = Database::open(&path).unwrap();
    let t = local_noon(1);
    finished_play(&db, "alice", "Band", "old", t, 200_000);
    finished_play(&db, "bob", "Band", "single", t, 200_000);
    finished_play(&db, "carol", "Band", "album", t, 200_000);
    finished_play(&db, "carol", "Band", "album", t + 300_000, 200_000);
    set_isrc(&db, "single", "GB1234567890");
    set_isrc(&db, "album", "GB1234567890");
    for (users, expected) in [
        (vec![], "album"),
        (vec!["alice".to_owned(), "bob".to_owned()], "single"),
    ] {
        let report = db.query_overlap(None, &users).unwrap();
        let full = report
            .friend_pairs
            .iter()
            .find(|p| p.friend_a == "alice" && p.friend_b == "bob")
            .unwrap();
        let bridge = db.query_pair_bridge("alice", "bob", None, &users).unwrap();
        assert_eq!(
            bridge.bridge_for_a.shared_artist_tracks[0].track_name,
            expected
        );
        assert_eq!(
            serde_json::to_value(&bridge.bridge_for_a).unwrap(),
            serde_json::to_value(&full.bridge_for_a).unwrap()
        );
    }
    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn listeners_are_counted_per_person_without_skips() {
    let (dir, db_path) = temp_db_path("listeners");
    let db = Database::open(&db_path).expect("open");
    let play = |name: &str, minutes_ago: i64, track: &str, playlist: &str| {
        let at = local_noon(1) - minutes_ago * 60_000;
        let mut activity = sample_activity(at, track, &format!("Song {track}"));
        activity.user.uri = format!("spotify:user:{name}");
        activity.user.name = name.to_string();
        activity.track.context.as_mut().expect("context").uri = playlist.to_string();
        db.insert_listen(&activity).expect("insert");
        at
    };
    play("ines", 90, "spotify:track:a", "spotify:playlist:1");
    play("ines", 60, "spotify:track:b", "spotify:playlist:1");
    let last = play("ines", 30, "spotify:track:b", "spotify:playlist:2");
    play("noah", 20, "spotify:track:a", "spotify:playlist:2");
    let skipped = play("noah", 10, "spotify:track:b", "spotify:playlist:2");
    db.conn
        .execute(
            "UPDATE listen_events SET was_skipped = 1 WHERE played_at_ms = ?1",
            params![skipped],
        )
        .expect("skip");

    let artist = db
        .query_listeners(ListenedTo::Artist, "spotify:artist:1")
        .expect("artist");
    let counted: Vec<(&str, i64)> = artist
        .iter()
        .map(|listener| (listener.user_name.as_str(), listener.plays))
        .collect();
    assert_eq!(counted, [("ines", 3), ("noah", 1)]);
    assert_eq!(artist[0].last_played_ms, last);
    assert_eq!(
        artist[0].top_song.as_ref().expect("song").uri,
        "spotify:track:b"
    );
    assert_eq!(
        db.query_listeners(ListenedTo::Album, "spotify:album:1")
            .expect("album"),
        artist
    );

    let playlist = db
        .query_listeners(ListenedTo::Playlist, "spotify:playlist:1")
        .expect("playlist");
    assert_eq!((playlist.len(), playlist[0].plays), (1, 2));

    let songs = db
        .query_song_listeners(&[
            "spotify:track:a".to_string(),
            "spotify:track:b".to_string(),
            "spotify:track:nobody".to_string(),
        ])
        .expect("songs");
    assert_eq!(songs["spotify:track:a"].len(), 2);
    assert_eq!(songs["spotify:track:b"], ["spotify:user:ines"]);
    assert_eq!(songs.len(), 2);

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn songs_of_friends_put_the_shared_ones_first() {
    let (dir, db_path) = temp_db_path("friends-songs");
    let db = Database::open(&db_path).expect("open");
    let now = local_noon(1);
    let play = |name: &str, minutes_ago: i64, track: &str| {
        let uri = format!("spotify:track:{track}");
        let mut activity =
            sample_activity(now - minutes_ago * 60_000, &uri, &format!("Song {track}"));
        activity.user.uri = format!("spotify:user:{name}");
        activity.user.name = name.to_string();
        // Everything but the last two songs is by somebody else.
        if !["b", "c"].contains(&track) {
            let artist = activity.track.artist.as_mut().expect("artist");
            artist.name = format!("Artist {track}");
        }
        db.insert_listen(&activity).expect("insert");
    };
    // Ines alone has three songs on, one of them the most of all.
    for minutes_ago in [10, 20, 30, 40] {
        play("ines", minutes_ago, "a");
    }
    play("ines", 50, "b");
    play("ines", 60, "b");
    play("ines", 70, "c");
    play("noah", 80, "shared");
    play("ines", 90, "shared");
    play("ines", 100, "shared");
    // One's own songs are no news, and neither is what was on long ago.
    play("me", 110, "own");
    play("noah", 120, "own");
    play("noah", 20_000, "old");

    let songs = db
        .query_friends_songs(now - 10_000 * 60_000, Some("spotify:user:me"), 10)
        .expect("songs");
    let names: Vec<&str> = songs.iter().map(|song| song.name.as_str()).collect();
    assert_eq!(names, ["Song shared", "Song a", "Song b"]);
    assert_eq!(
        songs[0].listeners,
        ["spotify:user:ines", "spotify:user:noah"]
    );
    assert_eq!(songs[0].artist_uri.as_deref(), Some("spotify:artist:1"));
    assert_eq!(songs[2].artists, "Test Artist, Guest Artist");
    assert_eq!(songs[0].duration_ms, 200_000);

    let first = db
        .query_friends_songs(now - 10_000 * 60_000, None, 1)
        .expect("one");
    assert_eq!(first.len(), 1);

    // Three songs by one artist that both have on: two are enough.
    for track in ["x", "b", "c"] {
        let uri = format!("spotify:track:{track}");
        for (name, minutes_ago) in [("noah", 5), ("ines", 6)] {
            let mut activity = sample_activity(now - minutes_ago * 60_000, &uri, track);
            activity.user.uri = format!("spotify:user:{name}");
            activity.user.name = name.to_string();
            db.insert_listen(&activity).expect("insert");
        }
    }
    let songs = db
        .query_friends_songs(now - 10_000 * 60_000, Some("spotify:user:me"), 10)
        .expect("songs");
    let by_one = songs.iter().filter(|song| song.artist_name == "Test Artist");
    assert_eq!(by_one.count(), 2);

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn writes_that_change_nothing_leave_the_data_version_alone() {
    let (dir, path) = temp_db_path("quiet_writes");
    let db = Database::open(&path).unwrap();
    let observer = Database::open_read_only(&path).unwrap();
    let sid = db.start_session("spotify:user:a", "A", 1_000).unwrap();
    db.set_setting_json("theme", &"dark").unwrap();
    db.replace_liked_tracks(&["a".into(), "b".into()], 1).unwrap();
    let version = observer.data_version().unwrap();

    db.touch_session(sid, 30_000, false).unwrap();
    db.set_setting_json("theme", &"dark").unwrap();
    db.replace_liked_tracks(&["b".into(), "a".into()], 2).unwrap();
    assert_eq!(observer.data_version().unwrap(), version);

    let mut last = version;
    let mut moved = |what: &str| {
        let now = observer.data_version().unwrap();
        assert_ne!(now, last, "{what} was not written");
        last = now;
    };
    db.touch_session(sid, 61_000, false).unwrap();
    moved("a minute of a session");
    db.touch_session(sid, 61_500, true).unwrap();
    moved("a track of a session");
    db.set_setting_json("theme", &"light").unwrap();
    moved("a setting");
    db.replace_liked_tracks(&["a".into(), "c".into()], 3).unwrap();
    moved("another liked song");
    assert_eq!(db.get_setting_json::<String>("theme").unwrap().as_deref(), Some("light"));
    let asked = ["c", "b", "never seen"].map(String::from);
    assert_eq!(db.liked_among(&asked).unwrap(), HashSet::from(["c".to_string()]));

    drop((db, observer));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn query_profiles_batches_public_playlists_preserving_order() {
    let (dir, path) = temp_db_path("profiles_batch_playlists");
    let db = Database::open(&path).unwrap();

    // Empty database returns empty list without error.
    assert!(db.query_profiles_for_users(&[]).unwrap().is_empty());

    let p_alice = UserProfileSnapshot {
        user_uri: "spotify:user:alice".to_string(),
        user_name: "Alice".to_string(),
        public_playlists: vec![
            PublicPlaylist {
                uri: "spotify:playlist:a1".to_string(),
                name: "B-Playlist".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_uri: Some("spotify:user:alice".to_string()),
                followers_count: Some(10),
                image_url: None,
            },
            PublicPlaylist {
                uri: "spotify:playlist:a2".to_string(),
                name: "A-Playlist".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_uri: Some("spotify:user:alice".to_string()),
                followers_count: Some(5),
                image_url: None,
            },
        ],
        ..Default::default()
    };
    let p_bob = UserProfileSnapshot {
        user_uri: "spotify:user:bob".to_string(),
        user_name: "Bob".to_string(),
        public_playlists: vec![PublicPlaylist {
            uri: "spotify:playlist:b1".to_string(),
            name: "Bob Mix".to_string(),
            owner_name: Some("Bob".to_string()),
            owner_uri: Some("spotify:user:bob".to_string()),
            followers_count: Some(2),
            image_url: None,
        }],
        ..Default::default()
    };
    let p_carol = UserProfileSnapshot {
        user_uri: "spotify:user:carol".to_string(),
        user_name: "Carol".to_string(),
        public_playlists: Vec::new(),
        ..Default::default()
    };

    db.upsert_profile(&p_alice).unwrap();
    db.upsert_profile(&p_bob).unwrap();
    db.upsert_profile(&p_carol).unwrap();
    // Bump a1's last_seen_ms so ordering by (last_seen_ms DESC, name ASC) puts a1 before a2.
    db.conn
        .execute(
            "UPDATE friend_public_playlists SET last_seen_ms = last_seen_ms + 10000 WHERE playlist_uri = 'spotify:playlist:a1'",
            [],
        )
        .unwrap();

    let profiles = db.query_profiles_for_users(&[]).unwrap();
    assert_eq!(profiles.len(), 3);
    assert_eq!(profiles[0].user_name, "Alice");
    assert_eq!(
        profiles[0]
            .public_playlists
            .iter()
            .map(|p| p.uri.as_str())
            .collect::<Vec<_>>(),
        vec!["spotify:playlist:a1", "spotify:playlist:a2"]
    );
    assert_eq!(profiles[1].user_name, "Bob");
    assert_eq!(profiles[1].public_playlists.len(), 1);
    assert_eq!(profiles[1].public_playlists[0].uri, "spotify:playlist:b1");
    assert_eq!(profiles[2].user_name, "Carol");
    assert!(profiles[2].public_playlists.is_empty());

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn feed_new_artists_batched_sql_preserves_semantics_and_tie_breaking() {
    let (dir, path) = temp_db_path("feed_new_artists_batched");
    let db = Database::open(&path).unwrap();
    let now = 1_700_000_000_000i64;
    let day = 86_400_000i64;

    let make_play = |user: &str, name: &str, track: &str, artist_uri: &str, artist_name: &str, ts: i64| {
        FriendActivity {
            timestamp: ts,
            playing: true,
            user: FriendUser {
                uri: user.to_string(),
                name: name.to_string(),
                image_url: None,
            },
            track: FriendTrack {
                uri: track.to_string(),
                name: format!("Track {track}"),
                artist: Some(NamedUri {
                    uri: artist_uri.to_string(),
                    name: artist_name.to_string(),
                }),
                artists: vec![NamedUri {
                    uri: artist_uri.to_string(),
                    name: artist_name.to_string(),
                }],
                item_type: "track".to_string(),
                ..Default::default()
            },
        }
    };

    // Alice has 20 days of history.
    db.insert_listen(&make_play(
        "spotify:user:alice",
        "Alice",
        "spotify:track:old",
        "spotify:artist:old",
        "Old Band",
        now - 20 * day,
    ))
    .unwrap();
    // Alice encountered "skipped_band" 10 days ago (even skipped -> NOT a new artist!).
    db.insert_listen(&make_play(
        "spotify:user:alice",
        "Alice",
        "spotify:track:sk0",
        "spotify:artist:skipped",
        "Skipped Band",
        now - 10 * day,
    ))
    .unwrap();
    db.conn
        .execute(
            "UPDATE listen_events SET was_skipped = 1 WHERE played_at_ms = ?1",
            [now - 10 * day],
        )
        .unwrap();
    for i in 0..5 {
        db.insert_listen(&make_play(
            "spotify:user:alice",
            "Alice",
            "spotify:track:sk1",
            "spotify:artist:skipped",
            "Skipped Band",
            now - day + i * 60_000,
        ))
        .unwrap();
    }
    // Alice discovered two brand-new artists this week with equal plays (3) and equal last_ms:
    // tie-breaker must pick artist_uri ASC ("spotify:artist:aaa" before "spotify:artist:bbb").
    for i in 0..3 {
        db.insert_listen(&make_play(
            "spotify:user:alice",
            "Alice",
            "spotify:track:bbb",
            "spotify:artist:bbb",
            "Beta",
            now - 2 * day + i * 60_000,
        ))
        .unwrap();
        db.insert_listen(&make_play(
            "spotify:user:alice",
            "Alice",
            "spotify:track:aaa",
            "spotify:artist:aaa",
            "Alpha",
            now - 2 * day + i * 60_000,
        ))
        .unwrap();
    }

    // Bob is brand-new (< 3 days of history) -> must NOT trigger NewArtist.
    for i in 0..4 {
        db.insert_listen(&make_play(
            "spotify:user:bob",
            "Bob",
            "spotify:track:bob1",
            "spotify:artist:bobnew",
            "Bob New",
            now - day + i * 60_000,
        ))
        .unwrap();
    }

    let feed = db.query_feed(now, None, 20).unwrap();
    let new_artists: Vec<_> = feed
        .iter()
        .filter(|item| item.kind == FeedKind::NewArtist)
        .collect();
    assert_eq!(new_artists.len(), 1);
    assert_eq!(new_artists[0].user_uri, "spotify:user:alice");
    assert_eq!(new_artists[0].artist_name.as_deref(), Some("Alpha"));
    assert_eq!(new_artists[0].count, 3);

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn query_history_paginated_with_known_total_handles_shrunk_rolling_window() {
    let dir = std::env::temp_dir().join(format!(
        "bside_history_known_total_test_{}_{}",
        std::process::id(),
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Database::open(&dir.join("test.db")).unwrap();

    let now = Utc::now().timestamp_millis();
    for i in 0..7 {
        let act = sample_activity(
            now - i * 60_000,
            &format!("spotify:track:t{i}"),
            &format!("Track {i}"),
        );
        db.insert_listen(&act).unwrap();
    }

    // Simulate a rolling `days` window where page 0 saw 8 rows (`known_total = Some(8)`), then 1
    // row aged out before page 1 (`offset = 5, limit = 5`) returns only 2 rows (< limit).
    // Must compute exact `total = 7` and `has_more = false` instead of reusing stale `8`.
    let last_page = db
        .query_history_paginated_with_known_total(&[], Some(7), None, ListenKind::All, 5, 5, Some(8))
        .unwrap();
    assert_eq!(last_page.items.len(), 2);
    assert_eq!(last_page.total, 7);
    assert!(!last_page.has_more);

    // If an entire page aged out (`offset = 8` empty while stale `known_total = Some(10)` > offset),
    // must fall back to COUNT(*) and return exact `total = 7, has_more = false`.
    let empty_under_cached = db
        .query_history_paginated_with_known_total(
            &[],
            Some(7),
            None,
            ListenKind::All,
            5,
            8,
            Some(10),
        )
        .unwrap();
    assert!(empty_under_cached.items.is_empty());
    assert_eq!(empty_under_cached.total, 7);
    assert!(!empty_under_cached.has_more);

    // Full page (`items.len() == limit`) with `end_offset <= cached` reuses `known_total`.
    let full_page = db
        .query_history_paginated_with_known_total(&[], Some(7), None, ListenKind::All, 5, 0, Some(7))
        .unwrap();
    assert_eq!(full_page.items.len(), 5);
    assert_eq!(full_page.total, 7);
    assert!(full_page.has_more);

    // Empty page at/past `known_total` (`offset >= cached`) reuses `known_total` with `has_more = false`.
    let past_end = db
        .query_history_paginated_with_known_total(&[], Some(7), None, ListenKind::All, 5, 7, Some(7))
        .unwrap();
    assert!(past_end.items.is_empty());
    assert_eq!(past_end.total, 7);
    assert!(!past_end.has_more);

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}
