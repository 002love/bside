//! macOS Now Playing & Media Key integration via Apple's `MediaPlayer` framework
//! (`MPNowPlayingInfoCenter` + `MPRemoteCommandCenter`).
//!
//! All AppKit / MediaPlayer calls run on the main thread via `AppHandle::run_on_main_thread`.

use std::cell::RefCell;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use block2::RcBlock;
use bside::soloist::{MediaCommand, MediaPlaybackStatus, SystemMediaState};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2::AnyThread;
use objc2_app_kit::{
    NSImage, NSRunningApplication, NSWorkspace, NSWorkspaceDidWakeNotification,
    NSWorkspaceWillSleepNotification,
};
use objc2_core_foundation::CGSize;
use objc2_foundation::{
    NSData, NSMutableDictionary, NSNotification, NSNotificationCenter, NSNumber, NSString,
};
use objc2_media_player::{
    MPChangePlaybackPositionCommandEvent, MPMediaItemArtwork, MPMediaItemPropertyAlbumTitle,
    MPMediaItemPropertyArtist, MPMediaItemPropertyArtwork, MPMediaItemPropertyPlaybackDuration,
    MPMediaItemPropertyTitle, MPNowPlayingInfoCenter, MPNowPlayingInfoMediaType,
    MPNowPlayingInfoPropertyDefaultPlaybackRate, MPNowPlayingInfoPropertyElapsedPlaybackTime,
    MPNowPlayingInfoPropertyMediaType, MPNowPlayingInfoPropertyPlaybackRate,
    MPNowPlayingPlaybackState, MPRemoteCommand, MPRemoteCommandCenter, MPRemoteCommandEvent,
    MPRemoteCommandHandlerStatus,
};
use tauri::AppHandle;
use tokio::sync::mpsc;

use super::{now_ms, BackendEvent, MediaArtwork};

/// The Spotify app shows what bside plays as if it played it itself, and a moment after a start
/// takes the system's player slot. Notch apps such as Vorssaint send their buttons only to the
/// app in that slot, so bside takes it back. The second try is for a slow day.
const TAKE_BACK_AFTER: [Duration; 2] = [Duration::from_millis(1500), Duration::from_millis(4000)];
/// macOS gives the slot to a player that starts to play, so bside shows a pause this long.
const STEP_ASIDE_FOR: Duration = Duration::from_millis(100);
const SPOTIFY_APP: &str = "com.spotify.client";

struct MainThreadState {
    targets: Vec<(Retained<MPRemoteCommand>, Retained<AnyObject>)>,
    power_observers: Vec<Retained<ProtocolObject<dyn NSObjectProtocol>>>,
    commands_enabled: bool,
    seek_enabled: bool,
    cached_artwork: Option<(String, Retained<MPMediaItemArtwork>)>,
    /// The track shown as playing, and how many plays have begun.
    playing_track: Option<String>,
    plays: u64,
}

impl MainThreadState {
    fn new() -> Self {
        Self {
            targets: Vec::new(),
            power_observers: Vec::new(),
            commands_enabled: false,
            seek_enabled: false,
            cached_artwork: None,
            playing_track: None,
            plays: 0,
        }
    }

    /// The number of the play that `state` begins: a start, a resume or another track.
    fn begins_to_play(&mut self, state: &SystemMediaState) -> Option<u64> {
        let playing =
            (state.status != MediaPlaybackStatus::Paused).then(|| state.track_uri.clone());
        let begins = playing.is_some() && playing != self.playing_track;
        self.playing_track = playing;
        begins.then(|| {
            self.plays += 1;
            self.plays
        })
    }

    /// Shows `shown` as the playback state, as long as bside still plays the play `play`.
    fn show_during(&self, play: u64, shown: MPNowPlayingPlaybackState) {
        if self.plays == play && self.playing_track.is_some() {
            unsafe { MPNowPlayingInfoCenter::defaultCenter().setPlaybackState(shown) };
        }
    }

