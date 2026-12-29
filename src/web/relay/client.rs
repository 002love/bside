//! Sends the owner's cards to a relay while bside runs.
//!
//! One task owns everything the relay is told: it registers a slot when the owner turns the relay
//! on, sends what changed, and deletes the slot when the owner turns it off. A deletion that could
//! not be delivered is remembered in the database and tried again, also after a restart.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use chrono::Utc;
use futures_util::stream::{self, StreamExt};
use reqwest::redirect::Policy;
use reqwest::{RequestBuilder, Response, StatusCode};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::time::Instant;
use url::{Host, Url};

use crate::db::Database;
use crate::web::api::query::run_db;
use crate::web::embed::palette::Swatch;
use crate::web::embed::svg::{EmbedTheme, NowPlayingState};
use crate::web::embed::{
    artist_palette, build_now_playing_card, resolve_own_user_uri, small_spotify_cover,
};
use crate::web::router::AppState;

use super::server::{Registered, SLOT_BLOCKED, UNKNOWN_SLOT};
use super::store::{WriteSecret, is_badge_id};
use super::wire::{Activity, NowPlaying, PlayState, StateUpdate, Stats};
use super::{CARDS_API_PATH, CARDS_PATH, read_capped};

/// The relay everyone uses unless they enter another one. It ends up in READMEs, so it has to keep
/// answering at this address.
pub const DEFAULT_RELAY_URL: &str = "https://bside.dentry.rocks";

/// `app_settings` key holding the slots this bside registered.
const SLOTS_KEY: &str = "relay_slots";

/// A little more than the relay insists on.
const UPDATE_GAP: Duration = Duration::from_secs(15);
const STATS_EVERY: Duration = Duration::from_secs(15 * 60);
/// The relay stops believing in a playing track it has not heard about for twice as long.
const REPEAT_PLAYING_AFTER: Duration = Duration::from_secs(5 * 60);
/// Keeps the slot of someone who does not listen for a month from expiring.
const REPEAT_ANYTHING_AFTER: Duration = Duration::from_secs(12 * 60 * 60);
const ACCOUNT_CHECK_EVERY: Duration = Duration::from_secs(15);
const RETRY_DELETING_AFTER: Duration = Duration::from_secs(5 * 60);
const MAX_BACKOFF: Duration = Duration::from_secs(15 * 60);
/// A seek or a repeat moves the track by more than this, jitter by less.
const POSITION_TOLERANCE_MS: i64 = 5_000;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);
/// How long saving the settings waits for the relay to answer.
const SETTLE_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_ANSWER_BYTES: usize = 4 * 1024;

/// Cleans up a relay address. The write secret travels with every request, so it has to be
/// `https`, except on this very computer.
pub fn relay_base_url(raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;
    let is_local = match url.host()? {
        Host::Domain(name) => name == "localhost",
        Host::Ipv4(ip) => ip.is_loopback(),
        Host::Ipv6(ip) => ip.is_loopback(),
    };
    let accepted = (url.scheme() == "https" || (url.scheme() == "http" && is_local))
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    accepted.then(|| url.as_str().trim_end_matches('/').to_string())
}

/// What the settings page shows about the relay.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct RelayStatus {
    /// Start of the card addresses, while there is a slot.
    pub card_base_url: Option<String>,
    pub last_update_ms: Option<i64>,
    pub error: Option<String>,
    /// The relay setting this is the result of; `None` before the task has looked at it.
    #[serde(skip)]
    settled: Option<Option<String>>,
}

/// Connects the settings API with the tasks that talk to the relay.
#[derive(Default)]
pub struct RelayLink {
    status: watch::Sender<RelayStatus>,
    wakes: watch::Sender<()>,
}

impl RelayLink {
    pub fn subscribe_status(&self) -> watch::Receiver<RelayStatus> {
        self.status.subscribe()
    }

    pub fn status(&self) -> RelayStatus {
        self.status.borrow().clone()
    }

