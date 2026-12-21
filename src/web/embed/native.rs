//! The default card style. It borrows what GitHub readers already know: now playing is a language
//! bar in the colours of the cover, stats are a contribution calendar coloured by artist.
//!
//! The cards have no background of their own, so the README has to ask for the theme it shows.

use std::fmt::Write as _;

use chrono::{Datelike, NaiveDate};

use crate::format::format_duration_ms;

use super::palette::{Swatch, visible_on_page};
use super::stats::{StatsCard, StatsView, count};
use super::svg::{
    EmbedTheme, NowPlayingCard, NowPlayingRenderOptions, NowPlayingState, escape_xml, fit_text,
    text_width,
};

const WIDTH: f64 = 460.0;
const COMPACT_WIDTH: f64 = 340.0;
/// GitHub's own font stack, so the card reads as part of the page.
const FONT: &str =
    r#"-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif"#;

const GRID_X: f64 = 30.0;
const GRID_WIDTH: f64 = 212.0;
const ROW: f64 = 15.0;
const CELL: f64 = 12.0;
const LEGEND_X: f64 = 262.0;
/// Bars shorter than this share of the cover would vanish.
const MIN_SHARE: f32 = 0.06;
const EMPTY_SEGMENTS: usize = 6;
/// Space between a name and the details after it.
const NAME_GAP: f64 = 7.0;

struct Colors {
    text: &'static str,
    muted: &'static str,
    /// A day without music.
    cell: &'static str,
    /// The part of the track that has not played yet.
    unplayed: &'static str,
}

fn colors(theme: EmbedTheme) -> Colors {
    match theme {
        EmbedTheme::Dark => Colors {
            text: "#f0f6fc",
            muted: "#9198a1",
            cell: "#151b23",
            unplayed: "#262c36",
        },
        EmbedTheme::Light => Colors {
            text: "#1f2328",
            muted: "#59636e",
            cell: "#eff2f5",
            unplayed: "#e4e8ed",
        },
    }
}

/// Grey of "Everyone else". Artists always get a colour, so this stays unmistakable.
fn others_color(theme: EmbedTheme) -> &'static str {
    match theme {
        EmbedTheme::Dark => "#454c56",
        EmbedTheme::Light => "#c3cad2",
    }
}

/// An SVG document under construction.
#[derive(Default)]
struct Canvas {
    style: String,
    defs: String,
    body: String,
}