    fn observe_power(
        &mut self,
        center: &NSNotificationCenter,
        events: mpsc::UnboundedSender<BackendEvent>,
    ) {
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            let _ = events.send(BackendEvent::SleepOrWake);
        });
        // The block only sends to a thread-safe channel. Keep the observer tokens
        // until teardown, including when Now Playing is temporarily empty.
        unsafe {
            for name in [NSWorkspaceWillSleepNotification, NSWorkspaceDidWakeNotification] {
                self.power_observers.push(center.addObserverForName_object_queue_usingBlock(
                    Some(name), None, None, &block,
                ));
            }
        }
    }

    fn set_commands_enabled(&mut self, enabled: bool, can_seek: bool) {
        if self.commands_enabled == enabled && self.seek_enabled == can_seek {
            return;
        }
        unsafe {
            let center = MPRemoteCommandCenter::sharedCommandCenter();
            center.playCommand().setEnabled(enabled);
            center.pauseCommand().setEnabled(enabled);
            center.togglePlayPauseCommand().setEnabled(enabled);
            center.stopCommand().setEnabled(enabled);
            center.nextTrackCommand().setEnabled(enabled);
            center.previousTrackCommand().setEnabled(enabled);
            center
                .changePlaybackPositionCommand()
                .setEnabled(enabled && can_seek);
        }
        self.commands_enabled = enabled;
        self.seek_enabled = enabled && can_seek;
    }

    fn artwork_for(&mut self, art: &MediaArtwork) -> Option<Retained<MPMediaItemArtwork>> {
        if let Some((cached_url, cached)) = &self.cached_artwork {
            if cached_url == &art.url {
                return Some(cached.clone());
            }
        }
        let data = NSData::with_bytes(&art.bytes);
        let image = NSImage::initWithData(NSImage::alloc(), &data)?;
        let size = image.size();
        if size.width <= 0.0 || size.height <= 0.0 {
            return None;
        }
        let handler_image = image.clone();
        let block = RcBlock::new(move |_requested: CGSize| {
            // `MPMediaItemArtwork`'s requestHandler expects a non-owning (+0) autoreleased
            // `NSImage *`. Returning an autoreleased clone keeps the image alive even if the
            // artwork object is replaced concurrently.
            NonNull::new(Retained::autorelease_return(handler_image.clone()))
                .expect("NSImage pointer is non-null")
        });
        let artwork = unsafe {
            MPMediaItemArtwork::initWithBoundsSize_requestHandler(
                MPMediaItemArtwork::alloc(),
                size,
                &block,
            )
        };
        self.cached_artwork = Some((art.url.clone(), artwork.clone()));
        Some(artwork)
    }

    fn clear_now_playing(&mut self) {
        self.cached_artwork = None;
        self.playing_track = None;
        unsafe {
            let center = MPNowPlayingInfoCenter::defaultCenter();
            center.setPlaybackState(MPNowPlayingPlaybackState::Stopped);
            center.setNowPlayingInfo(None);
        }
        self.set_commands_enabled(false, false);
    }

    fn stop_observing_power(&mut self, center: &NSNotificationCenter) {
        for token in self.power_observers.drain(..) {
            unsafe { center.removeObserver((*token).as_ref()) };
        }
    }

    fn tear_down(&mut self) {
        self.stop_observing_power(&NSWorkspace::sharedWorkspace().notificationCenter());
        self.clear_now_playing();
        for (command, target) in self.targets.drain(..) {
            unsafe {
                command.removeTarget(Some(&target));
            }
        }
    }
}

thread_local! {
    static MAIN_STATE: RefCell<Option<MainThreadState>> = const { RefCell::new(None) };
}

static TORN_DOWN: AtomicBool = AtomicBool::new(false);

/// Tears down macOS Now Playing synchronously when exiting on the main thread,
/// avoiding a deadlock with `block_on` waiting for `run_on_main_thread`.
pub(crate) fn tear_down_on_main_thread() {
    if objc2::MainThreadMarker::new().is_some() {
        TORN_DOWN.store(true, Ordering::SeqCst);
        MAIN_STATE.with(|slot| {
            if let Some(mut main) = slot.borrow_mut().take() {
                main.tear_down();
            }
        });
    }
}

pub(crate) struct MacOsBackend {
    app: AppHandle,
}

