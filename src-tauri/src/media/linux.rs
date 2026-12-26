//! Linux MPRIS2 integration over the session D-Bus (`org.mpris.MediaPlayer2.bside`).
//!
//! Publishes the well-known name only while the built-in Soloist player is active so desktop
//! media widgets (GNOME, KDE, Waybar, `playerctl`) never show a stale stopped player when
//! music plays on another device.

use std::collections::HashMap;
use std::sync::{Arc, PoisonError, RwLock};

use bside::soloist::{MediaCommand, MediaPlaybackStatus, SystemMediaState};
use bside::spotify::RepeatMode;
use tauri::AppHandle;
use tokio::sync::mpsc;
use zbus::object_server::SignalEmitter;
use zbus::zvariant::{ObjectPath, OwnedValue, Str, Value};
use zbus::{interface, Connection};

use super::{mpris_track_path, now_ms, BackendEvent, MediaArtwork};

const BUS_NAME: &str = "org.mpris.MediaPlayer2.bside";
const OBJECT_PATH: &str = "/org/mpris/MediaPlayer2";

struct MprisRoot {
    events: mpsc::UnboundedSender<BackendEvent>,
}

#[interface(name = "org.mpris.MediaPlayer2")]
impl MprisRoot {
    fn raise(&self) {
        let _ = self.events.send(BackendEvent::RaiseWindow);
    }

    fn quit(&self) {}

    #[zbus(property)]
    fn can_quit(&self) -> bool {
        false
    }

    #[zbus(property)]
    fn can_raise(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn has_track_list(&self) -> bool {
        false
    }

    #[zbus(property)]
    fn identity(&self) -> &'static str {
        "bside"
    }

    #[zbus(property)]
    fn desktop_entry(&self) -> &'static str {
        "bside"
    }

    #[zbus(property)]
    fn supported_uri_schemes(&self) -> Vec<String> {
        Vec::new()
    }

    #[zbus(property)]
    fn supported_mime_types(&self) -> Vec<String> {
        Vec::new()
    }
}

struct MprisPlayer {
    state: Arc<RwLock<Option<SystemMediaState>>>,
    events: mpsc::UnboundedSender<BackendEvent>,
}

