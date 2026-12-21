//! The stats card before it is drawn: which artists get a colour and what each day is made of.

use chrono::NaiveDate;

use crate::db::{ActivityTotals, ListenActivity};

use super::palette::Swatch;
use super::svg::group_thousands;

/// What the card counts (`?metric=`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum StatsMetric {
    #[default]
    Plays,
    Time,
    Tracks,
}

impl StatsMetric {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("time") | Some("minutes") => Self::Time,
            Some("tracks") => Self::Tracks,
            _ => Self::Plays,
        }
    }

    fn of(self, totals: ActivityTotals) -> i64 {
        match self {
            Self::Plays => totals.plays,
            Self::Time => totals.listened_ms,
            Self::Tracks => totals.tracks,
        }
    }

    /// `1,284 plays`, `63 h 12 min played`, `540 different tracks`.
    pub fn headline(self, value: i64) -> String {
        match self {
            Self::Plays => count(value, "play", "plays"),
            Self::Time => format!("{} played", hours_and_minutes(value)),
            Self::Tracks => count(value, "different track", "different tracks"),
        }
    }

    /// `214 plays`, `14 h`, `63 tracks`.
    pub fn amount(self, value: i64) -> String {
        match self {
            Self::Plays => count(value, "play", "plays"),
            Self::Time if value >= 10 * HOUR_MS => {
                format!("{} h", group_thousands((value + HOUR_MS / 2) / HOUR_MS))
            }
            Self::Time => hours_and_minutes(value),
            Self::Tracks => count(value, "track", "tracks"),
        }
    }

    /// One day, next to its bar: `43`, `84 min`, `31`.
    pub fn day_amount(self, value: i64) -> String {
        match self {
            Self::Time => format!(
                "{} min",
                group_thousands((value + MINUTE_MS / 2) / MINUTE_MS)
            ),
            Self::Plays | Self::Tracks => group_thousands(value),
        }
    }
}

const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 60 * MINUTE_MS;

pub fn count(value: i64, one: &str, many: &str) -> String {
    format!(
        "{} {}",
        group_thousands(value),
        if value == 1 { one } else { many }
    )
}

fn hours_and_minutes(ms: i64) -> String {
    let minutes = (ms + MINUTE_MS / 2) / MINUTE_MS;
    match (minutes / 60, minutes % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{} h", group_thousands(h)),
        (h, m) => format!("{} h {m} min", group_thousands(h)),
    }
}

/// How the days are drawn (`?layout=`). A week always uses rows.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum StatsLayout {
    #[default]
    Calendar,
    Bars,
}

impl StatsLayout {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("bars") => Self::Bars,
            _ => Self::Calendar,
        }
    }
}

/// The picture a set of options ends up with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatsView {
    /// Compact: one bar for the whole period.
    Strip,
    /// A week: one row per day.
    Rows,
    /// A month: calendar tiles that hold up to three artists.
    Tiles,
    /// A quarter: calendar squares in the colour of the day's top artist.
    Squares,
    /// Columns per day, or per week for a quarter.
    Columns,
}

impl StatsView {
    pub fn choose(days: usize, layout: StatsLayout, compact: bool) -> Self {
        match (compact, layout, days) {
            (true, _, _) => Self::Strip,
            (false, _, ..=7) => Self::Rows,
            (false, StatsLayout::Bars, _) => Self::Columns,
            (false, StatsLayout::Calendar, ..=31) => Self::Tiles,
            (false, StatsLayout::Calendar, _) => Self::Squares,
        }
    }

    /// Days behind one mark. Daily columns over a quarter would be too thin to see.
    pub fn bucket_days(self, days: usize) -> usize {
        if self == Self::Columns && days > 31 {
            7
        } else {
            1
        }
    }

    fn named_artists(self) -> usize {
        if self == Self::Strip { 4 } else { 6 }
    }
}

#[derive(Debug, Clone)]
pub struct StatsArtist {
    pub name: String,
    pub cover_url: Option<String>,
    /// Set once the covers are known, see [`StatsCard::color_artists`].
    pub color: String,
    pub value: i64,
    pub days_on_top: i64,
}