impl MacOsBackend {
    pub(crate) async fn start(
        app: AppHandle,
        events: mpsc::UnboundedSender<BackendEvent>,
    ) -> Option<Self> {
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        let register_result = app.run_on_main_thread(move || {
            TORN_DOWN.store(false, Ordering::SeqCst);
            let mut state = MainThreadState::new();
            state.observe_power(&NSWorkspace::sharedWorkspace().notificationCenter(), events.clone());
            register_commands(&mut state, events);
            MAIN_STATE.with(|slot| {
                *slot.borrow_mut() = Some(state);
            });
            let _ = done_tx.send(());
        });
        if let Err(err) = register_result {
            eprintln!("[warn] Could not set up macOS media controls: {err}");
            return None;
        }
        let _ = done_rx.await;
        Some(Self { app })
    }

    pub(crate) async fn update(
        &mut self,
        state: &SystemMediaState,
        artwork: Option<Arc<MediaArtwork>>,
        _seeked: bool,
    ) {
        let state = state.clone();
        let app = self.app.clone();
        let _ = self.app.run_on_main_thread(move || {
            with_state(|main| {
                apply_now_playing(main, &state, artwork.as_deref());
                if let Some(play) = main.begins_to_play(&state) {
                    take_the_slot_back(app, play);
                }
            });
        });
    }

    pub(crate) async fn clear(&mut self) {
        let _ = self.app.run_on_main_thread(move || {
            MAIN_STATE.with(|slot| {
                if let Some(main) = slot.borrow_mut().as_mut() {
                    main.clear_now_playing();
                }
            });
        });
    }

    pub(crate) async fn shutdown(&mut self) {
        if TORN_DOWN.swap(true, Ordering::SeqCst) {
            return;
        }
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        let scheduled = self.app.run_on_main_thread(move || {
            MAIN_STATE.with(|slot| {
                if let Some(mut main) = slot.borrow_mut().take() {
                    main.tear_down();
                }
            });
            let _ = done_tx.send(());
        });
        if scheduled.is_ok() {
            let _ = tokio::time::timeout(std::time::Duration::from_millis(500), done_rx).await;
        }
    }
}

fn with_state(act: impl FnOnce(&mut MainThreadState)) {
    MAIN_STATE.with(|slot| {
        if let Some(main) = slot.borrow_mut().as_mut() {
            act(main);
        }
    });
}

/// Takes the player slot back from the Spotify app, for the play that has just begun.
fn take_the_slot_back(app: AppHandle, play: u64) {
    tauri::async_runtime::spawn(async move {
        let started = tokio::time::Instant::now();
        for after in TAKE_BACK_AFTER {
            tokio::time::sleep_until(started + after).await;
            let _ = app.run_on_main_thread(move || {
                if spotify_app_runs() {
                    with_state(|main| main.show_during(play, MPNowPlayingPlaybackState::Paused));
                }
            });
            tokio::time::sleep(STEP_ASIDE_FOR).await;
            let _ = app.run_on_main_thread(move || {
                with_state(|main| main.show_during(play, MPNowPlayingPlaybackState::Playing));
            });
        }
    });
}

fn spotify_app_runs() -> bool {
    let id = NSString::from_str(SPOTIFY_APP);
    !NSRunningApplication::runningApplicationsWithBundleIdentifier(&id).is_empty()
}

fn register_commands(state: &mut MainThreadState, events: mpsc::UnboundedSender<BackendEvent>) {
    unsafe {
        let center = MPRemoteCommandCenter::sharedCommandCenter();

        let simple: [(Retained<MPRemoteCommand>, MediaCommand); 6] = [
            (center.playCommand(), MediaCommand::Play),
            (center.pauseCommand(), MediaCommand::Pause),
            (
                center.togglePlayPauseCommand(),
                MediaCommand::TogglePlayPause,
            ),
            (center.stopCommand(), MediaCommand::Stop),
            (center.nextTrackCommand(), MediaCommand::Next),
            (center.previousTrackCommand(), MediaCommand::Previous),
        ];

        for (command, media_cmd) in simple {
            command.setEnabled(false);
            let tx = events.clone();
            let block = RcBlock::new(move |_event: NonNull<MPRemoteCommandEvent>| {
                let _ = tx.send(BackendEvent::Command(media_cmd));
                MPRemoteCommandHandlerStatus::Success
            });
            let target = command.addTargetWithHandler(&block);
            state.targets.push((command, target));
        }

        let seek_cmd = center.changePlaybackPositionCommand();
        seek_cmd.setEnabled(false);
        let tx = events;
        let block = RcBlock::new(move |event: NonNull<MPRemoteCommandEvent>| {
            let event_ref = event.as_ref();
            if let Some(pos_event) =
                event_ref.downcast_ref::<MPChangePlaybackPositionCommandEvent>()
            {
                let secs = pos_event.positionTime();
                if secs.is_finite() && secs >= 0.0 {
                    let pos_ms = (secs * 1000.0).round() as i64;
                    let _ = tx.send(BackendEvent::Command(MediaCommand::SeekTo(pos_ms)));
                    return MPRemoteCommandHandlerStatus::Success;
                }
            }
            MPRemoteCommandHandlerStatus::CommandFailed
        });
        let target = seek_cmd.addTargetWithHandler(&block);
        let base_cmd: Retained<MPRemoteCommand> = seek_cmd.into_super();
        state.targets.push((base_cmd, target));
    }
}