impl MprisPlayer {
    fn current(&self) -> Option<SystemMediaState> {
        self.state
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

#[interface(name = "org.mpris.MediaPlayer2.Player")]
impl MprisPlayer {
    fn next(&self) {
        let _ = self.events.send(BackendEvent::Command(MediaCommand::Next));
    }

    fn previous(&self) {
        let _ = self
            .events
            .send(BackendEvent::Command(MediaCommand::Previous));
    }

    fn pause(&self) {
        let _ = self.events.send(BackendEvent::Command(MediaCommand::Pause));
    }

    fn play_pause(&self) {
        let _ = self
            .events
            .send(BackendEvent::Command(MediaCommand::TogglePlayPause));
    }

    fn stop(&self) {
        let _ = self.events.send(BackendEvent::Command(MediaCommand::Stop));
    }

    fn play(&self) {
        let _ = self.events.send(BackendEvent::Command(MediaCommand::Play));
    }

    fn seek(&self, offset: i64) {
        let _ = self
            .events
            .send(BackendEvent::Command(MediaCommand::SeekBy(offset / 1_000)));
    }

    fn set_position(&self, track_id: ObjectPath<'_>, position: i64) {
        let Some(current) = self.current() else {
            return;
        };
        if mpris_track_path(&current.track_uri) != track_id.as_str() {
            return;
        }
        let pos_ms = (position / 1_000).max(0);
        let _ = self
            .events
            .send(BackendEvent::Command(MediaCommand::SeekTo(pos_ms)));
    }

    fn open_uri(&self, _uri: &str) {}

    #[zbus(signal)]
    async fn seeked(emitter: &SignalEmitter<'_>, position: i64) -> zbus::Result<()>;

    #[zbus(property)]
    fn playback_status(&self) -> &'static str {
        match self.current().map(|s| s.status) {
            Some(MediaPlaybackStatus::Playing | MediaPlaybackStatus::Buffering) => "Playing",
            Some(MediaPlaybackStatus::Paused) => "Paused",
            None => "Stopped",
        }
    }

    #[zbus(property)]
    fn loop_status(&self) -> &'static str {
        match self.current().map(|s| s.repeat_mode) {
            Some(RepeatMode::Track) => "Track",
            Some(RepeatMode::Context) => "Playlist",
            _ => "None",
        }
    }

    #[zbus(property)]
    fn set_loop_status(&self, value: &str) {
        let mode = match value {
            "Track" => RepeatMode::Track,
            "Playlist" => RepeatMode::Context,
            _ => RepeatMode::Off,
        };
        let _ = self
            .events
            .send(BackendEvent::Command(MediaCommand::SetRepeat(mode)));
    }

    #[zbus(property)]
    fn rate(&self) -> f64 {
        self.current()
            .filter(|s| s.playback_speed > 0.0)
            .map_or(1.0, |s| s.playback_speed)
    }

    #[zbus(property)]
    fn set_rate(&self, _value: f64) {}

    #[zbus(property)]
    fn shuffle(&self) -> bool {
        self.current().is_some_and(|s| s.shuffle)
    }

    #[zbus(property)]
    fn set_shuffle(&self, value: bool) {
        let _ = self
            .events
            .send(BackendEvent::Command(MediaCommand::SetShuffle(value)));
    }

    #[zbus(property)]
    fn metadata(&self) -> HashMap<String, OwnedValue> {
        let Some(state) = self.current() else {
            return HashMap::new();
        };
        build_metadata(&state)
    }

    #[zbus(property)]
    fn volume(&self) -> f64 {
        self.current()
            .and_then(|s| s.volume_percent)
            .map_or(1.0, |pct| f64::from(pct) / 100.0)
    }

    #[zbus(property)]
    fn set_volume(&self, value: f64) {
        if !value.is_finite() {
            return;
        }
        let pct = (value.clamp(0.0, 1.0) * 100.0).round() as u8;
        let _ = self
            .events
            .send(BackendEvent::Command(MediaCommand::SetVolume(pct)));
    }

    #[zbus(property(emits_changed_signal = "false"))]
    fn position(&self) -> i64 {
        self.current()
            .map_or(0, |s| s.estimated_position_ms(now_ms()).saturating_mul(1_000))
    }

    #[zbus(property)]
    fn minimum_rate(&self) -> f64 {
        1.0
    }

    #[zbus(property)]
    fn maximum_rate(&self) -> f64 {
        1.0
    }

    #[zbus(property)]
    fn can_go_next(&self) -> bool {
        self.current().is_some()
    }

    #[zbus(property)]
    fn can_go_previous(&self) -> bool {
        self.current().is_some()
    }

    #[zbus(property)]
    fn can_play(&self) -> bool {
        self.current().is_some()
    }

    #[zbus(property)]
    fn can_pause(&self) -> bool {
        self.current().is_some()
    }

    #[zbus(property)]
    fn can_seek(&self) -> bool {
        self.current().is_some_and(|s| s.duration_ms > 0)
    }

    #[zbus(property)]
    fn can_control(&self) -> bool {
        self.current().is_some()
    }
}

fn build_metadata(state: &SystemMediaState) -> HashMap<String, OwnedValue> {
    let mut map = HashMap::new();
    let path_str = mpris_track_path(&state.track_uri);
    if let Ok(path) = ObjectPath::try_from(path_str.as_str()) {
        map.insert("mpris:trackid".to_string(), OwnedValue::from(path));
    }
    if state.duration_ms > 0 {
        let len_us = state.duration_ms.saturating_mul(1_000);
        map.insert("mpris:length".to_string(), OwnedValue::from(len_us));
    }
    if let Some(cover) = state.cover_url.as_deref().filter(|s| !s.is_empty()) {
        map.insert("mpris:artUrl".to_string(), OwnedValue::from(Str::from(cover)));
    }
    map.insert(
        "xesam:title".to_string(),
        OwnedValue::from(Str::from(state.title.as_str())),
    );
    if !state.artists.is_empty() {
        if let Ok(val) = OwnedValue::try_from(Value::from(state.artists.clone())) {
            map.insert("xesam:artist".to_string(), val);
        }
    }
    if let Some(album) = state.album.as_deref().filter(|s| !s.is_empty()) {
        map.insert("xesam:album".to_string(), OwnedValue::from(Str::from(album)));
    }
    map
}

pub(crate) struct LinuxBackend {
    connection: Connection,
    state: Arc<RwLock<Option<SystemMediaState>>>,
    bus_owned: bool,
}

impl LinuxBackend {
    pub(crate) async fn start(
        _app: AppHandle,
        events: mpsc::UnboundedSender<BackendEvent>,
    ) -> Option<Self> {
        let connection = match Connection::session().await {
            Ok(conn) => conn,
            Err(err) => {
                eprintln!("[warn] MPRIS unavailable (no session D-Bus: {err})");
                return None;
            }
        };

        let state = Arc::new(RwLock::new(None));
        let root = MprisRoot {
            events: events.clone(),
        };
        let player = MprisPlayer {
            state: Arc::clone(&state),
            events,
        };

        if let Err(err) = connection.object_server().at(OBJECT_PATH, root).await {
            eprintln!("[warn] Could not register MPRIS root interface: {err}");
            return None;
        }
        if let Err(err) = connection.object_server().at(OBJECT_PATH, player).await {
            eprintln!("[warn] Could not register MPRIS player interface: {err}");
            return None;
        }

        Some(Self {
            connection,
            state,
            bus_owned: false,
        })
    }

