use super::*;
use crate::spotify::PlayerTrack;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream, duplex};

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
            "type": 2, "details": "First song", "state": "Artist A, Artist B",
            "assets": {"large_image": "https://i.scdn.co/image/abc"},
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
    let task = tokio::spawn(ipc::run("123", rx, move || {
        let (client, peer) = duplex(4096);
        peers.send(peer).unwrap();
        async move { Ok(client) }
    }));
    // Discord isn't ready yet, then becomes available, quits mid-song and restarts.
    drop(incoming.recv().await.unwrap());
    for step in 0..3 {
        let mut peer = incoming.recv().await.unwrap();
        assert!(start.elapsed() >= Duration::from_secs(1));
        assert_eq!(frame(&mut peer, 0).await, json!({"v":1, "client_id":"123"}));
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