impl Canvas {
    fn rect(&mut self, area: Area, fill: &str, opacity: f64) {
        let Area { x, y, w, h, radius } = area;
        let _ = write!(
            self.body,
            r#"<rect x="{x:.1}" y="{y:.1}" width="{w:.1}" height="{h:.1}" fill="{fill}""#
        );
        if radius > 0.0 {
            let _ = write!(self.body, r#" rx="{radius}""#);
        }
        if opacity < 1.0 {
            let _ = write!(self.body, r#" opacity="{opacity}""#);
        }
        self.body.push_str("/>");
    }

    fn text(&mut self, x: f64, y: f64, size: f64, fill: &str, text: &str) {
        let text = escape_xml(text);
        let _ = write!(
            self.body,
            r#"<text x="{x:.1}" y="{y:.1}" font-size="{size}" fill="{fill}">{text}</text>"#
        );
    }

    fn text_end(&mut self, x: f64, y: f64, size: f64, fill: &str, text: &str) {
        let text = escape_xml(text);
        let _ = write!(
            self.body,
            r#"<text x="{x:.1}" y="{y:.1}" font-size="{size}" fill="{fill}" text-anchor="end">{text}</text>"#
        );
    }

    fn heading(&mut self, fill: &str, text: &str) {
        let text = escape_xml(text);
        let _ = write!(
            self.body,
            r#"<text y="15" font-size="14" font-weight="600" fill="{fill}">{text}</text>"#
        );
    }

    /// A name in bold followed by quieter details.
    fn name_and_detail(
        &mut self,
        (x, y): (f64, f64),
        size: f64,
        c: &Colors,
        name: &str,
        detail: &str,
    ) {
        let gap = NAME_GAP;
        let (name, detail) = (escape_xml(name), escape_xml(detail));
        let _ = write!(
            self.body,
            r#"<text x="{x:.1}" y="{y:.1}" font-size="{size}"><tspan fill="{text}" font-weight="600">{name}</tspan><tspan fill="{muted}" dx="{gap}">{detail}</tspan></text>"#,
            text = c.text,
            muted = c.muted,
        );
    }

    fn clip_rect(&mut self, id: &str, area: Area) {
        let Area { x, y, w, h, radius } = area;
        let _ = write!(
            self.defs,
            r#"<clipPath id="{id}"><rect x="{x:.1}" y="{y:.1}" width="{w:.1}" height="{h:.1}" rx="{radius}"/></clipPath>"#
        );
    }

    /// Draws `parts` side by side as one rounded bar.
    fn split_bar(&mut self, id: &str, area: Area, gap: f64, parts: &[(&str, f64)], opacity: f64) {
        let parts: Vec<_> = parts.iter().filter(|(_, v)| *v > 0.0).collect();
        let total: f64 = parts.iter().map(|(_, v)| v).sum();
        if parts.is_empty() {
            return;
        }
        if let [(fill, _)] = parts[..] {
            self.rect(area, fill, opacity);
            return;
        }
        self.clip_rect(id, area);
        let _ = write!(
            self.body,
            r#"<g clip-path="url(#{id})" opacity="{opacity}">"#
        );
        let gap = gap.min(area.w / (parts.len() as f64 * 3.0));
        let room = area.w - gap * (parts.len() - 1) as f64;
        let mut x = area.x;
        for (fill, value) in parts {
            let w = room * value / total;
            self.rect(Area::new(x, area.y, w, area.h, 0.0), fill, 1.0);
            x += w + gap;
        }
        self.body.push_str("</g>");
    }

    fn finish(self, width: f64, height: f64, label: &str) -> String {
        let Self { style, defs, body } = self;
        let label = escape_xml(label);
        format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{label}"><title>{label}</title><style>text{{font-family:{FONT}}}{style}</style><defs>{defs}</defs>{body}</svg>"#
        )
    }
}

#[derive(Clone, Copy)]
struct Area {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    radius: f64,
}

impl Area {
    fn new(x: f64, y: f64, w: f64, h: f64, radius: f64) -> Self {
        Self { x, y, w, h, radius }
    }
}

// --- Now playing -------------------------------------------------------------------------------

pub fn now_playing(card: &NowPlayingCard, opts: &NowPlayingRenderOptions) -> String {
    let c = colors(opts.theme);
    let width = if opts.compact { COMPACT_WIDTH } else { WIDTH };
    let bar = Area {
        x: 0.0,
        y: if opts.compact { 0.0 } else { 28.0 },
        w: width,
        h: if opts.compact { 6.0 } else { 8.0 },
        radius: if opts.compact { 3.0 } else { 4.0 },
    };
    let baseline = bar.y + bar.h + if opts.compact { 25.0 } else { 23.5 };
    let height = baseline + if opts.compact { 9.0 } else { 6.5 };

    let duration = (card.duration_ms > 0).then(|| format_duration_ms(card.duration_ms));
    let position = card.position_ms.clamp(0, card.duration_ms.max(0));
    let (heading, aside) = match card.state {
        NowPlayingState::Playing => ("Now playing".to_string(), duration),
        NowPlayingState::Paused if opts.compact => ("Paused".to_string(), Some("Paused".into())),
        NowPlayingState::Paused => (
            "Paused".to_string(),
            duration.map(|d| match opts.hide_progress {
                true => d,
                false => format!("{} of {d}", format_duration_ms(position)),
            }),
        ),
        NowPlayingState::LastPlayed { age_secs } if opts.compact => (
            format!("Last played {}", age(age_secs)),
            Some(crate::format::format_relative_age_secs(age_secs)),
        ),
        NowPlayingState::LastPlayed { age_secs } => {
            (format!("Last played {}", age(age_secs)), duration)
        }
        NowPlayingState::Idle => ("Not playing".to_string(), None),
    };

    let mut svg = Canvas::default();
    if !opts.compact {
        svg.heading(c.text, &heading);
    }

    // The bar holds the cover's colours by area and fills up with the track. A track that is over
    // shows all of them.
    let swatches = bar_swatches(card, opts.theme);
    let has_position = card.duration_ms > 0 && !opts.hide_progress;
    let played = match card.state {
        NowPlayingState::Idle => 0.0,
        NowPlayingState::Playing | NowPlayingState::Paused if has_position => {
            position as f64 / card.duration_ms as f64
        }
        _ => 1.0,
    };
    let filled: Vec<(&str, f64)> = swatches.iter().map(|(hex, v)| (hex.as_str(), *v)).collect();
    if played < 1.0 {
        let empty: Vec<(&str, f64)> = swatches.iter().map(|(_, v)| (c.unplayed, *v)).collect();
        svg.split_bar("rest", bar, 2.0, &empty, 1.0);
    }
    if played >= 1.0 {
        svg.split_bar("bar", bar, 2.0, &filled, 1.0);
    } else if played > 0.0 {
        let shown = width * played;
        let mut moving = "";
        if card.state == NowPlayingState::Playing {
            moving = r#" class="go""#;
            let left_secs = (card.duration_ms - position) as f64 / 1_000.0;
            let _ = write!(
                svg.style,
                "@keyframes go{{from{{transform:translateX({shown:.1}px)}}to{{transform:translateX({width}px)}}}}.go{{animation:go {left_secs:.0}s linear forwards}}@media(prefers-reduced-motion:reduce){{.go{{animation:none}}}}"
            );
        }
        let _ = write!(
            svg.defs,
            r#"<clipPath id="played"><rect{moving} x="-{width}" y="{y}" width="{width}" height="{h}" transform="translate({shown:.1})"/></clipPath>"#,
            y = bar.y,
            h = bar.h,
        );
        svg.body.push_str(r#"<g clip-path="url(#played)">"#);
        svg.split_bar("bar", bar, 2.0, &filled, 1.0);
        svg.body.push_str("</g>");
    }

    if card.state == NowPlayingState::Idle {
        svg.text(0.0, baseline, 13.0, c.muted, "No tracks yet");
        return svg.finish(width, height, "Not playing");
    }

    let mut x = 0.0;
    let cover = Area::new(0.0, baseline - 13.5, 18.0, 18.0, 4.0);
    match card
        .thumbnail_data_uri
        .as_deref()
        .filter(|uri| uri.starts_with("data:image/"))
    {
        Some(uri) => {
            svg.clip_rect("cover", cover);
            let _ = write!(
                svg.body,
                r#"<image href="{uri}" x="0" y="{y:.1}" width="18" height="18" preserveAspectRatio="xMidYMid slice" clip-path="url(#cover)"/>"#,
                uri = escape_xml(uri),
                y = cover.y,
            );
            x = 26.0;
        }
        None if !card.palette.is_empty() => {
            svg.rect(cover, &swatches[0].0, 1.0);
            x = 26.0;
        }
        None => {}
    }

    let mut room = width - x;
    if let Some(aside) = &aside {
        svg.text_end(width, baseline, 13.0, c.muted, aside);
        room -= text_width(aside, 13.0, false) + 16.0;
    }
    // A long title gives way, so the artist always stays readable.
    let artist_room = text_width(&card.artist_name, 13.0, false).min(room * 0.36);
    let title = fit_text(&card.track_name, 13.0, true, room - artist_room - NAME_GAP);
    let artist = fit_text(
        &card.artist_name,
        13.0,
        false,
        room - text_width(&title, 13.0, true) - NAME_GAP,
    );
    svg.name_and_detail((x, baseline), 13.0, &c, &title, &artist);

    let label = format!("{heading}: {}, {}", card.track_name, card.artist_name);
    svg.finish(width, height, &label)
}

fn bar_swatches(card: &NowPlayingCard, theme: EmbedTheme) -> Vec<(String, f64)> {
    if card.state == NowPlayingState::Idle {
        return vec![(String::new(), 1.0); EMPTY_SEGMENTS];
    }
    let fallback = [Swatch {
        hex: card.accent_hex.clone(),
        share: 1.0,
    }];
    let palette = if card.palette.is_empty() {
        &fallback[..]
    } else {
        &card.palette[..]
    };
    palette
        .iter()
        .map(|s| {
            (
                visible_on_page(&s.hex, theme),
                f64::from(s.share.max(MIN_SHARE)),
            )
        })
        .collect()
}

fn age(secs: i64) -> String {
    match secs.max(0) {
        s if s < 60 => "just now".to_string(),
        s if s < 3_600 => format!("{} ago", count(s / 60, "minute", "minutes")),
        s if s < 86_400 => format!("{} ago", count(s / 3_600, "hour", "hours")),
        s => format!("{} ago", count(s / 86_400, "day", "days")),
    }
}

// --- Stats -------------------------------------------------------------------------------------

pub fn stats(card: &StatsCard, theme: EmbedTheme) -> String {
    let c = colors(theme);
    let days = card.days;
    let period = if days == 1 {
        "today".to_string()
    } else {
        format!("in the last {days} days")
    };
    let headline = if card.total == 0 {
        format!("Nothing played {period}")
    } else {
        format!("{} {period}", card.metric.headline(card.total))
    };

    let mut svg = Canvas::default();
    svg.heading(c.text, &headline);
    let paint = Paint {
        card,
        c: &c,
        others: others_color(theme),
    };
    let (width, height) = match card.view {
        StatsView::Strip => (COMPACT_WIDTH, paint.strip(&mut svg)),
        StatsView::Rows => (WIDTH, paint.rows(&mut svg)),
        StatsView::Tiles => (WIDTH, paint.calendar(&mut svg, true)),
        StatsView::Squares => (WIDTH, paint.calendar(&mut svg, false)),
        StatsView::Columns => (WIDTH, paint.columns(&mut svg)),
    };

    let mut label = headline;
    if let Some(top) = card.artists.first() {
        let _ = write!(label, ", mostly {}", top.name);
    }
    svg.finish(width, height, &label)
}

struct Paint<'a> {
    card: &'a StatsCard,
    c: &'a Colors,
    others: &'a str,
}

impl Paint<'_> {
    fn color(&self, slot: usize) -> &str {
        self.card
            .artists
            .get(slot)
            .map_or(self.others, |a| a.color.as_str())
    }