#[derive(Debug, Clone)]
pub struct StatsBucket {
    pub first: NaiveDate,
    pub last: NaiveDate,
    pub total: i64,
    /// A value for each of [`StatsCard::artists`], then one for everyone else.
    pub values: Vec<i64>,
    /// Index into `artists` of the top artist, `artists.len()` for anyone else.
    pub leader: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct StatsCard {
    pub view: StatsView,
    pub metric: StatsMetric,
    pub days: usize,
    pub total: i64,
    /// Artists with a colour of their own, in legend order.
    pub artists: Vec<StatsArtist>,
    /// Everyone without a colour, together.
    pub others: i64,
    pub others_days_on_top: i64,
    /// Days, or weeks for a quarter of columns, oldest first.
    pub buckets: Vec<StatsBucket>,
    /// Replaces the legend when there is nothing to count.
    pub notice: Option<String>,
}

impl StatsCard {
    pub fn new(activity: &ListenActivity, view: StatsView, metric: StatsMetric) -> Self {
        // `activity.artists` is sorted by plays, so a strict `>` settles ties for the favourite.
        let mut tops: Vec<Option<(usize, i64)>> = vec![None; activity.bucket_count()];
        for (idx, artist) in activity.artists.iter().enumerate() {
            for (bucket, totals) in &artist.buckets {
                let value = metric.of(*totals);
                if value > tops[*bucket].map_or(0, |(_, best)| best) {
                    tops[*bucket] = Some((idx, value));
                }
            }
        }
        let mut days_on_top = vec![0i64; activity.artists.len()];
        for (idx, _) in tops.iter().flatten() {
            days_on_top[*idx] += 1;
        }

        let value_of = |idx: usize| metric.of(activity.artists[idx].totals);
        let by_days = view == StatsView::Squares;
        let mut ranked: Vec<usize> = (0..activity.artists.len())
            .filter(|&idx| value_of(idx) > 0 && (!by_days || days_on_top[idx] > 0))
            .collect();
        ranked.sort_by_key(|&idx| {
            let first = if by_days { days_on_top[idx] } else { 0 };
            (-first, -value_of(idx), idx)
        });
        ranked.truncate(view.named_artists());
        let slot = |idx: usize| {
            ranked
                .iter()
                .position(|&r| r == idx)
                .unwrap_or(ranked.len())
        };

        let mut buckets: Vec<StatsBucket> = tops
            .iter()
            .enumerate()
            .map(|(bucket, top)| {
                let (first, last) = activity.bucket_dates(bucket);
                StatsBucket {
                    first,
                    last,
                    total: 0,
                    values: vec![0; ranked.len() + 1],
                    leader: top.map(|(idx, _)| slot(idx)),
                }
            })
            .collect();
        for (idx, artist) in activity.artists.iter().enumerate() {
            for (bucket, totals) in &artist.buckets {
                let value = metric.of(*totals);
                buckets[*bucket].values[slot(idx)] += value;
                buckets[*bucket].total += value;
            }
        }

        let total: i64 = (0..activity.artists.len()).map(value_of).sum();
        let artists: Vec<StatsArtist> = ranked
            .iter()
            .map(|&idx| StatsArtist {
                name: activity.artists[idx].name.clone(),
                cover_url: activity.artists[idx].cover_url.clone(),
                color: String::new(),
                value: value_of(idx),
                days_on_top: days_on_top[idx],
            })
            .collect();
        let others = total - artists.iter().map(|a| a.value).sum::<i64>();
        let others_days_on_top = buckets
            .iter()
            .filter(|b| b.leader == Some(artists.len()))
            .count() as i64;

        Self {
            view,
            metric,
            days: activity.days,
            total,
            artists,
            others,
            others_days_on_top,
            buckets,
            notice: (total == 0).then(|| "The first play will show up here".to_string()),
        }
    }

