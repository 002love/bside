use super::*;
use crate::spotify::PlayerTrack;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream, duplex};

fn activity(
    player: &PlayerSnapshot,
    jam: bool,
    along: &ListenAlongState,
    now: i64,
) -> Option<Activity> {
    super::activity(
        player,
        jam,
        along,
        now,
        Settings {
            enabled: true,
            bside_button: false,
            ..Default::default()
        },
        None,
    )
}

fn playing() -> PlayerSnapshot {
    PlayerSnapshot {
        connected: true,
        is_playing: true,
        duration_ms: 180_000,
        position_ms: 10_000,
        position_timestamp_ms: 99_000,
        track: Some(PlayerTrack {
            uri: "spotify:track:one".into(),
            name: "First song".into(),
            all_artists: "Artist A, Artist B".into(),
            cover_url: Some("https://i.scdn.co/image/abc".into()),
            ..Default::default()
        }),
        ..Default::default()
    }
}

#[test]
fn sends_only_the_song_artists_spotify_cover_and_playback_clock() {
    let mut player = playing();
    let song =
        |p: &PlayerSnapshot| activity(p, false, &ListenAlongState::default(), 100_000).unwrap();
    assert_eq!(
        json!(song(&player)),
        json!({
            "type": 2, "name": "bside", "details": "First song", "state": "Artist A, Artist B",
            "assets": {
                "large_image": "https://i.scdn.co/image/abc",
                "small_image": "icon-maskable-512",
                "small_text": "bside"
            },
            "timestamps": {"start": 89, "end": 269}
        })
    );
    let track = player.track.as_mut().unwrap();
    track.cover_url = Some("https://localhost/private".into());
    track.name = "🎧".repeat(200);
    player.duration_ms = 0;
    let payload = json!(song(&player));
    assert_eq!(payload["details"], "🎧".repeat(128));
    assert!(payload.get("assets").is_none());
    assert!(payload["timestamps"].get("end").is_none());
}

#[test]
fn play_seek_track_change_social_context_and_stop() {
    let mut player = playing();
    let mut along = ListenAlongState::default();
    let first = activity(&player, false, &along, 100_000).unwrap();
    assert!(first.same_play(&activity(&player, false, &along, 105_000).unwrap()));
    player.position_ms += 30_000;
    let seek = activity(&player, false, &along, 105_000).unwrap();
    assert!(!first.same_play(&seek));
    player.track.as_mut().unwrap().uri = "spotify:track:two".into();
    assert!(!seek.same_play(&activity(&player, false, &along, 105_000).unwrap()));
    along.active = true;
    along.status = ListenAlongStatus::Synced;
    assert_eq!(
        activity(&player, false, &along, 105_000).unwrap().state,
        "Artist A, Artist B · Listening along with a friend"
    );
    assert_eq!(
        activity(&player, true, &along, 105_000).unwrap().state,
        "Artist A, Artist B · In a Jam"
    );
    along.status = ListenAlongStatus::Diverged;
    assert_eq!(
        activity(&player, false, &along, 105_000).unwrap().state,
        first.state
    );
    assert!(activity(&player, false, &along, 300_000).is_none());
    player.is_paused = true;
    assert!(activity(&player, true, &along, 105_000).is_none());
    player.is_paused = false;
    player.is_playing = false;
    assert!(activity(&player, false, &along, 105_000).is_none());
    player.is_playing = true;
    player.connected = false;
    assert!(activity(&player, false, &along, 105_000).is_none());
}