    fn parts(&self, values: &[i64]) -> Vec<(&str, f64)> {
        values
            .iter()
            .enumerate()
            .map(|(slot, v)| (self.color(slot), *v as f64))
            .collect()
    }

    /// Artists next to the picture. `by_days` counts what the squares show: days on top.
    fn legend(&self, svg: &mut Canvas, top: f64, by_days: bool) {
        if let Some(notice) = &self.card.notice {
            svg.text(LEGEND_X, top + 48.0, 12.0, self.c.muted, notice);
            return;
        }
        let amount = |value: i64, days: i64| {
            if by_days {
                count(days, "day", "days")
            } else {
                self.card.metric.amount(value)
            }
        };
        let mut rows: Vec<(&str, &str, &str, String)> = self
            .card
            .artists
            .iter()
            .map(|a| {
                (
                    a.color.as_str(),
                    a.name.as_str(),
                    self.c.text,
                    amount(a.value, a.days_on_top),
                )
            })
            .collect();
        let others = if by_days {
            self.card.others_days_on_top
        } else {
            self.card.others
        };
        if others > 0 {
            let value = amount(self.card.others, self.card.others_days_on_top);
            rows.push((self.others, "Everyone else", self.c.muted, value));
        }
        for (i, (color, name, ink, value)) in rows.iter().enumerate() {
            let y = top + i as f64 * ROW + 10.2;
            svg.rect(Area::new(LEGEND_X, y - 9.4, 10.0, 10.0, 2.5), color, 1.0);
            let room = WIDTH - LEGEND_X - 18.0 - text_width(value, 12.0, false) - 8.0;
            svg.text(
                LEGEND_X + 18.0,
                y,
                12.0,
                ink,
                &fit_text(name, 12.0, false, room),
            );
            svg.text_end(WIDTH, y, 12.0, self.c.muted, value);
        }
    }