    /// Tells the tasks that settings changed.
    pub fn wake(&self) {
        self.wakes.send_replace(());
    }

    pub fn subscribe_wakes(&self) -> watch::Receiver<()> {
        self.wakes.subscribe()
    }

    /// Waits until the task has acted on the relay setting `wanted`, successfully or not.
    pub async fn settle(&self, wanted: Option<String>) {
        let mut status = self.status.subscribe();
        if status.borrow().settled.is_none() {
            return;
        }
        let settled = status.wait_for(|s| s.settled.as_ref() == Some(&wanted));
        let _ = tokio::time::timeout(SETTLE_TIMEOUT, settled).await;
    }
}

/// A slot this bside registered. It is kept after the slot was deleted, because the secret brings
/// the same card address back.
#[derive(Clone, Serialize, Deserialize)]
struct OwnSlot {
    relay_url: String,
    badge_id: String,
    write_secret: String,
    /// Whether the relay may still have it.
    online: bool,
}

/// What the relay currently has, as far as we know.
#[derive(Default)]
struct Sent {
    now: Option<(Option<NowPlaying>, Instant)>,
    stats: Option<Option<Stats>>,
    stats_checked: Option<Instant>,
}

/// Why something did not work.
struct Problem {
    message: String,
    retry_after: Option<Duration>,
    /// What the relay said about our slot, if it refused it.
    refusal: Option<Refusal>,
}

#[derive(Clone, Copy, PartialEq)]
enum Refusal {
    /// Never registered, expired or deleted.
    Unknown,
    /// Blocked by the operator, which also wiped it.
    Blocked,
}

impl Problem {
    fn new(message: impl Into<String>, retry_after: Option<Duration>) -> Self {
        Self {
            message: message.into(),
            retry_after,
            refusal: None,
        }
    }
}

/// The part of the relay's error answers that matters here.
#[derive(Deserialize)]
struct Refused {
    code: String,
}

enum Outcome {
    Updated,
    NothingNew,
    /// Nobody is signed in yet, so there is no owner whose cards to send.
    NoAccount,
}

struct Publisher {
    state: AppState,
    http: reqwest::Client,
    slots: Vec<OwnSlot>,
    /// The relay to publish to, `None` while the feature is off.
    target: Option<String>,
    sent: Sent,
    next_request: Option<Instant>,
    next_deletion: Option<Instant>,
    failures: u32,
    /// By cover address. Colours of a cover never change.
    palettes: HashMap<String, Vec<Swatch>>,
}

/// Runs until `shutdown`.
pub async fn publish(state: AppState, mut shutdown: watch::Receiver<bool>) {
    let mut wakes = state.embeds.relay().subscribe_wakes();
    let http = reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .user_agent(concat!("bside/", env!("CARGO_PKG_VERSION")))
        .build();
    let http = match http {
        Ok(http) => http,
        Err(err) => return eprintln!("[relay] cannot set up the relay client: {err}"),
    };
    let slots = run_db(Arc::clone(&state.db_path), |db| {
        db.get_setting_json::<Vec<OwnSlot>>(SLOTS_KEY)
    })
    .await;
    let mut player = state.player.subscribe();
    let mut publisher = Publisher {
        state,
        http,
        slots: slots.ok().flatten().unwrap_or_default(),
        target: None,
        sent: Sent::default(),
        next_request: None,
        next_deletion: None,
        failures: 0,
        palettes: HashMap::new(),
    };
    loop {
        let wait = publisher.step().await;
        let is_on = publisher.target.is_some();
        tokio::select! {
            _ = shutdown.changed() => return,
            _ = wakes.changed() => {}
            _ = player.recv(), if is_on => {}
            () = tokio::time::sleep(wait) => {}
        }
    }
}

