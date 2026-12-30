//! Local WebSocket client for Spotify Soloist (`ws://127.0.0.1:<port>`).

use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::{Message, protocol::WebSocketConfig};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use super::quality::{LogStream, StreamInfo};
use crate::spotify::RepeatMode;
use crate::spotify::player::{CONTEXT_ENHANCEMENT, WITH_PICKS};
use crate::spotify::server_clock::ServerClock;

pub type WsSocket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// Connects to Soloist's loopback WebSocket server.
pub async fn connect(port: u16) -> Result<WsSocket> {
    let config = WebSocketConfig::default()
        .max_message_size(Some(4 * 1024 * 1024))
        .max_frame_size(Some(4 * 1024 * 1024));
    let (socket, _) = tokio_tungstenite::connect_async_with_config(
        format!("ws://127.0.0.1:{port}"),
        Some(config),
        false,
    )
    .await?;
    Ok(socket)
}

pub async fn send_command(socket: &mut WsSocket, mut body: Value) -> Result<()> {
    body["type"] = json!("command");
    socket.send(Message::Text(body.to_string().into())).await?;
    Ok(())
}

pub async fn send_reconnecting(socket: &mut WsSocket, port: u16, body: Value) -> Result<bool> {
    if send_command(socket, body.clone()).await.is_ok() {
        return Ok(false);
    }
    *socket = tokio::time::timeout(Duration::from_secs(5), connect(port))
        .await
        .context("Soloist local WebSocket did not reconnect in time")??;
    send_command(socket, body).await?;
    Ok(true)
}

/// Use the local socket only. The OS may have suspended us before the first
/// pause got through, so repeat it at wake even if we last saw a paused song.
pub(super) async fn pause_for_sleep(socket: &mut WsSocket, port: u16, active: bool) -> Result<bool> {
    let mut reconnected = false;
    if active {
        reconnected = send_reconnecting(socket, port, json!({"command": "pause"})).await?;
    }
    reconnected |= send_reconnecting(socket, port, json!({"command": "get_state"})).await?;
    Ok(reconnected)
}

/// Tells Spotify that nothing plays here any more, before Soloist ends.
pub async fn let_go(socket: &mut WsSocket) -> Result<()> {
    send_command(socket, json!({"command": "deactivate"})).await?;
    loop {
        let ev = receive(socket).await?;
        let is_answer = ev["type"] == "command_result" && ev["command"] == "deactivate";
        if is_answer || ev["type"] == "error" || ev["is_active"] == false {
            return Ok(());
        }
    }
}

/// Soloist got a command, but did not say what came of it. Sending it once more could skip two
/// songs.
#[derive(Debug)]
pub struct NoAnswer;

impl std::fmt::Display for NoAnswer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Soloist did not answer in time")
    }
}

impl std::error::Error for NoAnswer {}