    fn rows(&self, svg: &mut Canvas) -> f64 {
        let top = 28.0;
        let buckets = &self.card.buckets;
        let busiest = buckets.iter().map(|b| b.total).max().unwrap_or(0).max(1);
        let amounts: Vec<String> = buckets
            .iter()
            .map(|b| self.card.metric.day_amount(b.total))
            .collect();
        let amount_width = amounts
            .iter()
            .map(|a| text_width(a, 11.0, false))
            .fold(0.0, f64::max);
        let track = GRID_WIDTH - amount_width - 8.0;
        for (i, day) in buckets.iter().enumerate() {
            let y = top + i as f64 * ROW;
            let weekday = day.first.format("%a").to_string();
            svg.text(0.0, y + 10.0, 11.0, self.c.muted, &weekday);
            svg.rect(Area::new(GRID_X, y, track, CELL, 2.5), self.c.cell, 1.0);
            if day.total > 0 {
                let w = (track * day.total as f64 / busiest as f64).max(4.0);
                let area = Area::new(GRID_X, y, w, CELL, 2.5);
                svg.split_bar(&format!("d{i}"), area, 1.5, &self.parts(&day.values), 1.0);
                let end = GRID_X + GRID_WIDTH;
                svg.text_end(end, y + 10.0, 11.0, self.c.muted, &amounts[i]);
            }
        }
        self.legend(svg, top, false);
        top + 7.0 * ROW
    }