    /// Gives every artist a colour from their own cover; `palettes` is in `artists` order.
    pub fn color_artists(&mut self, palettes: &[Vec<Swatch>], theme: super::svg::EmbedTheme) {
        let named: Vec<(&str, &[Swatch])> = self
            .artists
            .iter()
            .zip(palettes)
            .map(|(artist, palette)| (artist.name.as_str(), palette.as_slice()))
            .collect();
        let colors = super::palette::distinct_colors(&named, theme);
        for (artist, color) in self.artists.iter_mut().zip(colors) {
            artist.color = color;
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::db::ArtistActivity;

    /// Artist name and its `(day, plays, minutes)`.
    pub type Listens<'a> = (&'a str, &'a [(usize, i64, i64)]);

    pub fn activity(days: usize, artists: &[Listens<'_>]) -> ListenActivity {
        ListenActivity {
            start: NaiveDate::from_ymd_opt(2026, 12, 21).unwrap()
                - chrono::Duration::days(days as i64 - 1),
            days,
            bucket_days: 1,
            artists: artists
                .iter()
                .map(|(name, daily)| {
                    let buckets: Vec<(usize, ActivityTotals)> = daily
                        .iter()
                        .map(|&(day, plays, minutes)| {
                            let totals = ActivityTotals {
                                plays,
                                listened_ms: minutes * MINUTE_MS,
                                tracks: 1,
                            };
                            (day, totals)
                        })
                        .collect();
                    ArtistActivity {
                        name: name.to_string(),
                        cover_url: None,
                        totals: ActivityTotals {
                            plays: buckets.iter().map(|d| d.1.plays).sum(),
                            listened_ms: buckets.iter().map(|d| d.1.listened_ms).sum(),
                            tracks: 1,
                        },
                        buckets,
                    }
                })
                .collect(),
        }
    }

    #[test]
    fn metric_decides_who_leads_the_day() {
        let week = activity(
            7,
            &[("Short", &[(0, 9, 10)]), ("Long", &[(0, 2, 90), (3, 1, 5)])],
        );

        let plays = StatsCard::new(&week, StatsView::Rows, StatsMetric::Plays);
        assert_eq!(plays.artists[0].name, "Short");
        assert_eq!(plays.buckets[0].leader, Some(0));
        assert_eq!(plays.total, 12);

        let time = StatsCard::new(&week, StatsView::Rows, StatsMetric::Time);
        assert_eq!(time.artists[0].name, "Long");
        assert_eq!(time.buckets[0].leader, Some(0));
        assert_eq!(time.metric.headline(time.total), "1 h 45 min played");
        assert_eq!(time.metric.day_amount(time.buckets[0].total), "100 min");
        assert_eq!(time.buckets[1].leader, None, "a silent day has no leader");
    }

    #[test]
    fn everyone_without_a_color_is_counted_together() {
        let names = ["A", "B", "C", "D", "E", "F", "G", "H"];
        let days: Vec<[(usize, i64, i64); 1]> = (0..8).map(|i| [(i, 10 - i as i64, 3)]).collect();
        let artists: Vec<Listens<'_>> =
            names.iter().zip(&days).map(|(n, d)| (*n, &d[..])).collect();
        let quarter = activity(90, &artists);

        for (view, named) in [(StatsView::Squares, 6), (StatsView::Strip, 4)] {
            let card = StatsCard::new(&quarter, view, StatsMetric::Plays);
            assert_eq!(card.artists.len(), named);
            assert_eq!(
                card.total,
                card.artists.iter().map(|a| a.value).sum::<i64>() + card.others
            );
            assert_eq!(card.others_days_on_top, 8 - named as i64);
            assert_eq!(card.buckets[7].leader, Some(named));
            assert_eq!(
                card.buckets.iter().map(|b| b.total).sum::<i64>(),
                card.total
            );
        }
    }

    #[test]
    fn view_follows_the_period() {
        use StatsLayout::{Bars, Calendar};
        assert_eq!(StatsView::choose(7, Bars, false), StatsView::Rows);
        assert_eq!(StatsView::choose(30, Calendar, false), StatsView::Tiles);
        assert_eq!(StatsView::choose(90, Calendar, false), StatsView::Squares);
        assert_eq!(StatsView::choose(90, Bars, false), StatsView::Columns);
        assert_eq!(StatsView::choose(90, Bars, true), StatsView::Strip);
    }

    #[test]
    fn amounts_read_naturally() {
        assert_eq!(StatsMetric::Plays.headline(1), "1 play");
        assert_eq!(StatsMetric::Tracks.headline(540), "540 different tracks");
        assert_eq!(
            StatsMetric::Time.headline(227_520_000),
            "63 h 12 min played"
        );
        assert_eq!(
            StatsMetric::Time.amount(14 * HOUR_MS + 5 * MINUTE_MS),
            "14 h"
        );
        assert_eq!(StatsMetric::Time.amount(45 * MINUTE_MS), "45 min");
    }
}