    pub(crate) async fn update(
        &mut self,
        next: &SystemMediaState,
        _artwork: Option<Arc<MediaArtwork>>,
        seeked: bool,
    ) {
        let prev = {
            let mut guard = self.state.write().unwrap_or_else(PoisonError::into_inner);
            guard.replace(next.clone())
        };

        if !self.bus_owned {
            match self.connection.request_name(BUS_NAME).await {
                Ok(()) => self.bus_owned = true,
                Err(err) => {
                    eprintln!("[warn] Could not claim MPRIS bus name {BUS_NAME}: {err}");
                    return;
                }
            }
        }

        let Ok(iface_ref) = self
            .connection
            .object_server()
            .interface::<_, MprisPlayer>(OBJECT_PATH)
            .await
        else {
            return;
        };

        let emitter = iface_ref.signal_emitter();
        let iface = iface_ref.get().await;

        let became_active = prev.is_none();
        if became_active {
            let _ = iface.can_control_changed(emitter).await;
            let _ = iface.can_play_changed(emitter).await;
            let _ = iface.can_pause_changed(emitter).await;
            let _ = iface.can_go_next_changed(emitter).await;
            let _ = iface.can_go_previous_changed(emitter).await;
            let _ = iface.can_seek_changed(emitter).await;
        } else if prev.as_ref().is_some_and(|p| (p.duration_ms > 0) != (next.duration_ms > 0)) {
            let _ = iface.can_seek_changed(emitter).await;
        }

        if became_active || prev.as_ref().is_some_and(|p| p.status != next.status) {
            let _ = iface.playback_status_changed(emitter).await;
        }

        let meta_changed = became_active
            || prev.as_ref().is_some_and(|p| {
                p.track_uri != next.track_uri
                    || p.title != next.title
                    || p.artists != next.artists
                    || p.album != next.album
                    || p.cover_url != next.cover_url
                    || p.duration_ms != next.duration_ms
            });
        if meta_changed {
            let _ = iface.metadata_changed(emitter).await;
        }

        if became_active || prev.as_ref().is_some_and(|p| p.shuffle != next.shuffle) {
            let _ = iface.shuffle_changed(emitter).await;
        }
        if became_active || prev.as_ref().is_some_and(|p| p.repeat_mode != next.repeat_mode) {
            let _ = iface.loop_status_changed(emitter).await;
        }
        if became_active || prev.as_ref().is_some_and(|p| p.volume_percent != next.volume_percent) {
            let _ = iface.volume_changed(emitter).await;
        }
        if seeked {
            let pos_us = next.estimated_position_ms(now_ms()).saturating_mul(1_000);
            let _ = MprisPlayer::seeked(emitter, pos_us).await;
        }
    }

    pub(crate) async fn clear(&mut self) {
        {
            let mut guard = self.state.write().unwrap_or_else(PoisonError::into_inner);
            *guard = None;
        }
        if let Ok(iface_ref) = self
            .connection
            .object_server()
            .interface::<_, MprisPlayer>(OBJECT_PATH)
            .await
        {
            let emitter = iface_ref.signal_emitter();
            let iface = iface_ref.get().await;
            let _ = iface.playback_status_changed(emitter).await;
            let _ = iface.metadata_changed(emitter).await;
            let _ = iface.can_control_changed(emitter).await;
            let _ = iface.can_play_changed(emitter).await;
            let _ = iface.can_pause_changed(emitter).await;
            let _ = iface.can_go_next_changed(emitter).await;
            let _ = iface.can_go_previous_changed(emitter).await;
            let _ = iface.can_seek_changed(emitter).await;
        }
        if self.bus_owned {
            let _ = self.connection.release_name(BUS_NAME).await;
            self.bus_owned = false;
        }
    }

    pub(crate) async fn shutdown(&mut self) {
        self.clear().await;
    }
}