impl Publisher {
    /// Does whatever is due and says when to look again at the latest.
    async fn step(&mut self) -> Duration {
        let wanted = self.state.embeds.wanted_relay();
        if wanted != self.target {
            self.target = wanted.clone();
            self.sent = Sent::default();
            self.next_request = None;
            self.next_deletion = None;
            self.failures = 0;
        }

        let undeleted = self.leave_other_relays().await;
        let Some(url) = wanted else {
            self.report(None, undeleted);
            return RETRY_DELETING_AFTER;
        };
        if let Some(wait) = self.next_request.map(|at| at - Instant::now())
            && !wait.is_zero()
        {
            return wait;
        }

        let (wait, gap, error) = match self.publish_to(&url).await {
            Ok(outcome) => {
                self.failures = 0;
                match outcome {
                    Outcome::Updated => (REPEAT_PLAYING_AFTER, Some(UPDATE_GAP), None),
                    Outcome::NothingNew => (REPEAT_PLAYING_AFTER, None, None),
                    Outcome::NoAccount => (ACCOUNT_CHECK_EVERY, None, None),
                }
            }
            Err(problem) => {
                self.failures += 1;
                let backoff = Duration::from_secs(15) * 2u32.pow(self.failures.min(7) - 1);
                let wait = problem.retry_after.unwrap_or(backoff.min(MAX_BACKOFF));
                (wait, Some(wait), Some(problem.message))
            }
        };
        self.next_request = gap.map(|gap| Instant::now() + gap);
        let updated = matches!(gap, Some(UPDATE_GAP)) && error.is_none();
        self.report(updated.then(|| Utc::now().timestamp_millis()), error);
        wait
    }

    fn report(&self, updated_ms: Option<i64>, error: Option<String>) {
        let card_base_url = self
            .online_slot(self.target.as_deref())
            .map(|slot| format!("{}{CARDS_PATH}/{}", slot.relay_url, slot.badge_id));
        self.state.embeds.relay().status.send_modify(|status| {
            status.last_update_ms = match &card_base_url {
                Some(_) => updated_ms.or(status.last_update_ms),
                None => None,
            };
            status.card_base_url = card_base_url;
            status.error = error;
            status.settled = Some(self.target.clone());
        });
    }

    fn online_slot(&self, relay_url: Option<&str>) -> Option<&OwnSlot> {
        self.slots
            .iter()
            .find(|slot| slot.online && Some(slot.relay_url.as_str()) == relay_url)
    }

    /// Deletes our slots everywhere but on the target. Returns what to tell the owner if one is
    /// still there.
    async fn leave_other_relays(&mut self) -> Option<String> {
        let is_left = |slot: &OwnSlot| slot.online && Some(&slot.relay_url) != self.target.as_ref();
        if !self.slots.iter().any(is_left) {
            return None;
        }
        if self.next_deletion.is_none_or(|at| at <= Instant::now()) {
            let left: Vec<OwnSlot> = self.slots.iter().filter(|s| is_left(s)).cloned().collect();
            for slot in left {
                let request = self
                    .http
                    .delete(format!("{}{CARDS_API_PATH}/slot", slot.relay_url))
                    .bearer_auth(&slot.write_secret);
                match send(request).await {
                    // Either refusal means that nothing of ours is left there.
                    Err(problem) if problem.refusal.is_none() => {}
                    _ => self.set_online(&slot.badge_id, false).await,
                }
            }
            self.next_deletion = Some(Instant::now() + RETRY_DELETING_AFTER);
        }
        self.slots
            .iter()
            .find(|slot| slot.online && Some(&slot.relay_url) != self.target.as_ref())
            .map(|slot| {
                format!(
                    "Your cards may still be on {}: it did not confirm deleting them. bside keeps trying.",
                    slot.relay_url
                )
            })
    }