/// Receives the next JSON text frame. Non-JSON text frames are ignored instead
/// of tearing down the connection. Cancellation-safe when used inside `tokio::select!`.
pub async fn receive(socket: &mut WsSocket) -> Result<Value> {
    loop {
        match socket.next().await.context("Soloist disconnected")?? {
            Message::Text(text) => {
                if let Ok(val) = serde_json::from_str::<Value>(&text) {
                    return Ok(val);
                }
            }
            Message::Close(_) => bail!("Soloist closed WebSocket connection"),
            Message::Ping(_) => socket.flush().await?,
            _ => {}
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SoloistPlaybackSnapshot {
    pub logged_in: bool,
    pub is_active: bool,
    pub status: String,
    pub is_playing: bool,
    pub is_paused: bool,
    pub is_buffering: bool,
    pub track_uri: Option<String>,
    pub track_name: Option<String>,
    pub artists: Option<String>,
    #[serde(default)]
    pub artists_list: Vec<String>,
    #[serde(default)]
    pub album_name: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: i64,
    pub position_ms: i64,
    /// Local wall-clock epoch ms corresponding to `position_ms`.
    pub position_timestamp_ms: i64,
    pub playback_speed: f64,
    pub volume_percent: Option<u8>,
    pub shuffle: bool,
    /// `None` from a player that does not say so.
    #[serde(default)]
    pub smart_shuffle: Option<bool>,
    pub repeat_mode: RepeatMode,
    pub stream: Option<StreamInfo>,
}

/// Soloist speaks percentages, unlike Connect's separate 0..65535 scale.
/// A malformed reading must not become a request for maximum volume.
fn reported_volume(ev: &Value) -> Option<u8> {
    let value = ev["volume"].as_u64()?;
    (value <= 100).then_some(value as u8)
}

/// A state poll during a track change can report unity. Only a volume
/// change may raise live gain or the next startup level to maximum.
pub(super) fn volume_to_remember(ev: &Value) -> Option<u8> {
    let level = reported_volume(ev)?;
    match ev["type"].as_str()? {
        "volume_changed" => Some(level),
        "playback_state" if level < 100 => Some(level),
        _ => None,
    }
}

impl SoloistPlaybackSnapshot {
    /// Nobody would notice if the player started again now. A paused song has a place in a queue.
    pub fn is_idle(&self) -> bool {
        !self.is_active || matches!(self.status.as_str(), "" | "idle")
    }

    /// Estimated playback position at `now_ms`, advancing only while actively playing.
    pub fn estimated_position_ms(&self, now_ms: i64) -> i64 {
        let base = if self.is_playing
            && !self.is_paused
            && !self.is_buffering
            && self.position_timestamp_ms > 0
        {
            let elapsed = (now_ms - self.position_timestamp_ms).max(0) as f64;
            let speed = if self.playback_speed > 0.0 {
                self.playback_speed
            } else {
                1.0
            };
            self.position_ms
                .saturating_add((elapsed * speed) as i64)
                .max(0)
        } else {
            self.position_ms.max(0)
        };
        if self.duration_ms > 0 {
            base.min(self.duration_ms)
        } else {
            base
        }
    }

    /// `true` for no address at all, too: then nothing says that it is another song.
    pub(super) fn is_playing_uri(&self, uri: &str) -> bool {
        uri.is_empty() || self.track_uri.as_deref() == Some(uri)
    }

    /// Adds what the log says about the sound of this song.
    pub(super) fn hear(&mut self, log: &LogStream) {
        let mut info = self.stream.take().unwrap_or_default();
        info.merge_log_stream(log);
        self.stream = info.codec.is_some().then_some(info);
    }

    pub fn apply_event(&mut self, ev: &Value, now_ms: i64) -> bool {
        let kind = ev["type"].as_str().unwrap_or_default();
        match kind {
            "auth_state" => {
                let logged_in = ev["logged_in"].as_bool().unwrap_or(false);
                let is_active = logged_in && ev["is_active"].as_bool().unwrap_or(self.is_active);
                let changed = self.logged_in != logged_in || self.is_active != is_active;
                self.logged_in = logged_in;
                self.is_active = is_active;
                if !logged_in {
                    self.is_playing = false;
                    self.is_paused = false;
                    self.is_buffering = false;
                    self.status = "idle".to_string();
                }
                changed
            }
            "device_changed" => {
                let is_active = ev["is_active"].as_bool().unwrap_or(self.is_active);
                let changed = self.is_active != is_active;
                self.is_active = is_active;
                changed
            }
            "playback_changed" => {
                let status = ev["status"].as_str().unwrap_or("idle").to_string();
                self.set_status(&status, now_ms);
                true
            }
            "volume_changed" => {
                if let Some(pct) = reported_volume(ev) {
                    let changed = self.volume_percent != Some(pct);
                    self.volume_percent = Some(pct);
                    return changed;
                }
                false
            }
            "position_sync" => {
                self.apply_position(&ev["position"], now_ms)
            }
            "options_changed" => {
                let opts = &ev["options"];
                if let Some(shuffle) = opts["shuffle"].as_bool() {
                    self.shuffle = shuffle;
                }
                if let Some(modes) = opts["modes"].as_object() {
                    let enhancement = modes.get(CONTEXT_ENHANCEMENT);
                    self.smart_shuffle = Some(enhancement.is_some_and(|it| it == WITH_PICKS));
                }
                if let Some(repeat) = opts["repeat"].as_str() {
                    self.repeat_mode = parse_repeat(repeat);
                }
                if let Some(speed) = opts["playback_speed"].as_f64()
                    && speed > 0.0
                {
                    self.playback_speed = speed;
                }
                true
            }
            "track_changed" => {
                self.apply_item(&ev["item"]);
                true
            }
            "playback_state" => {
                self.logged_in = true;
                if let Some(is_active) = ev["is_active"].as_bool() {
                    self.is_active = is_active;
                }
                if let Some(status) = ev["status"].as_str() {
                    self.set_status(status, now_ms);
                }
                if let Some(vol) = volume_to_remember(ev) {
                    self.volume_percent = Some(vol);
                }
                let opts = &ev["options"];
                if let Some(shuffle) = opts["shuffle"].as_bool() {
                    self.shuffle = shuffle;
                }
                if let Some(modes) = opts["modes"].as_object() {
                    let enhancement = modes.get(CONTEXT_ENHANCEMENT);
                    self.smart_shuffle = Some(enhancement.is_some_and(|it| it == WITH_PICKS));
                }
                if let Some(repeat) = opts["repeat"].as_str() {
                    self.repeat_mode = parse_repeat(repeat);
                }
                self.apply_item(&ev["item"]);
                self.apply_position(&ev["position"], now_ms);
                if let Some(tier) = ev["audio_quality"]["tier"].as_str() {
                    let bits = ev["audio_quality"]["source_bit_depth"]
                        .as_u64()
                        .and_then(|v| u8::try_from(v).ok());
                    if let Some(ws_stream) = StreamInfo::from_ws_quality(tier, bits) {
                        match &mut self.stream {
                            Some(existing)
                                if existing.tier == ws_stream.tier
                                    || (existing.tier.is_none()
                                        && existing.lossless == ws_stream.lossless) =>
                            {
                                existing.tier = ws_stream.tier;
                                if ws_stream.source_bit_depth.is_some() {
                                    existing.source_bit_depth = ws_stream.source_bit_depth;
                                }
                                existing.label = existing.format_label();
                            }
                            _ => {
                                self.stream = Some(ws_stream);
                            }
                        }
                    }
                }
                true
            }
            _ => false,
        }
    }

    fn set_status(&mut self, status: &str, now_ms: i64) {
        let was_playing = self.is_playing && !self.is_paused && !self.is_buffering;
        if was_playing && status != "playing" && self.position_timestamp_ms > 0 {
            let elapsed = (now_ms - self.position_timestamp_ms).max(0) as f64;
            let speed = if self.playback_speed > 0.0 {
                self.playback_speed
            } else {
                1.0
            };
            self.position_ms = self.position_ms.saturating_add((elapsed * speed) as i64);
            self.position_timestamp_ms = now_ms;
        } else if !was_playing && status == "playing" {
            self.position_timestamp_ms = now_ms;
        }
        self.status = status.to_string();
        // Like in Spotify's own state: a song that waits for data is still being played.
        self.is_playing = matches!(status, "playing" | "buffering");
        self.is_paused = status == "paused";
        self.is_buffering = status == "buffering";
    }

    fn apply_item(&mut self, item: &Value) {
        let uri = item["uri"].as_str().unwrap_or_default().trim();
        if uri.is_empty() {
            return;
        }
        let changed_track = self.track_uri.as_deref() != Some(uri);
        self.track_uri = Some(uri.to_string());
        if changed_track {
            self.stream = None;
            self.position_ms = 0;
            self.position_timestamp_ms = 0;
        }
        let dec = &item["decorations"];
        if let Some(name) = dec["identity"]["name"].as_str().filter(|s| !s.is_empty()) {
            self.track_name = Some(name.to_string());
        } else if changed_track {
            self.track_name = None;
        }
        let artists: Vec<String> = dec["creators"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|c| c["entity"]["decorations"]["identity"]["name"].as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        if !artists.is_empty() {
            self.artists = Some(artists.join(", "));
            self.artists_list = artists;
        } else if changed_track {
            self.artists = None;
            self.artists_list.clear();
        }
        let album = dec["parent"]["entity"]["decorations"]["identity"]["name"]
            .as_str()
            .or_else(|| dec["album"]["name"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(album) = album {
            self.album_name = Some(album.to_string());
        } else if changed_track {
            self.album_name = None;
        }
        if let Some(cover) = dec["visual_identity"]["cover"]
            .as_array()
            .and_then(|arr| arr.last())
            .and_then(|c| c["url"].as_str())
            .filter(|s| !s.is_empty())
        {
            self.cover_url = Some(cover.to_string());
        } else if changed_track {
            self.cover_url = None;
        }
        if let Some(dur) = dec["playback"]["duration_ms"].as_i64()
            && dur > 0
        {
            self.duration_ms = dur;
        }
    }

    fn apply_position(&mut self, pos: &Value, now_ms: i64) -> bool {
        let Some(pos_ms) = pos["position_ms"].as_i64() else {
            return false;
        };
        let speed = pos["speed"].as_f64().unwrap_or(if self.is_playing { 1.0 } else { 0.0 });
        let ts_ms = pos["timestamp_ms"].as_i64().unwrap_or(0);
        // The position is the one at that time, however long ago it was: a song that plays without
        // a pause or a seek keeps the anchor from its start.
        let moves = speed > 0.0 && ts_ms > 0 && !self.is_paused && !self.is_buffering;
        let elapsed = if moves { now_ms.saturating_sub(ts_ms).max(0) } else { 0 };
        let at = pos_ms.saturating_add((elapsed as f64 * speed) as i64).max(0);
        self.position_ms = if self.duration_ms > 0 { at.min(self.duration_ms) } else { at };
        self.position_timestamp_ms = now_ms;
        self.playback_speed = if speed > 0.0 { speed } else { 1.0 };
        true
    }
}

/// Puts the time of a position into our clock. Soloist gives it in the one of Spotify's servers.
/// `roughly_ahead_ms` is how far ours is ahead by what Spotify said when we signed in.
pub(crate) fn localize(ev: &mut Value, clock: &mut ServerClock, roughly_ahead_ms: i64, now_ms: i64) {
    let Some(ts_ms) = ev["position"]["timestamp_ms"].as_i64() else {
        return;
    };
    // Only this one is sent because the time is new. Others repeat one from long ago.
    if ev["type"] == "position_sync" {
        clock.learn(ts_ms, None, now_ms);
    }
    ev["position"]["timestamp_ms"] = json!(clock.to_local(ts_ms, roughly_ahead_ms));
}

fn parse_repeat(raw: &str) -> RepeatMode {
    match raw {
        "context" => RepeatMode::Context,
        "track" => RepeatMode::Track,
        _ => RepeatMode::Off,
    }
}

#[derive(Default)]
struct Endpoint {
    port: Option<u16>,
    device_id: Option<String>,
    active: bool,
}

/// Thread-safe handle to issue direct, sub-5ms loopback WebSocket RPC commands
/// to the currently running Soloist process.
#[derive(Clone, Default)]
pub struct LocalClient {
    endpoint: Arc<RwLock<Endpoint>>,
    serial: Arc<tokio::sync::Mutex<()>>,
}

impl LocalClient {
    pub fn set_port(&self, port: Option<u16>) {
        let mut ep = self.endpoint.write().unwrap_or_else(|e| e.into_inner());
        ep.port = port;
        if port.is_none() {
            ep.active = false;
        }
    }

    pub fn set_device_id(&self, device_id: Option<String>) {
        self.endpoint
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .device_id = device_id;
    }

    pub fn set_active(&self, active: bool) {
        self.endpoint
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .active = active;
    }

    pub fn device_id(&self) -> Option<String> {
        self.endpoint
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .device_id
            .clone()
    }

    pub fn is_active(&self) -> bool {
        let ep = self.endpoint.read().unwrap_or_else(|e| e.into_inner());
        ep.port.is_some() && ep.active
    }

    pub fn matches_target(&self, target_device_id: &str) -> bool {
        let ep = self.endpoint.read().unwrap_or_else(|e| e.into_inner());
        ep.port.is_some() && ep.device_id.as_deref() == Some(target_device_id)
    }

    pub fn clear(&self) {
        *self.endpoint.write().unwrap_or_else(|e| e.into_inner()) = Endpoint::default();
    }

    pub async fn pause(&self) -> Result<()> {
        self.rpc(json!({"command": "pause"}), None).await.map(drop)
    }

    pub async fn resume(&self) -> Result<()> {
        self.rpc(json!({"command": "play"}), None).await.map(drop)
    }

    pub async fn skip_next(&self) -> Result<()> {
        self.rpc(json!({"command": "skip_next"}), None)
            .await
            .map(drop)
    }

    pub async fn skip_prev(&self) -> Result<()> {
        self.rpc(json!({"command": "skip_prev"}), None)
            .await
            .map(drop)
    }

    pub async fn seek(&self, position_ms: i64) -> Result<()> {
        self.rpc(
            json!({"command": "seek", "position_ms": position_ms.max(0)}),
            None,
        )
        .await
        .map(drop)
    }

    pub async fn set_volume(&self, volume: u8) -> Result<()> {
        anyhow::ensure!(volume <= 100, "Volume must be between 0 and 100");
        self.rpc(
            json!({"command": "set_volume", "volume": volume}),
            None,
        )
        .await
        .map(drop)
    }

    pub async fn set_shuffle(&self, enabled: bool) -> Result<()> {
        self.rpc(json!({"command": "set_shuffle", "enabled": enabled}), None)
            .await
            .map(drop)
    }

    pub async fn set_repeat(&self, mode: RepeatMode) -> Result<()> {
        let _guard = self.serial.lock().await;
        let port = self.current_port()?;
        match mode {
            RepeatMode::Off => {
                self.rpc_unlocked(port, json!({"command": "set_repeat_track", "enabled": false}), None).await?;
                self.rpc_unlocked(port, json!({"command": "set_repeat_context", "enabled": false}), None).await?;
            }
            RepeatMode::Context => {
                self.rpc_unlocked(port, json!({"command": "set_repeat_track", "enabled": false}), None).await?;
                self.rpc_unlocked(port, json!({"command": "set_repeat_context", "enabled": true}), None).await?;
            }
            RepeatMode::Track => {
                self.rpc_unlocked(port, json!({"command": "set_repeat_context", "enabled": false}), None).await?;
                self.rpc_unlocked(port, json!({"command": "set_repeat_track", "enabled": true}), None).await?;
            }
        }
        Ok(())
    }

    pub async fn activate(&self) -> Result<()> {
        self.rpc(json!({"command": "activate"}), None)
            .await
            .map(drop)
    }

    pub async fn deactivate(&self) -> Result<()> {
        self.rpc(json!({"command": "deactivate"}), None)
            .await
            .map(drop)
    }

    pub async fn get_state(&self) -> Result<Value> {
        self.rpc(json!({"command": "get_state"}), Some("playback_state"))
            .await
    }

    fn current_port(&self) -> Result<u16> {
        self.endpoint
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .port
            .context("Soloist is not listening")
    }

    async fn rpc(&self, body: Value, response_type: Option<&str>) -> Result<Value> {
        let _guard = self.serial.lock().await;
        let port = self.current_port()?;
        self.rpc_unlocked(port, body, response_type).await
    }

    async fn rpc_unlocked(
        &self,
        port: u16,
        body: Value,
        response_type: Option<&str>,
    ) -> Result<Value> {
        let mut socket = tokio::time::timeout(Duration::from_secs(2), connect(port))
            .await
            .context("Soloist did not open a connection in time")??;
        send_command(&mut socket, body.clone()).await?;
        tokio::time::timeout(Duration::from_secs(4), async {
            loop {
                let response = receive(&mut socket).await.map_err(|_| NoAnswer)?;
                let kind = response["type"].as_str().unwrap_or_default();
                if kind == "error" {
                    let msg = response["message"]
                        .as_str()
                        .unwrap_or("Soloist refused command");
                    bail!("{msg}");
                }
                if response_type == Some(kind)
                    || (response_type.is_none()
                        && kind == "command_result"
                        && response["command"] == body["command"])
                {
                    return Ok(response);
                }
            }
        })
        .await
        .map_err(|_| NoAnswer)?
    }
}

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn sleep_and_wake_pause_only_the_active_local_output_and_refresh_it() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = async {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
            for expected in ["pause", "get_state", "pause", "get_state", "get_state"] {
                let msg = socket.next().await.unwrap().unwrap();
                let cmd: Value = serde_json::from_slice(&msg.into_data()).unwrap();
                assert_eq!(cmd["command"], expected);
            }
        };
        let client = async {
            let mut socket = connect(port).await.unwrap();
            for active in [true, true, false] {
                assert!(!pause_for_sleep(&mut socket, port, active).await.unwrap());
            }
        };
        tokio::join!(server, client);
    }

    #[test]
    fn a_full_scale_state_poll_does_not_set_the_next_launch_to_maximum() {
        let mut saved = 50;
        for (kind, level, expected) in [
            ("volume_changed", 32, 32),
            ("playback_state", 100, 32),
            ("playback_state", 0, 0),
            ("playback_state", 100, 0),
            ("volume_changed", 100, 100),
        ] {
            let event = json!({"type": kind, "volume": level});
            saved = volume_to_remember(&event).unwrap_or(saved);
            assert_eq!(saved, expected);
        }
    }

    #[test]
    fn track_and_dj_state_polls_do_not_raise_live_gain_to_unity() {
        let mut snap = SoloistPlaybackSnapshot::default();
        for level in [32, 0] {
            snap.apply_event(&json!({"type": "volume_changed", "volume": level}), 1);
            for uri in ["spotify:track:new", "spotify:voice:clip"] {
                snap.apply_event(&json!({"type": "track_changed", "item": {"uri": uri}}), 2);
                for poll in [json!(100), Value::Null] {
                    snap.apply_event(&json!({"type": "playback_state", "volume": poll}), 3);
                    assert_eq!(snap.volume_percent, Some(level));
                }
            }
        }
        snap.apply_event(&json!({"type": "volume_changed", "volume": 100}), 4);
        assert_eq!(snap.volume_percent, Some(100));
        snap.apply_event(&json!({"type": "playback_state", "volume": 0}), 5);
        assert_eq!(snap.volume_percent, Some(0));
    }

    #[test]
    fn invalid_volume_readings_never_turn_into_full_volume() {
        for kind in ["volume_changed", "playback_state"] {
            let mut snap = SoloistPlaybackSnapshot::default();
            for level in [0, 37, 100] {
                snap.volume_percent = Some(level);
                snap.apply_event(&json!({"type": kind, "volume": level}), 1);
                for bad in [-1, 101, 256, 32768, 65535] {
                    snap.apply_event(&json!({"type": kind, "volume": bad}), 2);
                    assert_eq!(snap.volume_percent, Some(level));
                }
            }
        }
    }

    #[test]
    fn an_auth_refresh_does_not_deactivate_the_player() {
        let mut snap = SoloistPlaybackSnapshot { is_active: true, ..Default::default() };
        snap.apply_event(&json!({"type": "auth_state", "logged_in": true}), 1);
        assert!(snap.is_active);
        snap.apply_event(&json!({"type": "auth_state", "logged_in": false}), 2);
        assert!(!snap.is_active);
    }

    #[test]
    fn a_paused_song_is_not_idle() {
        let mut snap = SoloistPlaybackSnapshot { is_active: true, ..Default::default() };
        for (status, is_idle) in [("idle", true), ("paused", false), ("playing", false)] {
            snap.apply_event(&json!({"type": "playback_changed", "status": status}), 1);
            assert_eq!(snap.is_idle(), is_idle, "{status}");
        }
        snap.is_active = false;
        assert!(snap.is_idle());
    }

    #[test]
    fn what_the_log_says_belongs_to_one_song() {
        let mut snap = SoloistPlaybackSnapshot::default();
        snap.apply_event(&json!({"type": "track_changed", "item": {"uri": "spotify:track:a"}}), 1);
        let next = LogStream {
            uri: "spotify:track:b".to_string(),
            codec: "flac".to_string(),
            sample_rate: 44_100,
            ..LogStream::default()
        };
        assert!(!snap.is_playing_uri(&next.uri));
        snap.apply_event(&json!({"type": "track_changed", "item": {"uri": "spotify:track:b"}}), 1);
        assert!(snap.is_playing_uri(&next.uri));
        snap.hear(&next);
        assert_eq!(snap.stream.unwrap().label, "FLAC 44.1 kHz");
    }

    #[tokio::test]
    async fn a_command_without_an_answer_is_told_from_one_that_never_arrived() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = LocalClient::default();
        client.set_port(Some(port));
        let deaf = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            // Takes the command and is gone.
            socket.next().await.unwrap().unwrap();
        });
        assert!(client.skip_next().await.unwrap_err().is::<NoAnswer>());
        deaf.await.unwrap();
        assert!(!client.skip_next().await.unwrap_err().is::<NoAnswer>());
    }

    #[test]
    fn playback_state_parses_audio_quality_and_position() {
        let mut snap = SoloistPlaybackSnapshot::default();
        let ev = json!({
            "type": "playback_state",
            "status": "playing",
            "is_active": true,
            "volume": 72,
            "audio_quality": {
                "tier": "lossless",
                "source_bit_depth": 24
            },
            "item": {
                "uri": "spotify:track:123",
                "entity_type": "track",
                "decorations": {
                    "identity": { "name": "Midnight City" },
                    "creators": [{ "entity": { "decorations": { "identity": { "name": "M83" } } } }],
                    "playback": { "duration_ms": 243000 }
                }
            },
            "position": {
                "position_ms": 12000,
                "timestamp_ms": 1000000,
                "speed": 1.0
            },
            "options": {
                "shuffle": true,
                "repeat": "context"
            }
        });
        assert!(snap.apply_event(&ev, 1000250));
        assert!(snap.logged_in);
        assert!(snap.is_active);
        assert!(snap.is_playing);
        assert_eq!(snap.volume_percent, Some(72));
        assert_eq!(snap.position_ms, 12250);
        assert_eq!(snap.position_timestamp_ms, 1000250);
        assert_eq!(snap.track_name.as_deref(), Some("Midnight City"));
        assert_eq!(snap.artists.as_deref(), Some("M83"));
        assert!(snap.shuffle);
        assert_eq!(snap.repeat_mode, RepeatMode::Context);
        let stream = snap.stream.as_ref().unwrap();
        assert!(stream.lossless);
        assert_eq!(stream.label, "FLAC 24-bit / 44.1 kHz");
    }

    #[test]
    fn smart_shuffle_goes_on_and_off_with_the_options() {
        let mut snap = SoloistPlaybackSnapshot::default();
        let mut says = |options: Value| {
            snap.apply_event(&json!({ "type": "options_changed", "options": options }), 1);
            snap.smart_shuffle
        };
        assert_eq!(says(json!({ "shuffle": true })), None);
        let on = json!({ "shuffle": true, "modes": { "context_enhancement": "RECOMMENDATION" } });
        assert_eq!(says(on), Some(true));
        assert_eq!(says(json!({ "shuffle": true, "modes": {} })), Some(false));
        let off = json!({ "shuffle": true, "modes": { "context_enhancement": "NONE" } });
        assert_eq!(says(off), Some(false));
    }

    fn position(position_ms: i64, timestamp_ms: i64) -> Value {
        json!({ "position_ms": position_ms, "timestamp_ms": timestamp_ms, "speed": 1.0 })
    }

    #[test]
    fn a_position_without_a_time_is_the_one_right_now() {
        let mut snap = SoloistPlaybackSnapshot::default();
        let ev = json!({ "type": "position_sync", "position": position(5_000, 0) });
        assert!(snap.apply_event(&ev, 1_700_000_000_000));
        assert_eq!(snap.position_ms, 5_000);
        assert_eq!(snap.position_timestamp_ms, 1_700_000_000_000);
    }

    #[test]
    fn a_song_goes_on_from_an_old_anchor() {
        let start = 1_700_000_000_000;
        let state = json!({
            "type": "playback_state",
            "status": "playing",
            "item": {
                "uri": "spotify:track:123",
                "decorations": { "playback": { "duration_ms": 200_000 } }
            },
            "position": position(650, start)
        });
        let mut snap = SoloistPlaybackSnapshot::default();
        snap.apply_event(&state, start + 45_000);
        assert_eq!(snap.position_ms, 45_650);
        // Nothing goes on after its end.
        snap.apply_event(&state, start + 900_000);
        assert_eq!(snap.position_ms, 200_000);
        // Nor while it is paused, whatever the speed says.
        let mut paused = state.clone();
        paused["status"] = json!("paused");
        snap.apply_event(&paused, start + 60_000);
        assert_eq!(snap.position_ms, 650);
    }

    #[test]
    fn a_song_that_waits_for_data_is_still_played() {
        let mut snap = SoloistPlaybackSnapshot::default();
        let status = |status: &str| json!({ "type": "playback_changed", "status": status });
        snap.apply_event(&status("playing"), 1_000);
        snap.apply_event(&json!({ "type": "position_sync", "position": position(0, 1_000) }), 1_000);
        snap.apply_event(&status("buffering"), 3_000);
        assert!(snap.is_playing && snap.is_buffering && !snap.is_paused);
        assert_eq!(snap.position_ms, 2_000);
        // It goes on where it stopped.
        snap.apply_event(&status("playing"), 9_000);
        assert!(snap.is_playing && !snap.is_buffering);
        assert_eq!((snap.position_ms, snap.position_timestamp_ms), (2_000, 9_000));
        snap.apply_event(&status("paused"), 10_000);
        assert!(!snap.is_playing && snap.is_paused);
        assert_eq!(snap.position_ms, 3_000);
    }

    #[test]
    fn a_wrong_clock_does_not_move_the_song() {
        // Ours is 2 minutes ahead of Spotify's.
        let ahead = 120_000;
        let anchor = 1_700_000_000_000;
        let mut clock = ServerClock::default();
        let mut snap = SoloistPlaybackSnapshot::default();
        // The answer to `get_state` repeats the anchor from the start of the song.
        for (kind, after) in [("position_sync", 50), ("playback_state", 45_000)] {
            let mut ev = json!({ "type": kind, "position": position(0, anchor) });
            let now = anchor + ahead + after;
            localize(&mut ev, &mut clock, ahead + 400, now);
            snap.apply_event(&ev, now);
            assert!((snap.position_ms - after).abs() <= 50, "{} after {after}", snap.position_ms);
        }
    }
}
