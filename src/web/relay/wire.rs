//! What a bside sends to the relay.
//!
//! The relay offers every card the builder does: three periods, three metrics, two layouts and a
//! compact size. Raw activity for that (90 days × every artist × three metrics) does not fit into
//! [`MAX_BODY_BYTES`], so bside sends what the cards show instead: for each metric and period the
//! artists the card names and a row of numbers per day or week. That is a fixed amount of numbers
//! however much someone listens, and packed as text a typical state takes 3 to 4 KB.

use std::fmt::Write as _;

use chrono::{Datelike, Duration, NaiveDate};
use serde::{Deserialize, Deserializer, Serialize};

use crate::db::ListenActivity;
use crate::web::embed::link::has_spotify_page;
use crate::web::embed::palette::{Swatch, accent_from_seed};
use crate::web::embed::stats::{
    NO_PLAYS_NOTICE, StatsArtist, StatsBucket, StatsCard, StatsMetric, StatsView,
};
use crate::web::embed::svg::{NowPlayingCard, NowPlayingState};

use super::covers::{DrawnCover, spotify_cover_url};

pub const MAX_BODY_BYTES: usize = 8 * 1024;

const MAX_TEXT_CHARS: usize = 120;
const MAX_TRACK_MS: i64 = 24 * 60 * 60 * 1_000;
const MAX_AGE_SECS: i64 = 10 * 365 * 24 * 60 * 60;
const MAX_SWATCHES: usize = 6;
/// Artists a card names at most.
const MAX_NAMED: usize = 6;
/// Three metrics with four tables each, and no artist in common.
const MAX_ARTISTS: usize = 3 * 4 * MAX_NAMED;
const MINUTE_MS: i64 = 60_000;

/// Time for the next track to arrive before a finished one counts as the last played.
const NEXT_TRACK_GRACE_MS: i64 = 30_000;
/// How long "playing" is believed without news, for podcasts that would go on for hours after the
/// laptop was closed. bside repeats itself more often than that.
const PLAYING_TRUST_MS: i64 = 11 * MINUTE_MS;
/// A track paused for longer than this is one that was played.
const PAUSED_FOR_SECS: i64 = 10 * 60;

/// Body of `PUT /api/v1/cards/state`. A missing section keeps what the relay has, `null` takes the
/// card down. Stats change slowly, so most updates carry only `now`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct StateUpdate {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub now: Option<Option<NowPlaying>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub stats: Option<Option<Stats>>,
}

/// Tells `null` from a missing field.
fn present<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

impl StateUpdate {
    /// Parses and checks a request body. Long names are cut and numbers bounded; anything that
    /// bside would never send is an error.
    pub fn parse(body: &[u8]) -> Result<Self, String> {
        let update: Self = serde_json::from_slice(body).map_err(|err| err.to_string())?;
        Ok(Self {
            now: match update.now {
                Some(Some(now)) => Some(Some(now.checked()?)),
                other => other,
            },
            stats: match update.stats {
                Some(Some(stats)) => Some(Some(stats.checked()?)),
                other => other,
            },
        })
    }
}

// --- Now playing -------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlayState {
    Playing,
    Paused,
    /// Over; this is the last thing that was played.
    Stopped,
    /// Nothing was ever played.
    #[default]
    Idle,
}

/// Times are relative to the moment the relay receives this, so nobody's clock has to be right.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct NowPlaying {
    pub state: PlayState,
    /// Seconds since it was paused or stopped.
    pub age_secs: i64,
    /// What a click opens, for tracks and episodes that are on Spotify.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
    pub track: String,
    pub artist: String,
    pub position_ms: i64,
    pub duration_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    /// See [`pack_palette`].
    pub palette: String,
}

impl NowPlaying {
    pub fn from_card(card: &NowPlayingCard, paused_secs: i64) -> Self {
        let (state, age_secs) = match card.state {
            NowPlayingState::Playing => (PlayState::Playing, 0),
            NowPlayingState::Paused => (PlayState::Paused, paused_secs),
            NowPlayingState::LastPlayed { age_secs } => (PlayState::Stopped, age_secs),
            NowPlayingState::Idle => return Self::default(),
        };
        Self {
            state,
            age_secs,
            uri: card.track_uri.clone().filter(|uri| has_spotify_page(uri)),
            track: cut(&card.track_name, MAX_TEXT_CHARS),
            artist: cut(&card.artist_name, MAX_TEXT_CHARS),
            position_ms: card.position_ms,
            duration_ms: card.duration_ms,
            cover: card
                .cover_url
                .as_deref()
                .and_then(spotify_cover_url)
                .map(Into::into),
            palette: pack_palette(&card.palette, MAX_SWATCHES),
        }
    }