    async fn publish_to(&mut self, relay_url: &str) -> Result<Outcome, Problem> {
        let slot = match self.online_slot(Some(relay_url)) {
            Some(slot) => slot.clone(),
            None => self.register(relay_url).await?,
        };
        let Some(owner) = resolve_own_user_uri(&self.state).await else {
            return Ok(Outcome::NoAccount);
        };
        let settings = self.state.embeds.settings();
        let mut update = StateUpdate::default();

        let now = match settings.show_now_playing {
            true => Some(self.now_playing().await),
            false => None,
        };
        let is_known = self
            .sent
            .now
            .as_ref()
            .is_some_and(|(sent, at)| still_shows(sent, &now, at.elapsed()));
        if !is_known {
            update.now = Some(now);
        }

        let was_shown = self.sent.stats.as_ref().is_some_and(Option::is_some);
        let is_due = self
            .sent
            .stats_checked
            .is_none_or(|at| at.elapsed() >= STATS_EVERY);
        if is_due || was_shown != settings.show_stats {
            let stats = match settings.show_stats {
                true => self.stats(owner, &update.now).await,
                false => Ok(None),
            };
            self.sent.stats_checked = Some(Instant::now());
            match stats {
                Ok(stats) if self.sent.stats.as_ref() != Some(&stats) => {
                    update.stats = Some(stats);
                }
                Ok(_) => {}
                Err(err) => eprintln!("[relay] cannot count your plays: {err:#}"),
            }
        }

        if update == StateUpdate::default() {
            return Ok(Outcome::NothingNew);
        }
        let request = self
            .http
            .put(format!("{relay_url}{CARDS_API_PATH}/state"))
            .bearer_auth(&slot.write_secret)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(serde_json::to_vec(&update).unwrap_or_default());
        if let Err(problem) = send(request).await {
            if problem.refusal == Some(Refusal::Unknown) {
                // Expired while bside was off. The next attempt brings it back.
                self.set_online(&slot.badge_id, false).await;
            }
            self.sent = Sent::default();
            return Err(problem);
        }
        if let Some(now) = update.now {
            self.sent.now = Some((now, Instant::now()));
        }
        if let Some(stats) = update.stats {
            self.sent.stats = Some(stats);
        }
        Ok(Outcome::Updated)
    }

    async fn register(&mut self, relay_url: &str) -> Result<OwnSlot, Problem> {
        let mut request = self.http.post(format!("{relay_url}{CARDS_API_PATH}/slot"));
        if let Some(former) = self.slots.iter().find(|s| s.relay_url == relay_url) {
            request = request.bearer_auth(&former.write_secret);
        }
        let response = send(request).await?;
        let slot = read_capped(response, MAX_ANSWER_BYTES)
            .await
            .and_then(|body| serde_json::from_slice::<Registered>(&body).ok())
            // The badge id goes into the README snippet, so it must be nothing but an id.
            .filter(|r| is_badge_id(&r.badge_id) && WriteSecret::parse(&r.write_secret).is_some())
            .map(|r| OwnSlot {
                relay_url: relay_url.to_string(),
                badge_id: r.badge_id,
                write_secret: r.write_secret,
                online: true,
            })
            .ok_or_else(|| {
                Problem::new("This address does not answer like a bside relay.", None)
            })?;
        self.slots.retain(|s| s.relay_url != relay_url);
        self.slots.push(slot.clone());
        self.save_slots().await;
        self.sent = Sent::default();
        Ok(slot)
    }

    async fn set_online(&mut self, badge_id: &str, online: bool) {
        for slot in &mut self.slots {
            if slot.badge_id == badge_id {
                slot.online = online;
            }
        }
        self.save_slots().await;
    }

    async fn save_slots(&self) {
        let slots = self.slots.clone();
        let saved = run_db(Arc::clone(&self.state.db_path), move |db| {
            db.set_setting_json(SLOTS_KEY, &slots)
        })
        .await;
        if saved.is_err() {
            eprintln!("[relay] cannot save the relay slot");
        }
    }