    /// Weeks as columns, Sunday first, like GitHub's contribution calendar.
    fn calendar(&self, svg: &mut Canvas, tiles: bool) -> f64 {
        let top = 46.0;
        let buckets = &self.card.buckets;
        let offset = buckets[0].first.weekday().num_days_from_sunday() as usize;
        let weeks = (buckets.len() + offset).div_ceil(7);
        let pitch = if tiles {
            ((GRID_WIDTH + 3.0) / weeks as f64).floor()
        } else {
            ROW
        };

        for (row, name) in [(1.0, "Mon"), (3.0, "Wed"), (5.0, "Fri")] {
            svg.text(0.0, top + row * ROW + 10.0, 11.0, self.c.muted, name);
        }
        let mut last_label: Option<(u32, f64)> = None;
        for week in 0..weeks {
            let first = buckets[(week * 7).saturating_sub(offset)].first;
            let x = GRID_X + week as f64 * pitch;
            if last_label.is_none_or(|(month, at)| month != first.month() && x - at >= 26.0) {
                let month = first.format("%b").to_string();
                svg.text(x, 38.0, 11.0, self.c.muted, &month);
                last_label = Some((first.month(), x));
            }
        }

        let loud = loud_day(buckets.iter().map(|b| b.total));
        for (i, day) in buckets.iter().enumerate() {
            let x = GRID_X + ((i + offset) / 7) as f64 * pitch;
            let y = top + ((i + offset) % 7) as f64 * ROW;
            let cell = Area::new(x, y, pitch - 3.0, CELL, 2.5);
            svg.rect(cell, self.c.cell, 1.0);
            let Some(leader) = day.leader else { continue };
            let opacity = match day.total as f64 / loud as f64 {
                v if v < 0.25 => 0.5,
                v if v < 0.5 => 0.7,
                v if v < 0.75 => 0.85,
                _ => 1.0,
            };
            if tiles {
                let parts = self.top_three(&day.values);
                svg.split_bar(&format!("d{i}"), cell, 0.0, &parts, opacity);
            } else {
                svg.rect(cell, self.color(leader), opacity);
            }
        }
        self.legend(svg, top, !tiles);
        top + 7.0 * ROW
    }

    /// The day's three strongest named artists. Slivers are left out, they only add noise.
    fn top_three(&self, day: &[i64]) -> Vec<(&str, f64)> {
        let named = &day[..self.card.artists.len()];
        let best = named.iter().copied().max().unwrap_or(0);
        if best == 0 {
            return vec![(self.others, 1.0)];
        }
        let mut slots: Vec<usize> = (0..named.len()).filter(|&s| named[s] * 4 >= best).collect();
        slots.sort_by_key(|&s| (-named[s], s));
        slots.truncate(3);
        slots.sort_unstable();
        slots
            .into_iter()
            .map(|s| (self.color(s), named[s] as f64))
            .collect()
    }

