//! The "Scarf" card style. Now playing is a scarf that grows by a stitch at a time while the track
//! plays, next to the knitting chart of what is still to come. Stats are a striped scarf made of
//! the plays themselves, with balls of yarn for a legend.
//!
//! Everything here is drawn from the plain card data, so it needs neither the archive nor the
//! original cover.

use std::fmt::Write as _;

use image::DynamicImage;

use crate::format::format_duration_ms;

use super::knit_font::{Letters, knittable};
use super::native::{self, FONT, colors, others_color};
use super::palette::{
    Rgb, chroma, contrast, distance, fnv1a_bytes, from_oklab, luminance, oklab, palette_of,
    parse_hex_rgb, to_hex, visible_with_contrast,
};
use super::stats::{StatsCard, StatsMetric};
use super::svg::{
    EmbedTheme, NowPlayingCard, NowPlayingRenderOptions, NowPlayingState, escape_xml, fit_text,
    text_width,
};

const WIDTH: f64 = 654.0;
/// Left edge of the knitting. The fringe hangs to the left of it.
const LEFT: f64 = 34.0;
const NO_YARN: u8 = u8::MAX;
/// Stands in for a colour that cannot be read.
const UNKNOWN: Rgb = (0x80, 0x80, 0x80);

/// Now playing: a stitch and the size of the scarf in stitches.
const STITCH: (f64, f64) = (5.0, 5.5);
const TOP: f64 = 12.0;
const ROWS: usize = 32;
const COLUMNS: usize = 122;
/// A finished scarf gives up some length for the fringe on its other end.
const FINISHED_COLUMNS: usize = 117;
const COVER_COLUMNS: usize = 35;
const COVER_YARNS: usize = 8;
/// Height of the caption below a scarf that is not being knitted.
const CAPTION: f64 = 22.0;

/// Light letters need a ground no brighter than this.
const MAX_GROUND_LUMINANCE: f32 = 0.165;

/// Stats: the area all stitches share.
const STATS_WIDTH: f64 = 608.0;
const STATS_HEIGHT: f64 = 165.0;
const STATS_TOP: f64 = 30.0;
const STITCH_RATIO: f64 = 0.88;
/// Fewer look coarse, more are too fine to see and too heavy for an image in a README.
const MIN_STITCHES: i64 = 240;
const MAX_STITCHES: i64 = 1_300;
const BALL_SLOT: f64 = 87.0;
const MINUTE_MS: i64 = 60_000;

/// An album cover as a knitting chart: a few yarns and one digit per stitch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnittedCover {
    /// `#rrggbb` colours, at most eight.
    pub yarns: Vec<String>,
    /// 32 rows of 35 stitches from the top left. Each digit is an index into `yarns`.
    pub stitches: String,
}

impl KnittedCover {
    pub fn new(cover: &DynamicImage) -> Self {
        let side = cover.width().min(cover.height());
        let (x, y) = ((cover.width() - side) / 2, (cover.height() - side) / 2);
        let small = cover
            .crop_imm(x, y, side, side)
            .thumbnail_exact(COVER_COLUMNS as u32, ROWS as u32)
            .to_rgb8();
        let yarns: Vec<(String, [f32; 3])> = palette_of(&small, COVER_YARNS)
            .into_iter()
            .filter_map(|s| parse_hex_rgb(&s.hex).map(|rgb| (s.hex, oklab(rgb))))
            .collect();
        let stitches = small
            .pixels()
            .map(|pixel| {
                let lab = oklab((pixel[0], pixel[1], pixel[2]));
                let nearest = (0..yarns.len())
                    .min_by(|&a, &b| {
                        distance(lab, yarns[a].1).total_cmp(&distance(lab, yarns[b].1))
                    })
                    .unwrap_or(0);
                char::from(b'0' + nearest as u8)
            })
            .collect();
        Self {
            yarns: yarns.into_iter().map(|(hex, _)| hex).collect(),
            stitches,
        }
    }

    fn yarn_at(&self, row: usize, column: usize) -> Option<usize> {
        let digit = *self.stitches.as_bytes().get(row * COVER_COLUMNS + column)?;
        let yarn = usize::from(digit.checked_sub(b'0')?);
        (yarn < self.yarns.len().min(COVER_YARNS)).then_some(yarn)
    }

    /// Every yarn with its share of the picture and of the edge next to the title.
    fn shares(&self) -> Vec<(Rgb, f32, f32)> {
        const EDGE: usize = 3;
        let mut counts = vec![(0, 0); self.yarns.len()];
        for row in 0..ROWS {
            for column in 0..COVER_COLUMNS {
                if let Some(yarn) = self.yarn_at(row, column) {
                    counts[yarn].0 += 1;
                    counts[yarn].1 += usize::from(column >= COVER_COLUMNS - EDGE);
                }
            }
        }
        let of = |count: usize, all: usize| count as f32 / all as f32;
        self.yarns
            .iter()
            .zip(counts)
            .filter_map(|(hex, (all, edge))| {
                let shares = (of(all, ROWS * COVER_COLUMNS), of(edge, ROWS * EDGE));
                Some((parse_hex_rgb(hex)?, shares.0, shares.1))
            })
            .collect()
    }
}

// --- Fabric ------------------------------------------------------------------------------------

/// A knitting chart: which yarn every stitch has.
struct Chart {
    rows: usize,
    columns: usize,
    /// Column by column, [`NO_YARN`] where there is no stitch.
    cells: Vec<u8>,
    yarns: Vec<String>,
}

impl Chart {
    fn new(rows: usize, columns: usize, fill: u8) -> Self {
        Self {
            rows,
            columns,
            cells: vec![fill; rows * columns],
            yarns: Vec::new(),
        }
    }

    /// The index of a yarn, added on first use.
    fn yarn(&mut self, hex: &str) -> u8 {
        let index = self.yarns.iter().position(|y| y == hex);
        index.unwrap_or_else(|| {
            self.yarns.push(hex.to_string());
            self.yarns.len() - 1
        }) as u8
    }

    fn set(&mut self, row: i32, column: usize, yarn: u8) {
        if (0..self.rows as i32).contains(&row) && column < self.columns {
            self.cells[column * self.rows + row as usize] = yarn;
        }
    }

    fn text(&mut self, letters: Letters, text: &str, baseline: i32, column: usize, yarn: u8) {
        letters.knit(text, |x, row| self.set(baseline + row, column + x, yarn));
    }

