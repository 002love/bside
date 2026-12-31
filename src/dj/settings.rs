//! Who the DJ is and how much it talks.
//!
//! Both are kept by Spotify, which does not say what the account has picked. So bside remembers it,
//! and listens to the DJ: somebody may have picked another voice on the phone.

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::time::Instant;

use super::{DjHub, DjView, Kept, now_ms};
use crate::library::LibraryError;
use crate::spotify::{DjNow, DjTalks, DjVoices};

/// Followed by the account.
pub(super) const SETTINGS_KEY: &str = "dj_settings:";
/// Spotify may still answer or speak as before when something was just picked.
const SETTLES_MS: i64 = 30_000;
/// As long as Spotify wants the list to be kept.
const VOICES_LAST: Duration = Duration::from_secs(60 * 60);
const NO_SUCH_VOICE: LibraryError = LibraryError::InvalidInput("This voice is no longer there");

/// What is known about the account.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Settings {
    /// The name, as the DJ has it while it speaks.
    pub voice: Option<String>,
    voice_picked_at_ms: Option<i64>,
    /// What the DJ has said for this one was spoken before the voice was picked.
    old_mix: Option<String>,
    pub talks: Option<DjTalks>,
    talks_picked_at_ms: Option<i64>,
}

fn is_settling(picked_at_ms: Option<i64>, now_ms: i64) -> bool {
    picked_at_ms.is_some_and(|picked| (picked..picked + SETTLES_MS).contains(&now_ms))
}

impl Settings {
    fn pick_voice(&mut self, name: String, mix: Option<String>, now_ms: i64) {
        self.voice = Some(name);
        self.voice_picked_at_ms = Some(now_ms);
        self.old_mix = mix;
    }

    fn hear(&mut self, voice: &str, mix: &str, now_ms: i64) {
        if is_settling(self.voice_picked_at_ms, now_ms) {
            self.old_mix = Some(mix.to_string());
        } else if self.old_mix.as_deref() != Some(mix) && self.voice.as_deref() != Some(voice) {
            self.voice = Some(voice.to_string());
        }
    }

    /// `asked_at_ms` is when Spotify was asked: something may have been picked since.
    fn learn_talks(&mut self, talks: DjTalks, asked_at_ms: i64) {
        let is_newer = self.talks_picked_at_ms.is_some_and(|picked| picked > asked_at_ms);
        if !is_newer && !is_settling(self.talks_picked_at_ms, asked_at_ms) {
            self.talks = Some(talks);
        }
    }
}

impl DjHub {
    /// Everybody the DJ can be. Also looks how much it talks, which takes longer: that comes as a
    /// change of the view.
    pub async fn voices(self: &Arc<Self>) -> Result<Vec<DjVoices>, LibraryError> {
        let hub = Arc::clone(self);
        tokio::spawn(async move { hub.look_how_it_talks().await });
        self.known_voices().await
    }

    async fn known_voices(&self) -> Result<Vec<DjVoices>, LibraryError> {
        let known = self.with_kept(|kept| Ok(kept.voices.clone())).await?;
        if let Some((read_at, voices)) = known
            && read_at.elapsed() < VOICES_LAST
        {
            return Ok(voices);
        }
        let voices = self.source.voices().await?;
        if let Some(kept) = self.kept.lock().await.as_mut() {
            kept.voices = Some((Instant::now(), voices.clone()));
        }
        Ok(voices)
    }

    pub async fn pick_voice(&self, id: &str) -> Result<DjView, LibraryError> {
        // What is picked last has to arrive last.
        let _picking = self.picking.lock().await;
        let voices = self.known_voices().await?;
        let voice = voices.into_iter().flat_map(|group| group.voices).find(|voice| voice.id == id);
        let voice = voice.ok_or(NO_SUCH_VOICE)?;
        self.source.save_voice(&voice.id).await?;
        let mix = self.source.player().await.dj.map(|dj| dj.mix);
        self.change_settings(|settings| settings.pick_voice(voice.name, mix, now_ms())).await
    }

    pub async fn pick_talks(&self, talks: DjTalks) -> Result<DjView, LibraryError> {
        let _picking = self.picking.lock().await;
        self.source.save_talks(talks).await?;
        self.change_settings(|settings| {
            settings.talks = Some(talks);
            settings.talks_picked_at_ms = Some(now_ms());
        })
        .await
    }

    async fn look_how_it_talks(&self) {
        let asked_at_ms = now_ms();
        let Some(talks) = self.source.talks().await else { return };
        let learned = self.change_settings(|settings| settings.learn_talks(talks, asked_at_ms)).await;
        if let Err(err) = learned {
            log::warn!("Could not keep how much the DJ talks: {err}");
        }
    }

    /// Notices a voice that was picked elsewhere.
    pub(super) async fn hear_voice(&self, dj: &DjNow) {
        let Some(voice) = &dj.voice else { return };
        let heard = self.change_settings(|settings| settings.hear(voice, &dj.mix, now_ms())).await;
        if let Err(err) = heard
            && err != LibraryError::NotConnected
        {
            log::warn!("Could not keep the voice of the DJ: {err}");
        }
    }

    /// Pages only hear of it if something is different.
    async fn change_settings(
        &self,
        change: impl FnOnce(&mut Settings),
    ) -> Result<DjView, LibraryError> {
        let mut guard = self.kept.lock().await;
        let kept = self.load(&mut guard).await?;
        let before = kept.settings.clone();
        change(&mut kept.settings);
        if kept.settings == before {
            return Ok(self.show(kept));
        }
        let view = self.tell_pages(kept);
        let Kept { account, settings, .. } = kept;
        let (key, settings) = (format!("{SETTINGS_KEY}{account}"), settings.clone());
        self.write(move |db| db.set_setting_json(&key, &settings)).await?;
        Ok(view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_from_before_do_not_change_the_voice_back() {
        let mut settings = Settings::default();
        settings.hear("Casey", "one", 0);
        assert_eq!(settings.voice.as_deref(), Some("Casey"));

        settings.pick_voice("Nell".to_string(), Some("one".to_string()), 1_000);
        settings.hear("Casey", "one", 2_000);
        settings.hear("Casey", "one", 1_000 + 2 * SETTLES_MS);
        assert_eq!(settings.voice.as_deref(), Some("Nell"));
        settings.hear("Nell", "two", 2_000 + 2 * SETTLES_MS);
        // Picked on the phone.
        settings.hear("Ben", "three", 3_000 + 2 * SETTLES_MS);
        assert_eq!(settings.voice.as_deref(), Some("Ben"));

        // This one had begun to get ready before.
        settings.pick_voice("Lane".to_string(), None, 200_000);
        settings.hear("Ben", "four", 205_000);
        settings.hear("Ben", "four", 200_000 + 2 * SETTLES_MS);
        assert_eq!(settings.voice.as_deref(), Some("Lane"));
    }

    #[test]
    fn an_old_answer_does_not_change_how_much_it_talks() {
        let mut settings = Settings::default();
        settings.learn_talks(DjTalks::EverySet, 0);
        assert_eq!(settings.talks, Some(DjTalks::EverySet));
        settings.talks = Some(DjTalks::WhenAsked);
        settings.talks_picked_at_ms = Some(10_000);
        for asked_at_ms in [9_000, 10_000, 12_000] {
            settings.learn_talks(DjTalks::EverySet, asked_at_ms);
            assert_eq!(settings.talks, Some(DjTalks::WhenAsked));
        }
        settings.learn_talks(DjTalks::EverySet, 10_000 + SETTLES_MS);
        assert_eq!(settings.talks, Some(DjTalks::EverySet));
    }
}
