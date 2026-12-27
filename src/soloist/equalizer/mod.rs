//! One private audio route per owned Soloist child. Dropping it releases the
//! device even on early returns during pairing, updates or shutdown.
use super::{EqSettings, EqStatus, SoloistSettings};
use dsp::Processor;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

mod dsp;
mod limiter;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "linux")]
mod resample;

type SharedEq = Arc<Mutex<EqSettings>>;

#[derive(Default)]
struct State {
    stop: AtomicBool,
    playing: AtomicBool,
    failed: AtomicBool,
    routed: AtomicBool,
    #[cfg(target_os = "linux")]
    child: std::sync::atomic::AtomicU32,
    #[cfg(target_os = "linux")]
    volume: std::sync::atomic::AtomicU8,
}

impl State {
    fn fail(&self, reason: impl std::fmt::Display) {
        #[cfg(test)]
        eprintln!("Soloist equalizer: {reason}");
        log::warn!("Soloist equalizer: {reason}");
        self.failed.store(true, Ordering::Release);
    }
}

pub(super) struct AudioRoute {
    state: Arc<State>,
    eq: SharedEq,
    #[cfg(target_os = "linux")]
    sink: Option<String>,
    #[cfg(target_os = "linux")]
    requested: bool,
    #[cfg(target_os = "macos")]
    started: bool,
}

impl Drop for AudioRoute {
    fn drop(&mut self) {
        self.state.stop.store(true, Ordering::Release);
    }
}

impl AudioRoute {
    pub(super) async fn prepare(settings: &SoloistSettings, failed: bool) -> Self {
        let state = Arc::<State>::default();
        let eq = Arc::new(Mutex::new(settings.equalizer));
        #[cfg(target_os = "linux")]
        {
            state
                .volume
                .store(settings.initial_volume, Ordering::Relaxed);
            let requested = settings.equalizer.enabled && !settings.exclusive;
            let sink = if requested && !failed {
                linux::open(state.clone(), eq.clone(), settings.audio_device.clone()).await
            } else {
                None
            };
            Self {
                state,
                eq,
                sink,
                requested,
            }
        }
        #[cfg(target_os = "macos")]
        {
            let _ = failed;
            Self {
                state,
                eq,
                started: false,
            }
        }
    }

    pub(super) fn output(&self, command: &mut tokio::process::Command, settings: &SoloistSettings) {
        #[cfg(target_os = "linux")]
        if let Some(name) = &self.sink {
            linux::redirect(command, name);
            return;
        }
        if let Some(device) = &settings.audio_device {
            command.args(["--audio-device", device]);
        }
    }

    /// A Linux sink must exist before Soloist starts. Once attached, bypass
    /// stays in the same graph so comparing presets does not interrupt a song.
    pub(super) fn refresh(
        &mut self,
        pid: u32,
        settings: &SoloistSettings,
        playing: bool,
        volume: Option<u8>,
    ) -> (EqStatus, bool) {
        let enabled = settings.equalizer.enabled && !settings.exclusive;
        self.state.playing.store(playing, Ordering::Release);
        *self.eq.lock().unwrap_or_else(|e| e.into_inner()) = settings.equalizer;
        #[cfg(target_os = "linux")]
        {
            if self.sink.is_none() {
                return (
                    if self.requested && enabled {
                        EqStatus::Failed
                    } else {
                        EqStatus::Direct
                    },
                    false,
                );
            }
            self.state.child.store(pid, Ordering::Release);
            if let Some(level) = volume {
                self.state.volume.store(level.min(100), Ordering::Relaxed);
            }
            if self.state.failed.load(Ordering::Acquire) {
                return (EqStatus::Failed, true);
            }
        }
        #[cfg(target_os = "macos")]
        {
            let _ = volume;
            if !enabled {
                if self.started {
                    self.state.stop.store(true, Ordering::Release);
                    self.state = Arc::default();
                    self.started = false;
                }
                return (EqStatus::Direct, false);
            }
            if !self.started {
                macos::start(
                    pid,
                    settings.audio_device.clone(),
                    self.state.clone(),
                    self.eq.clone(),
                );
                self.started = true;
            }
            if self.state.failed.load(Ordering::Acquire) {
                return (EqStatus::Failed, false);
            }
        }
        let status = if self.state.routed.load(Ordering::Acquire) {
            EqStatus::Routed
        } else {
            EqStatus::Waiting
        };
        (status, false)
    }
}

#[cfg(target_os = "macos")]
pub(super) fn available() -> bool {
    macos::available()
}