    fn checked(self) -> Result<Self, String> {
        unpack_palette(&self.palette).ok_or("palette is not a list of colours")?;
        if self.uri.as_deref().is_some_and(|uri| !has_spotify_page(uri)) {
            return Err("uri is not a track or an episode on Spotify".into());
        }
        let cover = match self.cover {
            Some(url) => {
                Some(spotify_cover_url(&url).ok_or("cover is not on Spotify's image hosts")?)
            }
            None => None,
        };
        let duration_ms = self.duration_ms.clamp(0, MAX_TRACK_MS);
        Ok(Self {
            state: self.state,
            age_secs: self.age_secs.clamp(0, MAX_AGE_SECS),
            uri: self.uri,
            track: cut(&self.track, MAX_TEXT_CHARS),
            artist: cut(&self.artist, MAX_TEXT_CHARS),
            position_ms: self.position_ms.clamp(0, MAX_TRACK_MS),
            duration_ms,
            cover: cover.map(Into::into),
            palette: self.palette,
        })
    }

    /// The card `elapsed_ms` after this was received.
    pub fn card(&self, elapsed_ms: i64, cover: Option<&DrawnCover>) -> NowPlayingCard {
        let elapsed_ms = elapsed_ms.max(0);
        let age_secs = self.age_secs + elapsed_ms / 1_000;
        let mut position_ms = self.position_ms;
        let state = match self.state {
            PlayState::Playing => {
                let left = match self.duration_ms {
                    0 => PLAYING_TRUST_MS,
                    duration => (duration - self.position_ms).clamp(0, PLAYING_TRUST_MS),
                };
                if elapsed_ms <= left + NEXT_TRACK_GRACE_MS {
                    position_ms += elapsed_ms;
                    NowPlayingState::Playing
                } else {
                    NowPlayingState::LastPlayed {
                        age_secs: (elapsed_ms - left) / 1_000,
                    }
                }
            }
            PlayState::Paused if age_secs < PAUSED_FOR_SECS => NowPlayingState::Paused,
            PlayState::Paused | PlayState::Stopped => NowPlayingState::LastPlayed { age_secs },
            PlayState::Idle => NowPlayingState::Idle,
        };
        NowPlayingCard {
            state,
            track_uri: self.uri.clone(),
            track_name: self.track.clone(),
            artist_name: self.artist.clone(),
            album_name: None,
            cover_url: self.cover.clone(),
            cover_data_uri: None,
            thumbnail_data_uri: cover.map(|c| c.thumbnail.clone()),
            knitted_cover: cover.map(|c| c.knitted.clone()),
            palette: unpack_palette(&self.palette).unwrap_or_default(),
            accent_hex: accent_from_seed(format!("{}\n{}", self.track, self.artist).as_bytes()),
            position_ms: position_ms.clamp(0, self.duration_ms),
            duration_ms: self.duration_ms,
        }
    }
}

// --- Stats -------------------------------------------------------------------------------------

/// Name and packed palette.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Artist(pub String, pub String);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Stats {
    /// Last day of every period, in the owner's time zone.
    pub end: NaiveDate,
    /// Everyone any of the cards names; the tables refer to them by index.
    pub artists: Vec<Artist>,
    pub plays: Tables,
    pub time: Tables,
    pub tracks: Tables,
}

