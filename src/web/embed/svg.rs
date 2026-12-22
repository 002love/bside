//! What every card style shares: options, the now-playing model and SVG text helpers.

use serde::{Deserialize, Serialize};

use super::native;
use super::palette::Swatch;
use super::scarf::{self, KnittedCover};
use super::stats::{StatsCard, StatsLayout, StatsView};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EmbedTheme {
    #[default]
    Dark,
    Light,
}

impl EmbedTheme {
    pub fn parse(raw: Option<&str>, fallback: Self) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("dark") => Self::Dark,
            Some("light") => Self::Light,
            _ => fallback,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Light => "light",
        }
    }
}

/// Look of the SVG cards (`?style=`). Unknown names fall back to the default, so a README
/// written for a newer bside still shows a card.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum EmbedStyle {
    /// Speaks GitHub's own language: a language bar and a contribution calendar.
    #[default]
    Native,
    /// Knitted: a scarf that grows with the track, and one made of the plays.
    Scarf,
}

impl EmbedStyle {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("scarf") => Self::Scarf,
            _ => Self::Native,
        }
    }

    /// The stats a style draws. A scarf has one shape and needs what the bars need: how much of
    /// each artist there was in every day, or in every week of a quarter.
    pub fn stats_view(self, days: usize, layout: StatsLayout, compact: bool) -> StatsView {
        match self {
            Self::Native => StatsView::choose(days, layout, compact),
            Self::Scarf => StatsView::choose(days, StatsLayout::Bars, false),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NowPlayingState {
    Playing,
    Paused,
    LastPlayed { age_secs: i64 },
    Idle,
}

#[derive(Debug, Clone)]
pub struct NowPlayingCard {
    pub state: NowPlayingState,
    /// Spotify URI of the track, which a click on the card opens.
    pub track_uri: Option<String>,
    pub track_name: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    pub cover_url: Option<String>,
    /// Full-size cover for the OBS overlay.
    pub cover_data_uri: Option<String>,
    /// Small cover for the SVG cards.
    pub thumbnail_data_uri: Option<String>,
    /// The cover for the scarf style.
    pub knitted_cover: Option<KnittedCover>,
    /// Colours of the cover, largest area first. Empty when they are unknown.
    pub palette: Vec<Swatch>,
    pub accent_hex: String,
    pub position_ms: i64,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct NowPlayingRenderOptions {
    pub style: EmbedStyle,
    pub theme: EmbedTheme,
    pub compact: bool,
    pub hide_progress: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct StatsRenderOptions {
    pub style: EmbedStyle,
    pub theme: EmbedTheme,
}

pub fn render_now_playing_svg(card: &NowPlayingCard, opts: &NowPlayingRenderOptions) -> String {
    match opts.style {
        EmbedStyle::Native => native::now_playing(card, opts),
        EmbedStyle::Scarf => scarf::now_playing(card, opts),
    }
}

pub fn render_stats_svg(card: &StatsCard, opts: &StatsRenderOptions) -> String {
    match opts.style {
        EmbedStyle::Native => native::stats(card, opts.theme),
        EmbedStyle::Scarf => scarf::stats(card, opts.theme),
    }
}

/// Escapes untrusted text for safe inclusion inside XML/SVG text nodes and attributes,
/// stripping control characters that are invalid in XML 1.0.
pub fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\n' | '\r' => out.push(' '),
            '\u{fffe}' | '\u{ffff}' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// Estimated width in px. The viewer's system font draws the text, so this leans wide.
pub fn text_width(text: &str, font_size: f64, bold: bool) -> f64 {
    let em: f64 = text
        .chars()
        .map(|ch| match ch {
            'i' | 'l' | 'j' | 't' | 'f' | 'r' | 'I' | '.' | ',' | '\'' | '|' | '!' | '(' | ')'
            | '[' | ']' | ':' | ' ' | '-' | '·' => 0.32,
            'm' | 'w' | 'M' | 'W' | '@' | '%' | 'ж' | 'ш' | 'щ' | 'ю' | 'ф' | 'м' | 'Ж' | 'Ш'
            | 'Щ' | 'Ю' | 'Ф' | 'М' => 0.88,
            c if c as u32 >= 0x1100 => 1.05,
            c if c.is_uppercase() => 0.70,
            _ => 0.58,
        })
        .sum();
    em * font_size * if bold { 1.06 } else { 1.0 }
}

/// Shortens text with `…` until its estimated width fits.
pub fn fit_text(text: &str, font_size: f64, bold: bool, max_width: f64) -> String {
    let text = text.trim();
    if text_width(text, font_size, bold) <= max_width {
        return text.to_string();
    }
    let room = max_width - text_width("…", font_size, bold);
    let mut kept = String::new();
    for ch in text.chars() {
        kept.push(ch);
        if text_width(&kept, font_size, bold) > room {
            kept.pop();
            break;
        }
    }
    // "Song (Live at…" reads better without the half bracket.
    if let Some(open) = kept.rfind('(')
        && open > 0
        && !kept[open..].contains(')')
    {
        kept.truncate(open);
    }
    let kept = kept.trim_end_matches([' ', ',', '-', '(']);
    format!("{kept}…")
}

pub fn group_thousands(n: i64) -> String {
    let digits = n.unsigned_abs().to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3 + 1);
    if n < 0 {
        out.push('-');
    }
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (digits.len() - idx).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_names_are_cut_to_the_room_they_have() {
        assert_eq!(fit_text("Группа крови", 13.0, true, 200.0), "Группа крови");
        let cut = fit_text("Born Under Punches (The Heat Goes On)", 13.0, true, 160.0);
        assert_eq!(cut, "Born Under Punches…");
        let japanese = fit_text("真夜中のドア〜Stay With Me", 13.0, false, 80.0);
        assert!(japanese.ends_with('…') && text_width(&japanese, 13.0, false) <= 80.0);
        assert_eq!(fit_text("Anything", 13.0, false, 0.0), "…");
    }
}