fn apply_now_playing(
    main: &mut MainThreadState,
    state: &SystemMediaState,
    artwork: Option<&MediaArtwork>,
) {
    let can_seek = state.duration_ms > 0;
    main.set_commands_enabled(true, can_seek);

    let dict: Retained<NSMutableDictionary<NSString, AnyObject>> = NSMutableDictionary::new();
    let insert_obj = |key: &NSString, obj: &AnyObject| {
        dict.insert(key, obj);
    };

    unsafe {
        let title = NSString::from_str(&state.title);
        insert_obj(MPMediaItemPropertyTitle, title.as_ref());

        let artist_text = state.artist_display();
        if !artist_text.is_empty() {
            let artist = NSString::from_str(&artist_text);
            insert_obj(MPMediaItemPropertyArtist, artist.as_ref());
        }

        if let Some(album) = state.album.as_deref().filter(|s| !s.is_empty()) {
            let album_str = NSString::from_str(album);
            insert_obj(MPMediaItemPropertyAlbumTitle, album_str.as_ref());
        }

        if state.duration_ms > 0 {
            let duration = NSNumber::numberWithDouble(state.duration_ms as f64 / 1000.0);
            insert_obj(MPMediaItemPropertyPlaybackDuration, duration.as_ref());
        }

        let elapsed_ms = state.estimated_position_ms(now_ms());
        let elapsed = NSNumber::numberWithDouble(elapsed_ms as f64 / 1000.0);
        insert_obj(MPNowPlayingInfoPropertyElapsedPlaybackTime, elapsed.as_ref());

        let rate_val = match state.status {
            MediaPlaybackStatus::Playing => {
                if state.playback_speed > 0.0 {
                    state.playback_speed
                } else {
                    1.0
                }
            }
            MediaPlaybackStatus::Buffering | MediaPlaybackStatus::Paused => 0.0,
        };
        let rate = NSNumber::numberWithDouble(rate_val);
        insert_obj(MPNowPlayingInfoPropertyPlaybackRate, rate.as_ref());

        let default_rate = NSNumber::numberWithDouble(1.0);
        insert_obj(
            MPNowPlayingInfoPropertyDefaultPlaybackRate,
            default_rate.as_ref(),
        );

        let media_type = NSNumber::numberWithUnsignedInteger(MPNowPlayingInfoMediaType::Audio.0);
        insert_obj(MPNowPlayingInfoPropertyMediaType, media_type.as_ref());

        if let Some(art) = artwork {
            if let Some(mp_art) = main.artwork_for(art) {
                insert_obj(MPMediaItemPropertyArtwork, mp_art.as_ref());
            }
        }

        let center = MPNowPlayingInfoCenter::defaultCenter();
        center.setNowPlayingInfo(Some(&dict));

        // macOS specifically requires setting `playbackState` explicitly in addition to
        // `nowPlayingInfo`, otherwise Control Center, media keys, and third-party Now Playing
        // widgets ignore the app.
        let playback_state = match state.status {
            MediaPlaybackStatus::Playing | MediaPlaybackStatus::Buffering => {
                MPNowPlayingPlaybackState::Playing
            }
            MediaPlaybackStatus::Paused => MPNowPlayingPlaybackState::Paused,
        };
        center.setPlaybackState(playback_state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bside::spotify::RepeatMode;

    #[test]
    fn observes_sleep_and_wake_even_without_now_playing() {
        let mut main = MainThreadState::new();
        let center = NSNotificationCenter::new();
        let (events, mut received) = mpsc::unbounded_channel();
        main.observe_power(&center, events);
        // Post only to this test's private notification center.
        unsafe {
            for name in [NSWorkspaceWillSleepNotification, NSWorkspaceDidWakeNotification] {
                center.postNotificationName_object(name, None);
                assert!(matches!(received.try_recv(), Ok(BackendEvent::SleepOrWake)));
            }
            main.stop_observing_power(&center);
            center.postNotificationName_object(NSWorkspaceDidWakeNotification, None);
            assert!(received.try_recv().is_err());
        }
    }

    #[test]
    fn a_play_that_begins_is_noticed_once() {
        let mut main = MainThreadState::new();
        let mut state = SystemMediaState {
            track_uri: "spotify:track:one".to_string(),
            title: "One".to_string(),
            artists: Vec::new(),
            album: None,
            cover_url: None,
            status: MediaPlaybackStatus::Playing,
            duration_ms: 200_000,
            position_ms: 0,
            position_timestamp_ms: now_ms(),
            playback_speed: 1.0,
            volume_percent: Some(70),
            shuffle: false,
            repeat_mode: RepeatMode::Off,
        };

        let first = main.begins_to_play(&state).expect("starting is a new play");
        // Volume, seeks and buffering change nothing about that.
        state.volume_percent = Some(40);
        assert_eq!(main.begins_to_play(&state), None);
        state.status = MediaPlaybackStatus::Buffering;
        assert_eq!(main.begins_to_play(&state), None);

        state.status = MediaPlaybackStatus::Paused;
        assert_eq!(main.begins_to_play(&state), None);
        state.status = MediaPlaybackStatus::Playing;
        let resumed = main.begins_to_play(&state).expect("resuming is a new play");
        assert_ne!(first, resumed);

        state.track_uri = "spotify:track:two".to_string();
        assert!(main.begins_to_play(&state).is_some(), "another track is a new play");
    }

    #[test]
    fn updates_and_clears_now_playing_info_with_artwork() {
        let mut main = MainThreadState::new();
        let state = SystemMediaState {
            track_uri: "spotify:track:test".to_string(),
            title: "Midnight City".to_string(),
            artists: vec!["M83".to_string()],
            album: Some("Hurry Up, We're Dreaming".to_string()),
            cover_url: Some("https://i.scdn.co/image/test".to_string()),
            status: MediaPlaybackStatus::Playing,
            duration_ms: 243_000,
            position_ms: 15_000,
            position_timestamp_ms: now_ms(),
            playback_speed: 1.0,
            volume_percent: Some(70),
            shuffle: false,
            repeat_mode: RepeatMode::Off,
        };
        let art = MediaArtwork {
            url: "https://i.scdn.co/image/test".to_string(),
            bytes: include_bytes!("../../icons/32x32.png").to_vec(),
        };

        // Ensure artwork builds an MPMediaItemArtwork and its requestHandler returns a valid NSImage.
        let mp_art = main
            .artwork_for(&art)
            .expect("valid PNG decodes into MPMediaItemArtwork");
        let rendered = unsafe { mp_art.imageWithSize(CGSize::new(32.0, 32.0)) };
        assert!(rendered.is_some());

        apply_now_playing(&mut main, &state, Some(&art));
        unsafe {
            let center = MPNowPlayingInfoCenter::defaultCenter();
            assert_eq!(center.playbackState(), MPNowPlayingPlaybackState::Playing);
            let info = center
                .nowPlayingInfo()
                .expect("nowPlayingInfo should be populated");
            assert!(info.objectForKey(MPMediaItemPropertyTitle).is_some());
            assert!(info.objectForKey(MPMediaItemPropertyArtist).is_some());
            assert!(info.objectForKey(MPMediaItemPropertyAlbumTitle).is_some());
            assert!(info.objectForKey(MPMediaItemPropertyArtwork).is_some());
        }

        main.clear_now_playing();
        unsafe {
            let center = MPNowPlayingInfoCenter::defaultCenter();
            assert_eq!(center.playbackState(), MPNowPlayingPlaybackState::Stopped);
            assert!(center.nowPlayingInfo().is_none());
        }
    }
}