    /// A column per bucket, stacked by artist.
    fn columns(&self, svg: &mut Canvas) -> f64 {
        let (top, bottom, width) = (48.0, 134.0, GRID_X + GRID_WIDTH);
        let buckets = &self.card.buckets;
        let busiest = buckets.iter().map(|b| b.total).max().unwrap_or(0);
        if let Some(peak) = buckets.iter().find(|b| b.total == busiest && b.total > 0) {
            let span = if peak.first == peak.last {
                "day"
            } else {
                "week"
            };
            let note = format!(
                "Busiest {span}: {}, {}",
                date_range(peak.first, peak.last),
                self.card.metric.amount(busiest)
            );
            svg.text(0.0, 36.0, 11.0, self.c.muted, &note);
        }

        let pitch = (width + 2.0) / buckets.len() as f64;
        let column_width = pitch - 2.0;
        for (i, bucket) in buckets.iter().enumerate() {
            let x = i as f64 * pitch;
            if bucket.total == 0 {
                let stub = Area::new(x, bottom - 2.0, column_width, 2.0, 0.0);
                svg.rect(stub, self.c.cell, 1.0);
                continue;
            }
            let height = ((bottom - top) * bucket.total as f64 / busiest as f64).max(2.0);
            let id = format!("d{i}");
            svg.clip_rect(
                &id,
                Area::new(x, bottom - height, column_width, height, 1.5),
            );
            let _ = write!(svg.body, r#"<g clip-path="url(#{id})">"#);
            let mut y = bottom;
            for (color, value) in self.parts(&bucket.values) {
                if value > 0.0 {
                    let h = height * value / bucket.total as f64;
                    y -= h;
                    svg.rect(Area::new(x, y, column_width, h, 0.0), color, 1.0);
                }
            }
            svg.body.push_str("</g>");
        }
        let first = short_date(buckets[0].first);
        svg.text(0.0, bottom + 15.0, 11.0, self.c.muted, &first);
        svg.text_end(width, bottom + 15.0, 11.0, self.c.muted, "Today");
        self.legend(svg, 28.0, false);
        152.0
    }

    /// GitHub's language bar, with artists for languages.
    fn strip(&self, svg: &mut Canvas) -> f64 {
        let bar = Area::new(0.0, 27.0, COMPACT_WIDTH, 8.0, 4.0);
        if self.card.total == 0 {
            svg.split_bar(
                "bar",
                bar,
                2.0,
                &[(self.c.unplayed, 1.0); EMPTY_SEGMENTS],
                1.0,
            );
            let notice = self.card.notice.as_deref().unwrap_or_default();
            svg.text(0.0, 54.0, 12.0, self.c.muted, notice);
            return 60.0;
        }
        let mut values: Vec<i64> = self.card.artists.iter().map(|a| a.value).collect();
        values.push(self.card.others);
        svg.split_bar("bar", bar, 2.0, &self.parts(&values), 1.0);

        let (mut x, mut y) = (0.0, 54.0);
        for (slot, value) in values.iter().enumerate().filter(|(_, v)| **v > 0) {
            let name = self
                .card
                .artists
                .get(slot)
                .map_or("Everyone else", |a| a.name.as_str());
            let name = fit_text(name, 12.0, true, 150.0);
            let share = match *value as f64 * 100.0 / self.card.total as f64 {
                p if p < 1.0 => "<1%".to_string(),
                p => format!("{p:.0}%"),
            };
            let width =
                16.0 + text_width(&name, 12.0, true) + NAME_GAP + text_width(&share, 12.0, false);
            if x > 0.0 && x + width > COMPACT_WIDTH {
                x = 0.0;
                y += 18.0;
            }
            svg.rect(
                Area::new(x, y - 9.0, 10.0, 10.0, 2.5),
                self.color(slot),
                1.0,
            );
            svg.name_and_detail((x + 16.0, y), 12.0, self.c, &name, &share);
            x += width + 12.0;
        }
        y + 6.0
    }
}

/// The level a day needs for full colour. One marathon day should not wash out all the others.
fn loud_day(totals: impl Iterator<Item = i64>) -> i64 {
    let mut heard: Vec<i64> = totals.filter(|t| *t > 0).collect();
    heard.sort_unstable();
    heard.get(heard.len() * 9 / 10).copied().unwrap_or(1)
}

fn short_date(date: NaiveDate) -> String {
    date.format("%-d %b").to_string()
}

/// `2 Dec`, `17–23 Nov` or `28 Nov – 4 Dec`.
fn date_range(first: NaiveDate, last: NaiveDate) -> String {
    if first == last {
        short_date(first)
    } else if first.month() == last.month() {
        format!("{}–{}", first.day(), short_date(last))
    } else {
        format!("{} – {}", short_date(first), short_date(last))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::web::embed::stats::StatsMetric;
    use crate::web::embed::stats::tests::activity;

    fn playing(position_ms: i64) -> NowPlayingCard {
        NowPlayingCard {
            state: NowPlayingState::Playing,
            track_name: "See You Again".into(),
            artist_name: "Tyler, The Creator".into(),
            album_name: None,
            cover_data_uri: None,
            thumbnail_data_uri: Some("data:image/jpeg;base64,AAAA".into()),
            palette: vec![
                Swatch {
                    hex: "#f99e29".into(),
                    share: 0.7,
                },
                Swatch {
                    hex: "#55492a".into(),
                    share: 0.3,
                },
            ],
            accent_hex: "#f99e29".into(),
            position_ms,
            duration_ms: 180_000,
        }
    }

    fn render(card: &NowPlayingCard, compact: bool) -> String {
        now_playing(
            card,
            &NowPlayingRenderOptions {
                style: Default::default(),
                theme: EmbedTheme::Dark,
                compact,
                hide_progress: false,
            },
        )
    }

    #[test]
    fn the_bar_moves_only_while_the_track_plays() {
        let mut card = playing(60_000);
        let svg = render(&card, false);
        assert!(svg.contains("translateX(153.3px)"), "a third of 460 px");
        assert!(svg.contains("animation:go 120s linear forwards"));
        assert!(svg.contains("prefers-reduced-motion"));
        assert!(svg.contains(">3:00</text>"));

        card.state = NowPlayingState::Paused;
        let svg = render(&card, false);
        assert!(!svg.contains("animation"));
        assert!(svg.contains(">1:00 of 3:00</text>"));

        card.state = NowPlayingState::LastPlayed { age_secs: 7_300 };
        let svg = render(&card, false);
        assert!(svg.contains("Last played 2 hours ago"));
        assert!(
            !svg.contains("#262c36"),
            "a finished track shows the whole cover"
        );
        assert!(render(&card, true).contains(">2h ago</text>"));
    }

    #[test]
    fn nothing_played_yet_is_an_empty_bar() {
        let mut card = playing(0);
        card.state = NowPlayingState::Idle;
        let svg = render(&card, false);
        assert!(svg.contains("Not playing") && svg.contains("No tracks yet"));
        assert!(!svg.contains("<image") && !svg.contains("See You Again"));

        for view in [
            StatsView::Strip,
            StatsView::Rows,
            StatsView::Squares,
            StatsView::Columns,
        ] {
            let empty = StatsCard::new(&activity(30, &[]), view, StatsMetric::Time);
            let svg = stats(&empty, EmbedTheme::Light);
            assert!(
                svg.contains("Nothing played in the last 30 days"),
                "{view:?}"
            );
            assert!(svg.contains("The first play will show up here"), "{view:?}");
        }
    }

    #[test]
    fn the_calendar_has_a_square_for_every_day() {
        let mut card = StatsCard::new(
            &activity(90, &[("Кино", &[(0, 3, 12), (89, 5, 20)])]),
            StatsView::Squares,
            StatsMetric::Plays,
        );
        card.color_artists(&[Vec::new()], EmbedTheme::Dark);
        let svg = stats(&card, EmbedTheme::Dark);
        assert_eq!(svg.matches(r##"fill="#151b23""##).count(), 90);
        // 23 September 2026 is a Wednesday: first column, fourth row.
        assert!(
            svg.contains(r##"<rect x="30.0" y="91.0" width="12.0" height="12.0" fill="#151b23""##)
        );
        assert!(svg.contains("8 plays in the last 90 days"));
        assert!(svg.contains(">Кино</text>") && svg.contains(">2 days</text>"));
        assert!(!svg.contains("Everyone else"));
    }

    #[test]
    fn date_ranges_name_the_month_once() {
        let day = |m, d| NaiveDate::from_ymd_opt(2026, m, d).unwrap();
        assert_eq!(date_range(day(12, 2), day(12, 2)), "2 Dec");
        assert_eq!(date_range(day(11, 17), day(11, 23)), "17–23 Nov");
        assert_eq!(date_range(day(11, 28), day(12, 4)), "28 Nov – 4 Dec");
    }
}