async fn frame(peer: &mut DuplexStream, opcode: u32) -> Value {
    assert_eq!(peer.read_u32_le().await.unwrap(), opcode);
    let mut bytes = vec![0; peer.read_u32_le().await.unwrap() as usize];
    peer.read_exact(&mut bytes).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

async fn answer(peer: &mut DuplexStream, opcode: u32, body: Value) {
    let bytes = body.to_string();
    peer.write_u32_le(opcode).await.unwrap();
    peer.write_u32_le(bytes.len() as u32).await.unwrap();
    peer.write_all(bytes.as_bytes()).await.unwrap();
}

async fn command(peer: &mut DuplexStream) -> Value {
    let cmd = frame(peer, 1).await;
    assert_eq!(cmd["cmd"], "SET_ACTIVITY");
    assert_eq!(cmd["args"]["pid"], std::process::id());
    answer(peer, 1, json!({"nonce":cmd["nonce"]})).await;
    cmd["args"]["activity"].clone()
}

#[tokio::test(start_paused = true)]
async fn retries_reconnects_and_clears_on_pause_and_disable() {
    let song = activity(&playing(), false, &ListenAlongState::default(), 100_000);
    let (tx, rx) = watch::channel(song.clone());
    let (peers, mut incoming) = tokio::sync::mpsc::unbounded_channel();
    let start = tokio::time::Instant::now();
    let task = tokio::spawn(ipc::run(rx, move || {
        let (client, peer) = duplex(4096);
        peers.send(peer).unwrap();
        async move { Ok(client) }
    }));
    // Discord isn't ready yet, then becomes available, quits mid-song and restarts.
    drop(incoming.recv().await.unwrap());
    for step in 0..3 {
        let mut peer = incoming.recv().await.unwrap();
        assert!(start.elapsed() >= Duration::from_secs(1));
        assert_eq!(
            frame(&mut peer, 0).await,
            json!({"v":1, "client_id":"1587288760847175763"})
        );
        answer(&mut peer, 1, json!({"evt":"READY"})).await;
        assert_eq!(command(&mut peer).await, json!(song));
        answer(&mut peer, 3, json!({"nonce":"ping"})).await;
        assert_eq!(frame(&mut peer, 4).await, json!({"nonce":"ping"}));
        if step == 0 {
            continue;
        }
        if step == 1 {
            tx.send(None).unwrap();
            assert!(command(&mut peer).await.is_null());
            tx.send(song.clone()).unwrap();
        } else {
            drop(tx);
            assert!(command(&mut peer).await.is_null());
            break;
        }
    }
    task.await.unwrap();
}

#[test]
fn legacy_settings_keep_consent_but_cannot_override_the_shared_id() {
    for enabled in [true, false] {
        let config: Settings = serde_json::from_value(json!({
            "enabled": enabled, "application_id": "1234567890123456789"
        }))
        .unwrap();
        assert_eq!(
            config,
            Settings {
                enabled,
                spotify_button: false,
                bside_button: false,
                ..Default::default()
            }
        );
        assert!(json!(config).get("application_id").is_none());
    }
}

#[test]
fn customization_only_exposes_selected_fields_and_keeps_local_expiry() {
    let mut player = playing();
    player.track.as_mut().unwrap().uri = "spotify:track:4uLU6hMCjMI75M1A2tKUQC".into();
    let song = |config| {
        super::activity(
            &player,
            true,
            &ListenAlongState::default(),
            100_000,
            config,
            Some("12 plays today"),
        )
    };
    assert!(song(Settings::default()).is_none());
    let mut config = Settings {
        enabled: true,
        bside_button: false,
        show_cover: false,
        show_progress: false,
        show_context: false,
        ..Default::default()
    };
    let first = song(config).unwrap();
    assert_eq!(first.expires, Some(269));
    assert_eq!(
        json!(first),
        json!({
            "name":"bside", "type":2, "details":"First song", "state":"Artist A, Artist B",
            "buttons":[{"label":"Listen on Spotify","url":"https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC"}],
        })
    );
    config.bside_button = true;
    let linked = song(config).unwrap();
    assert!(!first.same_play(&linked));
    assert_eq!(linked.buttons.len(), 2);
    config.spotify_button = false;
    config.daily_stat = DailyStat::Plays;
    config.show_context = true;
    let updated = song(config).unwrap();
    assert_eq!(
        updated.state,
        "Artist A, Artist B · In a Jam · 12 plays today"
    );
    assert_eq!(updated.buttons.len(), 1);
    assert_eq!(updated.buttons[0].label, "Open bside");
    assert_eq!(
        updated.buttons[0].url,
        "https://bside.dentry.rocks/#open-bside"
    );
}

#[test]
fn daily_statistics_are_one_aggregate_without_artist_names() {
    use crate::db::{ActivityTotals, ArtistActivity, ListenActivity};
    let mut today = ListenActivity::empty(chrono::Local::now().date_naive(), 1, 1);
    assert_eq!(DailyStat::Off.label(&today), None);
    assert_eq!(DailyStat::Plays.label(&today).unwrap(), "0 plays today");
    today.artists.push(ArtistActivity {
        name: "Artist A".into(),
        cover_url: None,
        totals: ActivityTotals {
            plays: 2,
            listened_ms: 125_000,
            tracks: 1,
        },
        buckets: vec![],
    });
    assert_eq!(DailyStat::Artists.label(&today).unwrap(), "1 artist today");
    assert_eq!(DailyStat::Plays.label(&today).unwrap(), "2 plays today");
    assert_eq!(DailyStat::Minutes.label(&today).unwrap(), "2 minutes today");
}

#[test]
fn parses_remote_stream_events_for_discord_presence() {
    let mut state = RemoteState::default();
    let mut buf = Vec::new();
    let snap = serde_json::to_string(&playing()).unwrap();
    buf.extend_from_slice(
        format!(
            "event: player\ndata: {snap}\n\nevent: jam\ndata: {{\"role\":\"host\",\"sync\":\"in_sync\"}}\n\nevent: snapshot\ndata: {{\"account_profile\":{{\"user_uri\":\"spotify:user:alice\"}}}}\n\n"
        )
        .as_bytes(),
    );
    let mut applied = 0;
    while let Some(frame) = split_sse_frame(&mut buf) {
        if apply_remote_sse(&frame, &mut state) {
            applied += 1;
        }
    }
    assert_eq!(applied, 3);
    assert!(state.player.is_playing);
    assert!(state.jam);
    assert_eq!(state.owner.as_deref(), Some("spotify:user:alice"));
    assert!(apply_remote_sse(
        b"event: jam\ndata: {\"role\":\"member\",\"sync\":\"stepped_out\"}",
        &mut state
    ));
    assert!(!state.jam);
    assert!(apply_remote_sse(
        b"event: snapshot\ndata: {\"account_profile\":null}",
        &mut state
    ));
    assert!(state.owner.is_none());
}