/// All cards of one metric. A calendar and bars over a month show the same numbers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tables {
    /// 7 days.
    week: Table,
    /// 30 days.
    month: Table,
    /// 90 days, in weeks.
    quarter: Table,
    /// 90 days, with only the top artist of each: the calendar names other artists than the bars.
    tops: Table,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Table {
    /// Indexes into [`Stats::artists`], in legend order.
    #[serde(rename = "a")]
    artists: Vec<usize>,
    /// The total and a value per artist, then for each bucket a value per artist and one for
    /// everyone else. In [`Shape::Tops`]: the total, then for each day its leader and its value.
    /// Listening time is in minutes. See [`pack`].
    #[serde(rename = "n")]
    numbers: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Shape {
    Values,
    Tops,
}

impl Shape {
    fn numbers(self, artists: usize, buckets: usize) -> usize {
        match self {
            Self::Values => 1 + artists + buckets * (artists + 1),
            Self::Tops => 1 + 2 * buckets,
        }
    }
}

/// The owner's activity in every form the cards need.
pub struct Activity {
    pub week: ListenActivity,
    pub month: ListenActivity,
    pub quarter_weeks: ListenActivity,
    pub quarter_days: ListenActivity,
}

/// An artist as the cards see them, before their cover is known.
pub struct NamedArtist {
    pub name: String,
    pub cover_url: Option<String>,
}

const METRICS: [StatsMetric; 3] = [StatsMetric::Plays, StatsMetric::Time, StatsMetric::Tracks];

impl Activity {
    /// `(days, bucket_days)` of each field, in order.
    pub const WINDOWS: [(usize, usize); 4] = [(7, 1), (30, 1), (90, 7), (90, 1)];

    /// The biggest card of each kind; smaller ones show a part of it.
    fn cards(&self, metric: StatsMetric) -> [StatsCard; 4] {
        [
            StatsCard::new(&self.week, StatsView::Rows, metric),
            StatsCard::new(&self.month, StatsView::Tiles, metric),
            StatsCard::new(&self.quarter_weeks, StatsView::Columns, metric),
            StatsCard::new(&self.quarter_days, StatsView::Squares, metric),
        ]
    }

    /// Everyone the cards name, each once, with the cover from their longest period.
    pub fn named_artists(&self) -> Vec<NamedArtist> {
        let mut named: Vec<NamedArtist> = Vec::new();
        for card in METRICS
            .iter()
            .flat_map(|m| self.cards(*m).into_iter().rev())
        {
            for artist in card.artists {
                if !named.iter().any(|known| known.name == artist.name) {
                    named.push(NamedArtist {
                        name: artist.name,
                        cover_url: artist.cover_url,
                    });
                }
            }
        }
        named
    }

    /// `palettes` belong to [`Self::named_artists`]. Names are cut to `name_chars` and palettes
    /// to `swatches` colours.
    fn to_stats(&self, palettes: &[Vec<Swatch>], name_chars: usize, swatches: usize) -> Stats {
        let named = self.named_artists();
        let index = |name: &str| named.iter().position(|a| a.name == name).unwrap_or(0);
        let tables = |metric: StatsMetric| {
            let [week, month, quarter, tops] = self.cards(metric);
            Tables {
                week: Table::from_card(&week, Shape::Values, index),
                month: Table::from_card(&month, Shape::Values, index),
                quarter: Table::from_card(&quarter, Shape::Values, index),
                tops: Table::from_card(&tops, Shape::Tops, index),
            }
        };
        let [plays, time, tracks] = METRICS.map(tables);
        let (_, end) = self.week.bucket_dates(self.week.bucket_count() - 1);
        Stats {
            end,
            artists: named
                .iter()
                .enumerate()
                .map(|(i, artist)| {
                    let palette = palettes.get(i).map(Vec::as_slice).unwrap_or_default();
                    Artist(
                        cut(&artist.name, name_chars),
                        pack_palette(palette, swatches),
                    )
                })
                .collect(),
            plays,
            time,
            tracks,
        }
    }

    /// The stats in as much detail as fits into one update next to `now`. A card has room for some
    /// 20 characters of a name, so the first cut is invisible.
    pub fn fit(&self, palettes: &[Vec<Swatch>], now: &Option<Option<NowPlaying>>) -> Option<Stats> {
        [(40, MAX_SWATCHES), (28, 3), (16, 1)]
            .into_iter()
            .map(|(name_chars, swatches)| self.to_stats(palettes, name_chars, swatches))
            .find(|stats| {
                let update = StateUpdate {
                    now: now.clone(),
                    stats: Some(Some(stats.clone())),
                };
                serde_json::to_vec(&update).is_ok_and(|body| body.len() <= MAX_BODY_BYTES)
            })
    }
}

impl Table {
    fn from_card(card: &StatsCard, shape: Shape, index: impl Fn(&str) -> usize) -> Self {
        let unit = |value: i64| match card.metric {
            StatsMetric::Time => (value + MINUTE_MS / 2) / MINUTE_MS,
            StatsMetric::Plays | StatsMetric::Tracks => value,
        };
        let mut numbers = vec![unit(card.total)];
        if shape == Shape::Values {
            numbers.extend(card.artists.iter().map(|a| unit(a.value)));
        }
        for bucket in &card.buckets {
            match shape {
                Shape::Values => {
                    let named: Vec<i64> = bucket.values[..card.artists.len()]
                        .iter()
                        .map(|v| unit(*v))
                        .collect();
                    // The rest takes the rounding, so a day keeps its total.
                    let others = unit(bucket.total) - named.iter().sum::<i64>();
                    numbers.extend(named);
                    numbers.push(others.max(0));
                }
                Shape::Tops => {
                    numbers.push(bucket.leader.map_or(0, |slot| slot as i64 + 1));
                    numbers.push(unit(bucket.total));
                }
            }
        }
        Self {
            artists: card.artists.iter().map(|a| index(&a.name)).collect(),
            numbers: pack(&numbers),
        }
    }

    fn read(&self, shape: Shape, buckets: usize) -> Option<Vec<i64>> {
        let numbers = unpack(&self.numbers)?;
        (numbers.len() == shape.numbers(self.artists.len(), buckets)).then_some(numbers)
    }

    fn is_valid(&self, shape: Shape, (days, bucket_days): (usize, usize), artists: usize) -> bool {
        self.artists.len() <= MAX_NAMED
            && self.artists.iter().all(|&i| i < artists)
            && self.read(shape, days.div_ceil(bucket_days)).is_some()
    }
}

impl Stats {
    fn checked(mut self) -> Result<Self, String> {
        // Far enough from the calendar's ends for any arithmetic on it.
        if !(2000..=2999).contains(&self.end.year()) {
            return Err("end is not a date of our time".into());
        }
        if self.artists.len() > MAX_ARTISTS {
            return Err("too many artists".into());
        }
        for Artist(name, palette) in &mut self.artists {
            unpack_palette(palette).ok_or("palette is not a list of colours")?;
            *name = cut(name, MAX_TEXT_CHARS);
        }
        let artists = self.artists.len();
        for tables in [&self.plays, &self.time, &self.tracks] {
            let [week, month, quarter, tops] = Activity::WINDOWS;
            if !tables.week.is_valid(Shape::Values, week, artists)
                || !tables.month.is_valid(Shape::Values, month, artists)
                || !tables.quarter.is_valid(Shape::Values, quarter, artists)
                || !tables.tops.is_valid(Shape::Tops, tops, artists)
            {
                return Err("a stats table does not have the shape of its card".into());
            }
        }
        Ok(self)
    }

    /// The card for one of the builder's choices, uncoloured, and the palettes to colour it with.
    /// `today` is the date in UTC, up to a day away from the owner's.
    pub fn card(
        &self,
        days: usize,
        view: StatsView,
        metric: StatsMetric,
        today: NaiveDate,
    ) -> Option<(StatsCard, Vec<Vec<Swatch>>)> {
        let tables = match metric {
            StatsMetric::Plays => &self.plays,
            StatsMetric::Time => &self.time,
            StatsMetric::Tracks => &self.tracks,
        };
        let shape = match view {
            StatsView::Squares => Shape::Tops,
            _ => Shape::Values,
        };
        let (table, (days, bucket_days)) = match (shape, days) {
            (Shape::Tops, _) => (&tables.tops, Activity::WINDOWS[3]),
            (_, ..=7) => (&tables.week, Activity::WINDOWS[0]),
            (_, ..=30) => (&tables.month, Activity::WINDOWS[1]),
            _ => (&tables.quarter, Activity::WINDOWS[2]),
        };
        let period = ListenActivity::empty(self.end, days, bucket_days);
        let unit = if metric == StatsMetric::Time {
            MINUTE_MS
        } else {
            1
        };
        let mut numbers = table.read(shape, period.bucket_count())?.into_iter();
        let sent = table.artists.len();
        // The compact card names fewer artists than the table has.
        let named = sent.min(view.named_artists());

        let total = numbers.next()? * unit;
        let values: Vec<i64> = match shape {
            Shape::Values => numbers.by_ref().take(sent).map(|n| n * unit).collect(),
            Shape::Tops => vec![0; sent],
        };
        let mut buckets = Vec::with_capacity(period.bucket_count());
        for bucket in 0..period.bucket_count() {
            let (first, last) = period.bucket_dates(bucket);
            let (values, total, leader) = match shape {
                Shape::Values => {
                    let row = numbers.by_ref().take(sent + 1).map(|n| n * unit);
                    let mut row: Vec<i64> = row.collect();
                    let others = row.split_off(named).iter().sum();
                    row.push(others);
                    let total: i64 = row.iter().sum();
                    let leader = (0..row.len()).rev().max_by_key(|&slot| row[slot]);
                    (row, total, leader.filter(|_| total > 0))
                }
                Shape::Tops => {
                    let slot = usize::try_from(numbers.next()?).ok()?.checked_sub(1);
                    let total = numbers.next()? * unit;
                    (Vec::new(), total, slot.map(|s| s.min(named)))
                }
            };
            buckets.push(StatsBucket {
                first,
                last,
                total,
                values,
                leader,
            });
        }

        let days_on_top =
            |slot: usize| buckets.iter().filter(|b| b.leader == Some(slot)).count() as i64;
        let mut artists = Vec::with_capacity(named);
        let mut palettes = Vec::with_capacity(named);
        for (slot, value) in values.into_iter().take(named).enumerate() {
            let Artist(name, palette) = self.artists.get(table.artists[slot])?;
            palettes.push(unpack_palette(palette)?);
            artists.push(StatsArtist {
                name: name.clone(),
                cover_url: None,
                color: String::new(),
                value,
                days_on_top: days_on_top(slot),
            });
        }
        let others = total - artists.iter().map(|a| a.value).sum::<i64>();
        let card = StatsCard {
            view,
            metric,
            days,
            total,
            others: others.max(0),
            others_days_on_top: days_on_top(named),
            artists,
            buckets,
            until: (today - self.end > Duration::days(1)).then_some(self.end),
            notice: (total == 0).then(|| NO_PLAYS_NOTICE.to_string()),
        };
        Some((card, palettes))
    }
}

// --- Text forms --------------------------------------------------------------------------------

pub(super) fn cut(text: &str, max_chars: usize) -> String {
    text.trim().chars().take(max_chars).collect()
}

/// Eight hex digits per colour, `rrggbb` and the part of the cover it fills as `00..=ff`.
pub fn pack_palette(palette: &[Swatch], max: usize) -> String {
    let mut out = String::new();
    for swatch in palette.iter().take(max) {
        let share = (swatch.share.clamp(0.0, 1.0) * 255.0).round() as u8;
        let _ = write!(out, "{}{share:02x}", swatch.hex.trim_start_matches('#'));
    }
    out
}

fn unpack_palette(packed: &str) -> Option<Vec<Swatch>> {
    let valid = packed.len().is_multiple_of(8)
        && packed.len() <= MAX_SWATCHES * 8
        && packed.bytes().all(|b| b.is_ascii_hexdigit());
    if !valid {
        return None;
    }
    packed
        .as_bytes()
        .chunks(8)
        .map(|chunk| {
            let (hex, share) = std::str::from_utf8(chunk).ok()?.split_at(6);
            Some(Swatch {
                hex: format!("#{}", hex.to_ascii_lowercase()),
                share: f32::from(u8::from_str_radix(share, 16).ok()?) / 255.0,
            })
        })
        .collect()
}

const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/// Characters a number may take: enough for a billion.
const MAX_DIGITS: u32 = 6;

/// Small whole numbers as text. Every character holds five bits, lowest first, and says whether
/// the number goes on, so the many zeros and small counts take one character each.
fn pack(numbers: &[i64]) -> String {
    let mut out = String::with_capacity(numbers.len() * 2);
    for &number in numbers {
        let mut rest = number.clamp(0, (1 << (5 * MAX_DIGITS)) - 1) as usize;
        while rest >= 32 {
            out.push(char::from(DIGITS[32 | (rest & 31)]));
            rest >>= 5;
        }
        out.push(char::from(DIGITS[rest]));
    }
    out
}

fn unpack(text: &str) -> Option<Vec<i64>> {
    let mut numbers = Vec::new();
    let (mut number, mut digits) = (0i64, 0);
    for byte in text.bytes() {
        let digit = DIGITS.iter().position(|d| *d == byte)? as i64;
        if digits == MAX_DIGITS {
            return None;
        }
        number |= (digit & 31) << (5 * digits);
        digits += 1;
        if digit < 32 {
            numbers.push(number);
            (number, digits) = (0, 0);
        }
    }
    (digits == 0).then_some(numbers)
}