    async fn now_playing(&self) -> NowPlaying {
        let now_ms = Utc::now().timestamp_millis();
        let snap = self.state.player.snapshot().await;
        let mut card =
            build_now_playing_card(&self.state, &snap, now_ms, EmbedTheme::default(), None).await;
        card.cover_url = card.cover_url.map(|url| small_spotify_cover(&url));
        let since_ms = match snap.position_timestamp_ms {
            0 => 0,
            at => (now_ms - at).max(0),
        };
        // After a lost connection the player may be stuck on a track that is long over.
        let over_ms = snap.position_ms + since_ms - card.duration_ms;
        if card.state == NowPlayingState::Playing && card.duration_ms > 0 && over_ms > 30_000 {
            card.state = NowPlayingState::LastPlayed {
                age_secs: over_ms / 1_000,
            };
        }
        NowPlaying::from_card(&card, since_ms / 1_000)
    }

    /// Only ever the owner's plays: the archive also holds everyone they follow.
    async fn stats(
        &mut self,
        owner: String,
        now: &Option<Option<NowPlaying>>,
    ) -> Result<Option<Stats>> {
        let activity = run_db(Arc::clone(&self.state.db_path), move |db| {
            own_activity(db, &owner)
        })
        .await
        .map_err(|(_, err)| anyhow::anyhow!("{}", err.0.error))?;

        let artists = activity.named_artists();
        let embeds = &self.state.embeds;
        let unknown: Vec<(String, String)> = artists
            .iter()
            .filter_map(|artist| Some((artist.cover_url.clone()?, artist.name.clone())))
            .filter(|(url, _)| !self.palettes.contains_key(url))
            .collect();
        let loaded: Vec<(String, Vec<Swatch>)> = stream::iter(unknown)
            .map(|(url, name)| {
                let embeds = Arc::clone(embeds);
                async move {
                    let palette = artist_palette(&embeds, &name, Some(&url)).await;
                    (url, palette)
                }
            })
            .buffer_unordered(4)
            .collect()
            .await;
        // Covers of artists that are no longer named are not needed.
        self.palettes
            .retain(|url, _| artists.iter().any(|a| a.cover_url.as_ref() == Some(url)));
        self.palettes.extend(loaded);

        let mut palettes = Vec::with_capacity(artists.len());
        for artist in &artists {
            let known = artist.cover_url.as_ref().and_then(|u| self.palettes.get(u));
            palettes.push(match known {
                Some(palette) => palette.clone(),
                None => artist_palette(embeds, &artist.name, None).await,
            });
        }
        Ok(activity.fit(&palettes, now))
    }
}

fn own_activity(db: &Database, owner: &str) -> Result<Activity> {
    let [week, month, quarter_weeks, quarter_days] = Activity::WINDOWS
        .map(|(days, bucket_days)| db.query_listen_activity(Some(owner), days, bucket_days));
    Ok(Activity {
        week: week?,
        month: month?,
        quarter_weeks: quarter_weeks?,
        quarter_days: quarter_days?,
    })
}

/// Whether a relay that was sent `sent` some time ago still draws the right card.
fn still_shows(sent: &Option<NowPlaying>, now: &Option<NowPlaying>, ago: Duration) -> bool {
    let (sent, now) = match (sent, now) {
        (Some(sent), Some(now)) => (sent, now),
        (None, None) => return true,
        _ => return false,
    };
    let ago_ms = ago.as_millis() as i64;
    let is_same_track = (sent.state, &sent.uri, &sent.track, &sent.artist)
        == (now.state, &now.uri, &now.track, &now.artist)
        && (sent.duration_ms, &sent.cover, &sent.palette)
            == (now.duration_ms, &now.cover, &now.palette);
    is_same_track
        && ago < REPEAT_ANYTHING_AFTER
        && match now.state {
            PlayState::Playing => {
                let expected_ms = sent.position_ms + ago_ms;
                let expected_ms = match now.duration_ms {
                    0 => expected_ms,
                    duration_ms => expected_ms.min(duration_ms),
                };
                (expected_ms - now.position_ms).abs() <= POSITION_TOLERANCE_MS
                    && ago < REPEAT_PLAYING_AFTER
            }
            PlayState::Paused => {
                (sent.position_ms - now.position_ms).abs() <= POSITION_TOLERANCE_MS
            }
            PlayState::Stopped => (sent.age_secs + ago_ms / 1_000 - now.age_secs).abs() <= 60,
            PlayState::Idle => true,
        }
}