    /// Strokes for the stitches of every other column, one path per yarn: a run of stitches is
    /// one vertical line. Stitches of the `ground` yarn are left to the caller.
    fn strokes(&self, first_column: usize, ground: u8) -> String {
        let mut paths = vec![String::new(); self.yarns.len()];
        for column in (first_column..self.columns).step_by(2) {
            let cells = &self.cells[column * self.rows..][..self.rows];
            let mut row = 0;
            for run in cells.chunk_by(|a, b| a == b) {
                if run[0] != ground && run[0] != NO_YARN {
                    let _ = write!(paths[usize::from(run[0])], "M{column} {row}v{}", run.len());
                }
                row += run.len();
            }
        }
        let mut out = String::new();
        for (yarn, path) in self.yarns.iter().zip(&paths).filter(|(_, p)| !p.is_empty()) {
            let _ = write!(out, r#"<path stroke="{yarn}" d="{path}"/>"#);
        }
        out
    }

    /// Stitches in the last column.
    fn last_run(&self) -> usize {
        let last = &self.cells[(self.columns - 1) * self.rows..];
        last.iter().filter(|c| **c != NO_YARN).count()
    }
}

/// Shared definitions for a fabric of `chart`: the stitches, and the shapes that turn vertical
/// strokes into columns of chevrons that point right. All of it is measured in stitches.
fn fabric_defs(chart: &Chart, ground: u8, (w, h): (f64, f64)) -> String {
    let (rows, columns) = (chart.rows, chart.columns);
    let down = ".62 .5-.62 .5";
    let up = ".62-.5-.62-.5";
    let mut defs = format!(
        r#"<g id="e">{}</g><g id="o">{}</g><path id="z" d="M0 0l{}h1.08l{}z"/>"#,
        chart.strokes(0, ground),
        chart.strokes(1, ground),
        vec![down; rows].join(" "),
        vec![up; rows].join(" "),
    );
    for (id, first) in [("ce", 0), ("co", 1)] {
        let _ = write!(defs, r#"<clipPath id="{id}">"#);
        for column in (first..columns).step_by(2) {
            let _ = write!(defs, r##"<use href="#z" x="{column}"/>"##);
        }
        defs.push_str("</clipPath>");
    }
    // The whole outline. The last column may stop halfway.
    let last = chart.last_run();
    let _ = write!(
        defs,
        r#"<clipPath id="ca"><path d="M0 0l{}h{}"#,
        vec![down; rows].join(" "),
        // The columns overlap a little, so that no gap shows between them.
        if last < rows { columns - 1 } else { columns } as f64 + 0.08,
    );
    for _ in last..rows {
        let _ = write!(defs, "l{up}");
    }
    if last < rows {
        defs.push_str("h1");
    }
    for _ in 0..last {
        let _ = write!(defs, "l{up}");
    }
    defs.push_str(r#"z"/></clipPath>"#);

    // Shadows between the stitches and a light on both legs of each.
    let t = w * 0.62;
    let half = h / 2.0;
    let _ = write!(
        defs,
        r##"<pattern id="sh" width="{w}" height="{h}" patternUnits="userSpaceOnUse" patternTransform="scale({sx:.5} {sy:.5})"><g fill="none"><path d="M-{w} 0l{t:.2} {half:.2}l-{t:.2} {half:.2}M0 0l{t:.2} {half:.2}l-{t:.2} {half:.2}M{w} 0l{t:.2} {half:.2}l-{t:.2} {half:.2}" stroke="#000" stroke-opacity=".34" stroke-width="{s1:.2}"/><path d="M0 {half:.2}h{w}" stroke="#000" stroke-opacity=".28" stroke-width="{s2:.2}"/><path d="M0 0h{w}M0 {h}h{w}" stroke="#000" stroke-opacity=".5" stroke-width="{s3:.2}"/><path d="M{l0:.2} {a:.2}l{t:.2} {b:.2}M{l1:.2} {a:.2}l{t:.2} {b:.2}M{l0:.2} {c:.2}l{t:.2}-{b:.2}M{l1:.2} {c:.2}l{t:.2}-{b:.2}" stroke="#fff" stroke-opacity=".2" stroke-width="{s4:.2}" stroke-linecap="round"/></g></pattern>"##,
        sx = 1.0 / w,
        sy = 1.0 / h,
        s1 = w * 0.14,
        s2 = h * 0.09,
        s3 = h * 0.16,
        s4 = w * 0.2,
        l0 = w * -0.45,
        l1 = w * 0.55,
        a = h * 0.1,
        b = h * 0.3,
        c = h * 0.9,
    );
    defs
}

/// The knitted fabric itself, drawn from [`fabric_defs`]. `ground` fills whatever `chart` left
/// out; `under_light` goes below the shading, so it looks knitted too.
fn fabric(
    chart: &Chart,
    origin: (f64, f64),
    (w, h): (f64, f64),
    ground: Option<&str>,
    under_light: &str,
) -> String {
    let (rows, columns) = (chart.rows, chart.columns);
    // Even without a ground the box has to be there: Safari measures a group without the width of
    // its strokes and would cut the outer columns.
    let ground = format!(
        r#"<rect width="{}" height="{rows}" fill="{}"/>"#,
        columns + 1,
        ground.unwrap_or("none"),
    );
    format!(
        r##"<g transform="translate({x} {y})scale({w} {h})" fill="none" stroke-width="1.7"><g clip-path="url(#ce)">{ground}<use href="#e" x=".85"/></g><g clip-path="url(#co)">{ground}<use href="#o" x=".85"/></g></g>{under_light}<g transform="translate({x} {y})scale({w} {h})"><rect width="{full}" height="{rows}" fill="url(#sh)" clip-path="url(#ca)"/></g>"##,
        x = origin.0,
        y = origin.1,
        full = columns + 1,
    )
}

/// Tassels along an edge. `yarn` tells the colour of each, counted from the top.
fn fringe<'a>(
    dice: &mut Dice,
    x: f64,
    (top, height): (f64, f64),
    strands: usize,
    side: f64,
    yarn: impl Fn(usize) -> &'a str,
) -> String {
    let step = height / strands as f64;
    let mut out = String::new();
    let mut all = String::new();
    let mut previous = "";
    for i in 0..strands {
        let y = top + (i as f64 + 0.5) * step;
        let end = y + dice.between(-3.0, 3.0);
        let bend = end + dice.between(-4.0, 4.0);
        let length = dice.between(24.0, 29.0);
        let strand = format!(
            "M{:.1} {y:.1}C{:.1} {:.1} {:.1} {bend:.1} {:.1} {end:.1}",
            x - 3.0 * side,
            x + 10.0 * side,
            y - 2.0,
            x + 16.0 * side,
            x + length * side,
        );
        if yarn(i) != previous {
            if !previous.is_empty() {
                out.push_str(r#""/>"#);
            }
            previous = yarn(i);
            let _ = write!(out, r#"<path stroke="{previous}" d=""#);
        }
        out.push_str(&strand);
        all.push_str(&strand);
    }
    format!(
        r##"<g fill="none" stroke-width="4.6"><g stroke-linecap="round">{out}"/></g><path d="{all}" stroke="#000" stroke-opacity=".28" stroke-dasharray="1 3.2"/></g>"##
    )
}

/// Repeatable randomness, so a card does not change between two requests.
struct Dice(u64);

impl Dice {
    fn seeded(text: &str) -> Self {
        Self(fnv1a_bytes(text.as_bytes()))
    }

    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn between(&mut self, low: f64, high: f64) -> f64 {
        low + (high - low) * self.unit()
    }
}

fn document(height: f64, label: &str, style: &str, defs: &str, body: &str) -> String {
    let label = escape_xml(label);
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{height:.0}" viewBox="0 0 {WIDTH} {height:.0}" role="img" aria-label="{label}"><title>{label}</title><style>text{{font-family:{FONT}}}{style}</style><defs>{defs}</defs>{body}</svg>"#
    )
}

fn mix(a: Rgb, b: Rgb, share_of_b: f32) -> Rgb {
    let channel = |a: u8, b: u8| {
        (f32::from(a) * (1.0 - share_of_b) + f32::from(b) * share_of_b).round() as u8
    };
    (channel(a.0, b.0), channel(a.1, b.1), channel(a.2, b.2))
}

// --- Now playing -------------------------------------------------------------------------------

/// The yarns of the title side.
struct Yarns {
    ground: Rgb,
    title: Rgb,
    /// Border, artist and the head of the needle.
    trim: Rgb,
}

impl Yarns {
    /// Picks three yarns that work together from the colours of the cover. The letters are always
    /// the light ones, so that the part still to knit can be darker than the finished one.
    fn pick(card: &NowPlayingCard, theme: EmbedTheme) -> Self {
        let accent = parse_hex_rgb(&card.accent_hex).unwrap_or((0xe8, 0x8b, 0x5a));
        // Without a palette the accent stands in for the cover, or was asked for instead of it.
        let yarns = match &card.knitted_cover {
            Some(cover) if !card.palette.is_empty() => cover.shares(),
            _ => Vec::new(),
        };

        // A colourful yarn that is easy to tell from the edge of the cover it continues, and
        // needs little dyeing to go below light letters.
        let ground = yarns
            .iter()
            .max_by(|a, b| {
                let score = |(rgb, share, edge): &(Rgb, f32, f32)| {
                    let dyed = oklab(*rgb)[0] - oklab(darkened(*rgb))[0];
                    share.powf(0.3)
                        * (chroma(oklab(*rgb)) + 0.03)
                        * (1.0 - 0.6 * edge)
                        * (1.0 - 2.4 * dyed).max(0.1)
                };
                score(a).total_cmp(&score(b))
            })
            .map_or(accent, |(rgb, _, _)| *rgb);
        let ground = visible_with_contrast(darkened(ground), theme, 1.7);

        let lightest = yarns
            .iter()
            .map(|(rgb, _, _)| *rgb)
            .max_by(|a, b| luminance(*a).total_cmp(&luminance(*b)))
            .filter(|rgb| contrast(*rgb, ground) >= 2.2);
        let title = lightened(lightest.unwrap_or_else(|| cream(accent)), ground, 3.6);

        // The most colourful of the rest, as long as it does not blend into the title.
        let trim = yarns
            .iter()
            .filter(|(rgb, _, _)| contrast(*rgb, ground) >= 1.6)
            .map(|(rgb, _, _)| lightened(*rgb, ground, 2.8))
            .filter(|rgb| distance(oklab(*rgb), oklab(title)) >= 0.06)
            .max_by(|a, b| chroma(oklab(*a)).total_cmp(&chroma(oklab(*b))))
            .unwrap_or_else(|| lightened(mix(title, ground, 0.3), ground, 2.8));
        Self {
            ground,
            title,
            trim,
        }
    }
}

/// The same hue, dark enough to carry light letters.
fn darkened(rgb: Rgb) -> Rgb {
    let [mut l, a, b] = oklab(rgb);
    let mut current = rgb;
    let mut strength = 1.0;
    while luminance(current) > MAX_GROUND_LUMINANCE && l > 0.0 {
        l -= 0.01;
        // Dark yellows and greens cannot be as strong on a screen; fade until they can.
        current = loop {
            match from_oklab([l, a * strength, b * strength]) {
                Some(rgb) => break rgb,
                None if strength <= 0.0 => break (0, 0, 0),
                None => strength -= 0.02,
            }
        };
    }
    current
}

/// A very light relative of `rgb`.
fn cream(rgb: Rgb) -> Rgb {
    let [_, a, b] = oklab(rgb);
    from_oklab([0.94, a * 0.25, b * 0.25]).unwrap_or((0xf4, 0xec, 0xdc))
}

/// Adds white until `rgb` can be read on `ground`. On a dark ground contrast comes easily, so
/// there the letters also have to be light in their own right.
fn lightened(rgb: Rgb, ground: Rgb, wanted: f32) -> Rgb {
    let ground = (luminance(ground) + 0.05).max(0.14);
    (0..=20)
        .map(|step| mix(rgb, (255, 255, 255), step as f32 / 20.0))
        .find(|c| (luminance(*c) + 0.05) / ground >= wanted)
        .unwrap_or((255, 255, 255))
}

/// Draws the scarf. It has one size, so `compact` changes nothing.
pub fn now_playing(card: &NowPlayingCard, opts: &NowPlayingRenderOptions) -> String {
    let idle = card.state == NowPlayingState::Idle;
    let position = card.position_ms.clamp(0, card.duration_ms.max(0));
    let on_needle = idle
        || (matches!(
            card.state,
            NowPlayingState::Playing | NowPlayingState::Paused
        ) && card.duration_ms > 0
            && !opts.hide_progress);
    let columns = if on_needle { COLUMNS } else { FINISHED_COLUMNS };
    let knitted = match (idle, on_needle) {
        (true, _) => 3,
        (_, false) => columns,
        _ => (position as f64 / card.duration_ms as f64 * columns as f64).round() as usize,
    }
    .clamp(1, columns);

    let yarns = Yarns::pick(card, opts.theme);
    let mut chart = Chart::new(ROWS, columns, 0);
    let ground = chart.yarn(&to_hex(yarns.ground));
    let title_yarn = chart.yarn(&to_hex(yarns.title));
    let trim_yarn = chart.yarn(&to_hex(yarns.trim));
    let mut dice = Dice::seeded(&card.track_name);

    let text_column = if idle {
        6
    } else {
        match &card.knitted_cover {
            Some(cover) => knit_cover(&mut chart, cover, opts.theme),
            None => knit_emblem(&mut chart, &mut dice, title_yarn, trim_yarn),
        }
        COVER_COLUMNS + 5
    };
    let border_from = if idle { 0 } else { COVER_COLUMNS };
    knit_border(&mut chart, &mut dice, border_from, trim_yarn);

    let title = if idle {
        "No tracks yet"
    } else {
        &card.track_name
    };
    let (sewn_title, artist_row) = knit_title(&mut chart, title, text_column, title_yarn);
    let mut sewn = String::new();
    if let Some(lines) = sewn_title {
        let title_hex = to_hex(yarns.title);
        sewn.push_str(&sewn_text(&lines, text_column, &title_hex));
    }
    if !idle {
        let sewn_artist = knit_artist(&mut chart, card, text_column, artist_row, trim_yarn);
        if let Some(line) = sewn_artist {
            sewn.push_str(&sewn_text(&[line], text_column, &to_hex(yarns.trim)));
        }
    }

    let (w, h) = STITCH;
    let scarf_height = ROWS as f64 * h;
    let ground_hex = to_hex(yarns.ground);
    let mut defs = fabric_defs(&chart, ground, STITCH);
    let mut body = fringe(&mut dice, LEFT, (TOP, scarf_height), 16, -1.0, |_| {
        &ground_hex
    });
    if !on_needle {
        let right = LEFT + columns as f64 * w;
        let ends = (TOP, scarf_height);
        body.push_str(&fringe(&mut dice, right, ends, 16, 1.0, |_| &ground_hex));
    }
    body.push_str(&fabric(
        &chart,
        (LEFT, TOP),
        STITCH,
        Some(&ground_hex),
        &sewn,
    ));

    let mut style = String::new();
    let mut height = TOP * 2.0 + scarf_height;
    if on_needle {
        let playing = card.state == NowPlayingState::Playing;
        let x = LEFT + knitted as f64 * w;
        let steps = columns - knitted;
        let mut moving = "";
        if playing && steps > 0 {
            moving = r#" class="k""#;
            let _ = write!(
                style,
                "@keyframes k{{to{{transform:translateX({travel}px)}}}}.k{{animation:k {left:.0}s steps({steps}) forwards}}@media(prefers-reduced-motion:reduce){{.k{{animation:none}}}}",
                travel = steps as f64 * w,
                left = (card.duration_ms - position) as f64 / 1_000.0,
            );
        }
        let _ = write!(
            defs,
            r#"<clipPath id="done"><rect{moving} x="{from}" width="{width}" height="{height}"/></clipPath><clipPath id="todo"><rect{moving} x="{x}" width="{WIDTH}" height="{height}"/></clipPath>"#,
            from = x - WIDTH * 2.0,
            width = WIDTH * 2.0,
        );
        let to_do = pattern_to_follow(&chart, yarns.ground, &sewn, opts.theme, &mut defs);
        body =
            format!(r#"<g clip-path="url(#todo)">{to_do}</g><g clip-path="url(#done)">{body}</g>"#);
        let _ = write!(
            body,
            r##"<g{moving}><rect x="{x0:.1}" y="3" width="4" height="{len}" rx="2" fill="#9aa0a8"/><rect x="{x1:.1}" y="5" width="1.2" height="{shine}" fill="#fff" opacity=".85"/><circle cx="{cx:.1}" cy="5.5" r="5" fill="{head}"/></g>"##,
            x0 = x + 0.5,
            x1 = x + 1.3,
            cx = x + 2.5,
            len = height - 5.0,
            shine = height - 9.0,
            head = to_hex(yarns.trim),
        );
    }

    let status = status(card);
    let c = colors(opts.theme);
    let right = LEFT + columns as f64 * w;
    let caption_y = height + 10.0;
    if status != "Now playing" || !on_needle {
        let _ = write!(
            body,
            r#"<text x="{LEFT}" y="{caption_y}" font-size="13" fill="{fill}">{status}</text>"#,
            fill = c.muted,
        );
    }
    let _ = write!(
        body,
        r#"<text x="{right:.1}" y="{caption_y}" font-size="11" fill="{fill}" opacity="0.65" text-anchor="end">bside</text>"#,
        fill = c.muted,
    );
    height += CAPTION;
    let label = if idle {
        status
    } else {
        format!("{status}: {}, {}", card.track_name, card.artist_name)
    };
    document(height, &label, &style, &defs, &body)
}

fn status(card: &NowPlayingCard) -> String {
    match card.state {
        NowPlayingState::Playing => "Now playing".to_string(),
        NowPlayingState::Paused => "Paused".to_string(),
        NowPlayingState::LastPlayed { age_secs } => {
            format!("Last played {}", native::age(age_secs))
        }
        NowPlayingState::Idle => "Not playing".to_string(),
    }
}

/// The part that is not knitted yet, as squares on a darker chart.
fn pattern_to_follow(
    chart: &Chart,
    ground: Rgb,
    sewn: &str,
    theme: EmbedTheme,
    defs: &mut String,
) -> String {
    let (w, h) = STITCH;
    let paper = mix(ground, (0, 0, 0), 0.5);
    let paper = to_hex(visible_with_contrast(paper, theme, 1.15));
    let _ = write!(
        defs,
        r##"<pattern id="gr" width="{w}" height="{h}" patternUnits="userSpaceOnUse" x="{LEFT}" y="{TOP}"><g fill="none"><path d="M0 0H{w}M0 0V{h}" stroke="{paper}" stroke-width="1.5"/><path d="M0 0H{w}M0 0V{h}" stroke="#fff" stroke-opacity=".16" stroke-width=".7"/></g></pattern>"##
    );
    let area = format!(
        r#"x="{LEFT}" y="{TOP}" width="{}" height="{}""#,
        chart.columns as f64 * w,
        chart.rows as f64 * h
    );
    format!(
        r##"<rect {area} fill="{paper}"/><g transform="translate({LEFT} {TOP})scale({w} {h})" fill="none" stroke-width="1.01"><use href="#e" x=".5"/><use href="#o" x=".5"/></g>{sewn}<rect {area} fill="url(#gr)"/>"##
    )
}

fn knit_cover(chart: &mut Chart, cover: &KnittedCover, theme: EmbedTheme) {
    let yarns: Vec<u8> = cover
        .yarns
        .iter()
        .take(COVER_YARNS)
        .map(|hex| {
            let rgb = parse_hex_rgb(hex).unwrap_or(UNKNOWN);
            chart.yarn(&to_hex(visible_with_contrast(rgb, theme, 1.12)))
        })
        .collect();
    for row in 0..ROWS {
        for column in 0..COVER_COLUMNS {
            if let Some(yarn) = cover.yarn_at(row, column) {
                chart.set(row as i32, column, yarns[yarn]);
            }
        }
    }
}

/// Stands in for a missing cover: a star in the manner of a Nordic sweater, different per track.
fn knit_emblem(chart: &mut Chart, dice: &mut Dice, star: u8, trim: u8) {
    let rings: Vec<bool> = (0..32).map(|_| dice.unit() > 0.5).collect();
    let rays: Vec<bool> = (0..16).map(|_| dice.unit() > 0.4).collect();
    for row in 0..ROWS {
        for column in 0..COVER_COLUMNS {
            let down = if row < ROWS / 2 {
                ROWS / 2 - 1 - row
            } else {
                row - ROWS / 2
            };
            let across = column.abs_diff(COVER_COLUMNS / 2);
            let (far, near) = (down.max(across), down.min(across));
            if far > 14 {
                continue;
            }
            if rays[far - near] && rings[far + near] {
                chart.set(
                    row as i32,
                    column,
                    if far + near < 12 { star } else { trim },
                );
            }
        }
    }
}

/// A mirrored pattern along the top edge.
fn knit_border(chart: &mut Chart, dice: &mut Dice, from: usize, yarn: u8) {
    const HALF: usize = 7;
    let row: Vec<bool> = (0..=HALF).map(|_| dice.unit() > 0.2).collect();
    let middle: Vec<bool> = (0..=HALF).map(|_| dice.unit() > 0.45).collect();
    for column in from..chart.columns {
        let step = (column - from) % (2 * HALF);
        let step = step.min(2 * HALF - step);
        for (at, on) in [(1, row[step]), (2, middle[step]), (3, row[step])] {
            if on {
                chart.set(at, column, yarn);
            }
        }
    }
}

/// A line set in the reader's own font: its baseline in stitches, size in px and text.
struct SewnLine {
    baseline: f64,
    size: f64,
    text: String,
}

/// Knits the title, or returns lines for a script the alphabets lack. Also tells the baseline
/// row of the artist.
fn knit_title(
    chart: &mut Chart,
    title: &str,
    column: usize,
    yarn: u8,
) -> (Option<Vec<SewnLine>>, i32) {
    let room = chart.columns - column - 4;
    let Some(plain) = knittable(title) else {
        return (Some(sewn_title(title, room as f64 * STITCH.0)), 29);
    };
    let capitals = plain.to_uppercase();
    let large = Some(Letters::Large)
        .filter(|l| l.has_all(&capitals))
        .and_then(|l| l.wrap(&capitals, room, 2));
    let (letters, lines) = match large {
        Some(lines) => (Letters::Large, lines),
        None => {
            // Some letters only exist in lower case, such as the Greek final sigma.
            let text = Some(capitals)
                .filter(|t| Letters::Small.has_all(t))
                .unwrap_or(plain);
            (Letters::Small, Letters::Small.wrap_or_cut(&text, room, 3))
        }
    };
    let (baselines, artist): (&[i32], i32) = match (letters, lines.len()) {
        (Letters::Large, 1) => (&[17], 25),
        (Letters::Large, _) => (&[13, 21], 29),
        (Letters::Small, ..=2) => (&[12, 20], 29),
        (Letters::Small, _) => (&[10, 17, 24], 31),
    };
    for (line, baseline) in lines.iter().zip(baselines) {
        chart.text(letters, line, *baseline, column, yarn);
    }
    (None, artist)
}

/// Knits the artist and the duration.
fn knit_artist(
    chart: &mut Chart,
    card: &NowPlayingCard,
    column: usize,
    baseline: i32,
    yarn: u8,
) -> Option<SewnLine> {
    let letters = Letters::Small;
    let mut end = chart.columns - 3;
    if card.duration_ms > 0 {
        let duration = format_duration_ms(card.duration_ms);
        end = end.saturating_sub(letters.width(&duration));
        chart.text(letters, &duration, baseline, end, yarn);
        end = end.saturating_sub(4);
    }
    let room = end.saturating_sub(column);
    if let Some(name) = knittable(&card.artist_name) {
        for line in letters.wrap_or_cut(&name, room, 1) {
            chart.text(letters, &line, baseline, column, yarn);
        }
        return None;
    }
    Some(SewnLine {
        baseline: f64::from(baseline),
        size: 24.0,
        text: fit_text(&card.artist_name, 24.0, true, room as f64 * STITCH.0),
    })
}

/// One big line, or two smaller ones.
fn sewn_title(title: &str, room: f64) -> Vec<SewnLine> {
    let title = title.trim();
    let line = |baseline, size, text: &str| SewnLine {
        baseline,
        size,
        text: fit_text(text, size, true, room),
    };
    if text_width(title, 40.0, true) <= room {
        return vec![line(16.5, 40.0, title)];
    }
    let mut fits = 0;
    let mut width = 0.0;
    for (at, ch) in title.char_indices() {
        width += text_width(ch.encode_utf8(&mut [0; 4]), 32.0, true);
        if width > room {
            break;
        }
        fits = at + ch.len_utf8();
    }
    // Break between words if there is a space nearby, else anywhere, as Japanese does.
    let at = title[..fits]
        .rfind(char::is_whitespace)
        .filter(|at| *at * 3 >= fits || !title[..fits].chars().any(|c| c as u32 >= 0x1100))
        .unwrap_or(fits);
    let (first, second) = if fits == title.len() {
        (title, "")
    } else {
        title.split_at(at)
    };
    let mut lines = vec![line(12.0, 32.0, first)];
    if !second.trim().is_empty() {
        lines.push(line(20.0, 32.0, second));
    }
    lines
}

fn sewn_text(lines: &[SewnLine], column: usize, fill: &str) -> String {
    let x = LEFT + column as f64 * STITCH.0;
    let mut out = String::new();
    for SewnLine {
        baseline,
        size,
        text,
    } in lines
    {
        // Starting from the left edge means the end of a line that runs right to left.
        let rtl = text
            .chars()
            .find(|c| c.is_alphabetic())
            .is_some_and(|c| matches!(c as u32, 0x590..=0x8ff | 0xfb1d..=0xfdff | 0xfe70..=0xfeff));
        let direction = if rtl {
            r#" direction="rtl" text-anchor="end""#
        } else {
            ""
        };
        let _ = write!(
            out,
            r#"<text x="{x}" y="{y:.1}" font-size="{size}" font-weight="700" fill="{fill}"{direction}>{text}</text>"#,
            y = TOP + baseline * STITCH.1,
            text = escape_xml(text),
        );
    }
    out
}

// --- Stats -------------------------------------------------------------------------------------

pub fn stats(card: &StatsCard, theme: EmbedTheme) -> String {
    let c = colors(theme);
    let headline = native::stats_headline(card);
    let yarns: Vec<Rgb> = card
        .artists
        .iter()
        .map(|a| a.color.as_str())
        .chain([others_color(theme)])
        .map(|hex| parse_hex_rgb(hex).unwrap_or(UNKNOWN))
        .collect();
    let hexes: Vec<String> = yarns.iter().map(|rgb| to_hex(*rgb)).collect();
    let scale = Scale::of(card);
    let mut body = format!(
        r#"<text x="{LEFT}" y="15" font-size="14" font-weight="600" fill="{}">{}</text>"#,
        c.text,
        escape_xml(&headline)
    );
    let stitches = stitches_in_order(card, scale);
    if stitches.is_empty() {
        let notice = card.notice.as_deref().unwrap_or_default();
        return empty_stats(&headline, notice, theme, body);
    }
    let _ = write!(
        body,
        r#"<text x="{x}" y="15" font-size="13" fill="{fill}" text-anchor="end">{}</text>"#,
        scale.legend(card.metric),
        x = LEFT + STATS_WIDTH,
        fill = c.muted,
    );

    // Fewer stitches are larger, so a scarf always has the same length.
    let ideal = (STATS_WIDTH * STATS_HEIGHT / (STITCH_RATIO * stitches.len() as f64)).sqrt();
    let rows = (STATS_HEIGHT / (ideal * STITCH_RATIO)).round().max(1.0) as usize;
    let columns = stitches.len().div_ceil(rows);
    let w = STATS_WIDTH / columns as f64;
    let size = ((w * 100.0).round() / 100.0, (w * 88.0).round() / 100.0);

    let mut chart = Chart::new(rows, columns, NO_YARN);
    for (at, slot) in stitches.iter().enumerate() {
        let yarn = chart.yarn(&hexes[*slot]);
        chart.cells[at] = yarn;
    }
    let height = rows as f64 * size.1;
    let mut dice = Dice::seeded(&headline);
    let strands = ((height / 11.8).round() as usize).max(1);
    body.push_str(&fringe(
        &mut dice,
        LEFT,
        (STATS_TOP, height),
        strands,
        -1.0,
        |i| {
            let row = (i * 2 + 1) * rows / (strands * 2);
            &hexes[stitches[row.min(stitches.len() - 1)]]
        },
    ));
    body.push_str(&fabric(&chart, (LEFT, STATS_TOP), size, None, ""));
    let defs = fabric_defs(&chart, NO_YARN, size);

    let everyone = card
        .artists
        .iter()
        .map(|a| (a.name.as_str(), a.value))
        .chain([("Everyone else", card.others)]);
    let balls: Vec<(&str, i64, Rgb)> = everyone
        .zip(&yarns)
        .map(|((name, value), yarn)| (name, value, *yarn))
        .filter(|(_, value, _)| *value > 0)
        .collect();
    // The area of a ball is its share, as far as the slots have room for it.
    let share = |value: i64| (value as f64 / card.total.max(1) as f64).min(1.0);
    let biggest = balls.iter().map(|b| share(b.1)).fold(0.0, f64::max);
    let whole = (40.0 / biggest.sqrt()).min(58.0);
    let radius = |value: i64| (whole * share(value).sqrt()).max(5.0);
    let largest = balls.iter().map(|b| radius(b.1)).fold(0.0, f64::max);
    let center = STATS_TOP + height + 18.0 + largest;
    let text_top = center + largest + 20.0;
    let mut lines_below = 1;
    for (i, (name, value, yarn)) in balls.iter().enumerate() {
        let x = LEFT + BALL_SLOT * (i as f64 + 0.5);
        body.push_str(&ball(&mut dice, (x, center), radius(*value), *yarn));
        let mut lines = two_lines(name, BALL_SLOT - 8.0);
        lines.push(card.metric.amount(*value));
        lines_below = lines_below.max(lines.len());
        for (n, line) in lines.iter().enumerate() {
            let fill = if n + 1 < lines.len() { c.text } else { c.muted };
            let _ = write!(
                body,
                r#"<text x="{x:.1}" y="{y:.1}" font-size="13" fill="{fill}" text-anchor="middle">{line}</text>"#,
                y = text_top + n as f64 * 16.0,
                line = escape_xml(line),
            );
        }
    }
    let mut height = text_top + (lines_below - 1) as f64 * 16.0 + 7.0;
    let _ = write!(
        body,
        r#"<text x="{x:.1}" y="{y:.1}" font-size="11" fill="{fill}" opacity="0.65" text-anchor="end">bside</text>"#,
        x = LEFT + STATS_WIDTH,
        y = height + 12.0,
        fill = c.muted,
    );
    height += 18.0;
    let mut label = headline;
    if let Some(top) = card.artists.first() {
        let _ = write!(label, ", mostly {}", top.name);
    }
    document(height, &label, "", &defs, &body)
}

fn empty_stats(headline: &str, notice: &str, theme: EmbedTheme, mut body: String) -> String {
    let c = colors(theme);
    let _ = write!(
        body,
        r#"<text x="{x:.1}" y="15" font-size="11" fill="{fill}" opacity="0.65" text-anchor="end">bside</text>"#,
        x = LEFT + STATS_WIDTH,
        fill = c.muted,
    );
    let _ = write!(
        body,
        r#"<text x="{LEFT}" y="36" font-size="13" fill="{}">{}</text>"#,
        c.muted,
        escape_xml(notice)
    );
    document(44.0, headline, "", "", &body)
}

/// How plays, minutes or tracks turn into stitches.
#[derive(Clone, Copy)]
struct Scale {
    /// Plays, milliseconds or tracks...
    amount: i64,
    /// ...and the stitches they get.
    stitches: i64,
}

impl Scale {
    fn of(card: &StatsCard) -> Self {
        let (steps, unit): (&[i64], i64) = match card.metric {
            StatsMetric::Time => (&[1, 2, 3, 5, 10, 15, 20, 30], MINUTE_MS),
            StatsMetric::Plays | StatsMetric::Tracks => (&[1, 2, 3, 4, 5, 10, 15, 20, 25], 1),
        };
        let total = amounts(card)
            .iter()
            .fold(0i64, |sum, v| sum.saturating_add(*v));
        let total = (total / unit).max(1);
        if total < MIN_STITCHES {
            let round = [1, 2, 3, 4, 5, 10, 20, 50, 100];
            let enough = round.into_iter().find(|n| total * n >= MIN_STITCHES);
            return Self {
                amount: unit,
                stitches: enough.unwrap_or(MIN_STITCHES),
            };
        }
        let fits = |step: &i64| total / step <= MAX_STITCHES;
        // After the hand-picked steps, whole hours or hundreds.
        let round = if card.metric == StatsMetric::Time {
            60
        } else {
            50
        };
        let step = steps.iter().copied().find(fits);
        let step = step.unwrap_or_else(|| (total / MAX_STITCHES / round + 1) * round);
        Self {
            amount: step * unit,
            stitches: 1,
        }
    }

    /// `1 stitch = 3 plays`, `1 play = 10 stitches`.
    fn legend(self, metric: StatsMetric) -> String {
        let amount = metric.amount(self.amount);
        match self.stitches {
            1 => format!("1 stitch = {amount}"),
            n => format!("{amount} = {n} stitches"),
        }
    }

    fn stitches_for(self, value: i64) -> i64 {
        scaled(self.stitches, value, self.amount).max(1)
    }
}

/// The yarn of every stitch, oldest first. Each artist gets the stitches their total is worth,
/// spread over the days or weeks they were heard in.
fn stitches_in_order(card: &StatsCard, scale: Scale) -> Vec<usize> {
    let totals = amounts(card);
    let heard: Vec<i64> = (0..totals.len())
        .map(|slot| {
            let days = card.buckets.iter().map(|b| value_of(b, slot));
            days.fold(0, i64::saturating_add)
        })
        .collect();
    let mut passed = vec![0i64; totals.len()];
    let mut out = Vec::new();
    for (day, bucket) in card.buckets.iter().enumerate() {
        let mut runs: Vec<(usize, i64)> = Vec::new();
        for slot in 0..totals.len() {
            if heard[slot] == 0 || totals[slot] == 0 {
                continue;
            }
            let worth = scale.stitches_for(totals[slot]);
            let before = scaled(worth, passed[slot], heard[slot]);
            passed[slot] = passed[slot].saturating_add(value_of(bucket, slot));
            let after = scaled(worth, passed[slot], heard[slot]);
            runs.push((slot, after - before));
        }
        // Start each day with another artist, or the days would all look alike.
        let start = day * 3 % runs.len().max(1);
        runs.rotate_left(start);
        for (slot, stitches) in runs {
            out.extend(std::iter::repeat_n(slot, stitches as usize));
        }
    }
    out
}

/// What each artist adds up to, then everyone else.
fn amounts(card: &StatsCard) -> Vec<i64> {
    let artists = card.artists.iter().map(|a| a.value);
    artists.chain([card.others]).map(|v| v.max(0)).collect()
}

/// `of * part / whole`, rounded.
fn scaled(of: i64, part: i64, whole: i64) -> i64 {
    let (of, part, whole) = (i128::from(of), i128::from(part), i128::from(whole));
    ((of * part + whole / 2) / whole) as i64
}

fn value_of(bucket: &super::stats::StatsBucket, slot: usize) -> i64 {
    bucket.values.get(slot).copied().unwrap_or(0).max(0)
}

/// A ball of yarn: three bands wound over each other.
fn ball(dice: &mut Dice, (x, y): (f64, f64), r: f64, rgb: Rgb) -> String {
    let color = to_hex(rgb);
    let dark = to_hex(mix(rgb, (0, 0, 0), 0.42));
    let light = to_hex(mix(rgb, (255, 255, 255), 0.3));
    let mut out = format!(
        r#"<g transform="translate({x:.1} {y:.1})rotate({turn:.0})" fill="none"><circle r="{r:.1}" fill="{dark}"/>"#,
        turn = dice.between(0.0, 180.0),
    );
    let threads = (r / 3.1).floor().max(3.0);
    for (angle, low, high) in [(0, -0.95, 0.95), (62, -0.15, 0.95), (-55, 0.2, 0.95)] {
        let turns = (threads * (high - low)).floor().max(2.0);
        let mut d = String::new();
        for i in 0..=turns as usize {
            let at = (low + (high - low) * i as f64 / turns) * r;
            let half = (r * r - at * at).max(0.0).sqrt();
            if half >= 1.0 {
                let _ = write!(
                    d,
                    "M-{half:.1} {at:.1}q{half:.1} {:.1} {:.1} 0",
                    r * 0.34,
                    half * 2.0
                );
            }
        }
        let thick = r * (high - low) / turns * 0.8;
        let _ = write!(
            out,
            r#"<g transform="rotate({angle})"><path d="{d}" stroke="{dark}" stroke-width="{:.1}"/><path d="{d}" stroke="{color}" stroke-width="{thick:.1}" stroke-linecap="round"/><path d="{d}" stroke="{light}" stroke-opacity=".5" stroke-width="{:.1}"/></g>"#,
            thick * 1.35,
            thick * 0.25,
        );
    }
    out.push_str("</g>");
    out
}

/// A name in one line, or in two if it has to.
fn two_lines(name: &str, room: f64) -> Vec<String> {
    let fits = |text: &str| text_width(text, 13.0, false) <= room;
    if !fits(name)
        && let Some((at, _)) = name.match_indices(' ').rfind(|(at, _)| fits(&name[..*at]))
    {
        return vec![
            name[..at].to_string(),
            fit_text(&name[at..], 13.0, false, room),
        ];
    }
    vec![fit_text(name, 13.0, false, room)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::web::embed::palette::Swatch;
    use crate::web::embed::stats::StatsView;
    use crate::web::embed::stats::tests::{Listens, activity};

    fn card(state: NowPlayingState, title: &str, artist: &str) -> NowPlayingCard {
        NowPlayingCard {
            state,
            track_uri: None,
            track_name: title.into(),
            artist_name: artist.into(),
            album_name: None,
            cover_url: None,
            cover_data_uri: None,
            thumbnail_data_uri: None,
            knitted_cover: Some(KnittedCover {
                yarns: vec!["#f99e29".into(), "#55492a".into()],
                stitches: "01".repeat(ROWS * COVER_COLUMNS / 2),
            }),
            palette: vec![Swatch {
                hex: "#f99e29".into(),
                share: 1.0,
            }],
            accent_hex: "#f99e29".into(),
            position_ms: 60_000,
            duration_ms: 180_000,
        }
    }

    fn render(card: &NowPlayingCard, hide_progress: bool) -> String {
        let svg = now_playing(
            card,
            &NowPlayingRenderOptions {
                style: Default::default(),
                theme: EmbedTheme::Dark,
                compact: false,
                hide_progress,
            },
        );
        assert_well_formed(&svg);
        svg
    }

    /// Every tag is closed in order, and no number went wrong on the way.
    fn assert_well_formed(svg: &str) {
        let mut open: Vec<&str> = Vec::new();
        for tag in svg.split('<').skip(1) {
            let (tag, _) = tag.split_once('>').expect("a tag ends");
            assert_eq!(tag.matches('"').count() % 2, 0, "{tag}");
            let name = tag.split([' ', '/']).next().unwrap();
            if let Some(name) = tag.strip_prefix('/') {
                assert_eq!(open.pop(), Some(name));
            } else if !tag.ends_with('/') {
                open.push(name);
            }
        }
        assert!(open.is_empty(), "{open:?}");
        assert!(!svg.contains("NaN") && !svg.contains("inf"));
    }

    #[test]
    fn any_title_gives_a_well_formed_card() {
        let long = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(40);
        for title in [
            "<script>alert(\"x\")</script> & 真",
            "真夜中のドア〜Stay With Me & \u{1}<b>",
            "حبيبي يا نور العين",
            "🔥",
            "",
            &long,
        ] {
            for state in [
                NowPlayingState::Playing,
                NowPlayingState::Paused,
                NowPlayingState::LastPlayed { age_secs: 90 },
                NowPlayingState::Idle,
            ] {
                let svg = render(&card(state, title, title), false);
                assert!(!svg.contains("<script") && !svg.contains("<b>"));
                assert!(svg.len() < 50_000, "{} bytes", svg.len());
            }
        }
    }

    #[test]
    fn broken_card_data_is_drawn_without_panics() {
        let mut odd = card(NowPlayingState::Playing, "Nights", "Frank Ocean");
        odd.knitted_cover = Some(KnittedCover {
            yarns: vec!["\"/><script>".into(), "a€bc".into()],
            stitches: "0189é".into(),
        });
        odd.accent_hex = "\"".into();
        for (position_ms, duration_ms) in [(5, 0), (-5, -1), (i64::MAX, 1), (0, i64::MAX)] {
            (odd.position_ms, odd.duration_ms) = (position_ms, duration_ms);
            for hide_progress in [false, true] {
                assert!(!render(&odd, hide_progress).contains("<script"));
            }
        }
        odd.knitted_cover = None;
        render(&odd, false);
    }

    /// The card says what a stitch is worth, so the stitches have to add up to it.
    #[test]
    fn stitches_add_up_to_what_was_heard() {
        for plays in [1, 7, 60, 100, 390, 433, 1_000, 90_000] {
            let days: Vec<(usize, i64, i64)> = (0..9).map(|d| (d * 3, plays, 3)).collect();
            let artists: [Listens<'_>; 2] = [("Tyler <3", &days[..6]), ("Кино", &days[..3])];
            for metric in [StatsMetric::Plays, StatsMetric::Time, StatsMetric::Tracks] {
                let card = StatsCard::new(&activity(30, &artists), StatsView::Tiles, metric);
                let scale = Scale::of(&card);
                let stitches = stitches_in_order(&card, scale);
                assert!(
                    (200..=1_310).contains(&stitches.len()),
                    "{}",
                    stitches.len()
                );
                for (slot, artist) in card.artists.iter().enumerate() {
                    let worn = stitches.iter().filter(|s| **s == slot).count() as i64;
                    let missing = worn * scale.amount - artist.value * scale.stitches;
                    assert!(missing.abs() <= scale.amount / 2, "{plays} {metric:?}");
                }
                let svg = stats(&card, EmbedTheme::Light);
                assert_well_formed(&svg);
                assert!(svg.len() < 50_000, "{} bytes", svg.len());
            }
        }
        let empty = StatsCard::new(&activity(30, &[]), StatsView::Tiles, StatsMetric::Time);
        let empty_svg = stats(&empty, EmbedTheme::Dark);
        assert_well_formed(&empty_svg);
        assert!(empty_svg.contains(">bside</text>"));
    }

    #[test]
    fn scarf_cards_include_quiet_bside_mark() {
        let now = render(
            &card(NowPlayingState::Playing, "Nights", "Frank Ocean"),
            false,
        );
        assert!(now.contains(">bside</text>"));
        let days: Vec<(usize, i64, i64)> = (0..3).map(|d| (d, 10, 2)).collect();
        let artists: [Listens<'_>; 1] = [("Frank Ocean", &days)];
        let stats_card = StatsCard::new(
            &activity(30, &artists),
            StatsView::Tiles,
            StatsMetric::Plays,
        );
        let stats_svg = stats(&stats_card, EmbedTheme::Dark);
        assert_well_formed(&stats_svg);
        assert!(stats_svg.contains(">bside</text>"));
    }
}