async fn send(request: RequestBuilder) -> Result<Response, Problem> {
    let response = request.send().await.map_err(|err| {
        let reason = if err.is_timeout() {
            "The relay takes too long to answer."
        } else {
            "The relay cannot be reached."
        };
        Problem::new(reason, None)
    })?;
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok()?.parse().ok())
        .map(|secs: u64| Duration::from_secs(secs.clamp(1, 60 * 60)));
    // A proxy in front of the relay can refuse a request too, so the status alone says little.
    let code = read_capped(response, MAX_ANSWER_BYTES)
        .await
        .and_then(|body| serde_json::from_slice::<Refused>(&body).ok())
        .map(|refused| refused.code);
    Err(match (status, code.as_deref()) {
        (_, Some(UNKNOWN_SLOT)) => Problem {
            message: "The relay no longer has your cards. bside is bringing them back.".into(),
            retry_after: Some(Duration::from_secs(1)),
            refusal: Some(Refusal::Unknown),
        },
        (_, Some(SLOT_BLOCKED)) => Problem {
            message: "The operator of this relay blocked your cards.".into(),
            retry_after: Some(Duration::from_secs(60 * 60)),
            refusal: Some(Refusal::Blocked),
        },
        (StatusCode::TOO_MANY_REQUESTS, _) => {
            let wait = retry_after.unwrap_or(UPDATE_GAP);
            let minutes = wait.as_secs().div_ceil(60);
            Problem::new(
                format!("The relay asks for patience. bside tries again in {minutes} min."),
                Some(wait),
            )
        }
        (StatusCode::SERVICE_UNAVAILABLE, _) => {
            Problem::new("The relay has no free place right now.", None)
        }
        _ => Problem::new(
            format!("The relay answered with an error ({status})."),
            None,
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_relay_address_must_keep_the_secret_private() {
        let ok = |raw| relay_base_url(raw);
        assert_eq!(
            ok(" https://cards.example.com/ ").as_deref(),
            Some("https://cards.example.com")
        );
        assert_eq!(
            ok("https://example.com/bside/").as_deref(),
            Some("https://example.com/bside")
        );
        assert_eq!(
            ok("http://127.0.0.1:8790").as_deref(),
            Some("http://127.0.0.1:8790")
        );
        for bad in [
            "http://cards.example.com",
            "http://192.168.1.5:8790",
            "https://user:pass@cards.example.com",
            "https://cards.example.com/?a=1",
            "cards.example.com",
            "javascript:alert(1)",
            "",
        ] {
            assert_eq!(ok(bad), None, "{bad}");
        }
    }

    #[test]
    fn repeats_and_seeks_are_news_but_playing_on_is_not() {
        let playing = |position_ms| {
            Some(NowPlaying {
                state: PlayState::Playing,
                track: "Song".into(),
                duration_ms: 200_000,
                position_ms,
                ..Default::default()
            })
        };
        let minute = Duration::from_secs(60);
        let sent = playing(100_000);
        assert!(still_shows(&sent, &playing(161_000), minute));
        assert!(!still_shows(&sent, &playing(20_000), minute), "seek");
        assert!(
            !still_shows(&sent, &playing(1_000), 2 * minute),
            "the track started over"
        );
        let mut paused = playing(161_000);
        paused.as_mut().unwrap().state = PlayState::Paused;
        assert!(!still_shows(&sent, &paused, minute));
        assert!(still_shows(&paused, &paused, 60 * minute));
        assert!(!still_shows(&sent, &None, minute));
        // The same song from another album looks alike and opens something else.
        let mut reissue = playing(161_000);
        reissue.as_mut().unwrap().uri = Some("spotify:track:4uLU6hMCjMI75M1A2tKUQC".into());
        assert!(!still_shows(&sent, &reissue, minute));
    }
}
