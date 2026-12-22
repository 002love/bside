//! Letters made of stitches. A track title is knitted when the two bitmap alphabets know all of
//! its characters; anything else is left to the reader's own fonts, see [`knittable`].

use std::collections::HashMap;
use std::sync::OnceLock;

/// The glyphs behind the font licence they come with, so every copy of the binary carries both.
const SOURCE: &str = include_str!("knit_font.txt");
const LETTER_GAP: usize = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Letters {
    /// Capitals seven stitches tall with two-stitch strokes.
    Large,
    /// Five stitches tall, with lower case.
    Small,
}

impl Letters {
    fn space(self) -> usize {
        match self {
            Self::Large => 4,
            Self::Small => 3,
        }
    }

    fn glyph(self, ch: char) -> Option<&'static Glyph> {
        let [large, small] = alphabets();
        match self {
            Self::Large => large.get(&ch),
            Self::Small => small.get(&ch),
        }
    }

    pub fn has_all(self, text: &str) -> bool {
        text.chars().all(|ch| ch == ' ' || self.glyph(ch).is_some())
    }

    /// Width in stitches.
    pub fn width(self, text: &str) -> usize {
        let advance = |ch| match self.glyph(ch) {
            Some(glyph) => glyph.width + LETTER_GAP,
            None => self.space(),
        };
        let width: usize = text.chars().map(advance).sum();
        width.saturating_sub(LETTER_GAP)
    }

    /// Calls `stitch(column, row)` for every stitch of `text`. Rows count down from the baseline,
    /// so letters sit in negative ones.
    pub fn knit(self, text: &str, mut stitch: impl FnMut(usize, i32)) {
        let mut column = 0;
        for ch in text.chars() {
            let Some(glyph) = self.glyph(ch) else {
                column += self.space();
                continue;
            };
            for (row, bits) in (-glyph.rise..).zip(&glyph.rows) {
                for x in (0..glyph.width).filter(|x| bits & (0x80 >> x) != 0) {
                    stitch(column + x, row);
                }
            }
            column += glyph.width + LETTER_GAP;
        }
    }

    /// Breaks `text` into at most `lines` lines of `room` stitches. `None` if it does not fit.
    pub fn wrap(self, text: &str, room: usize, lines: usize) -> Option<Vec<String>> {
        let mut out: Vec<String> = Vec::new();
        for word in text.split(' ').filter(|w| !w.is_empty()) {
            if self.width(word) > room {
                return None;
            }
            match out.last_mut() {
                Some(line) if self.width(line) + self.space() + self.width(word) <= room => {
                    line.push(' ');
                    line.push_str(word);
                }
                _ => out.push(word.to_string()),
            }
        }
        (out.len() <= lines).then_some(out)
    }

    /// Like [`Self::wrap`], but gives up the end of the text to make it fit.
    pub fn wrap_or_cut(self, text: &str, room: usize, lines: usize) -> Vec<String> {
        if let Some(whole) = self.wrap(text, room, lines) {
            return whole;
        }
        // Spare the search below the parts that could not fit anyway.
        let mut kept: Vec<char> = text.chars().take(room * lines).collect();
        while kept.pop().is_some() {
            let start: String = kept.iter().collect();
            let start = start.trim_end_matches([' ', ',', '-', '(', '.']);
            if let Some(cut) = self.wrap(&format!("{start}..."), room, lines) {
                return cut;
            }
        }
        Vec::new()
    }
}

struct Glyph {
    width: usize,
    /// Rows above the baseline.
    rise: i32,
    /// Top to bottom, leftmost stitch in the highest bit.
    rows: Vec<u8>,
}

type Alphabet = HashMap<char, Glyph>;

fn alphabets() -> &'static [Alphabet; 2] {
    static ALPHABETS: OnceLock<[Alphabet; 2]> = OnceLock::new();
    ALPHABETS.get_or_init(|| {
        let glyphs = |section: &str| {
            SOURCE
                .lines()
                .skip_while(|line| *line != section)
                .skip(1)
                .map_while(parse_glyph)
                .collect()
        };
        [glyphs("[large]"), glyphs("[small]")]
    })
}

fn parse_glyph(line: &str) -> Option<(char, Glyph)> {
    let mut fields = line.split(' ');
    let ch = fields.next()?.chars().next()?;
    let width = fields.next()?.parse().ok()?;
    let rise = fields.next()?.parse().ok()?;
    let hex = fields.next()?;
    let rows = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok())
        .collect::<Option<_>>()?;
    Some((ch, Glyph { width, rise, rows }))
}

/// `text` in characters the alphabets can have: plain punctuation, composed letters, no emoji.
/// `None` if it needs a script or a sign that cannot be knitted.
pub fn knittable(text: &str) -> Option<String> {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\u{2018}'..='\u{201b}' | '\u{2032}' | '\u{02bc}' | '`' | '´' => out.push('\''),
            '\u{201c}'..='\u{201f}' | '\u{2033}' => out.push('"'),
            '\u{2010}'..='\u{2015}' | '\u{2212}' => out.push('-'),
            '…' => out.push_str("..."),
            '•' => out.push('·'),
            // Full-width Latin, common in Japanese metadata.
            '\u{ff01}'..='\u{ff5e}' => out.extend(char::from_u32(ch as u32 - 0xfee0)),
            c if c.is_whitespace() => out.push(' '),
            // Accents that come apart from their letter. The breve and the dots of Russian make
            // different letters, the rest reads fine without.
            '\u{300}'..='\u{36f}' => {
                let composed = match (out.chars().last(), ch) {
                    (Some('и'), '\u{306}') => 'й',
                    (Some('И'), '\u{306}') => 'Й',
                    (Some('е'), '\u{308}') => 'ё',
                    (Some('Е'), '\u{308}') => 'Ё',
                    _ => continue,
                };
                out.pop();
                out.push(composed);
            }
            c if Letters::Small.glyph(c).is_some() => out.push(c),
            c if is_decoration(c) => {}
            _ => return None,
        }
    }
    let words: Vec<&str> = out.split_whitespace().collect();
    (!words.is_empty()).then(|| words.join(" "))
}

/// Emoji, their joiners and other invisible characters.
fn is_decoration(ch: char) -> bool {
    ch.is_control()
        || matches!(ch as u32,
            0xad | 0x200b..=0x200f | 0x202a..=0x202e | 0x2060..=0x206f | 0x20e3 | 0xfeff
            | 0x2600..=0x27bf | 0x2b00..=0x2bff | 0xfe00..=0xfe0f | 0x1f000..=0x1faff
            | 0xe0000..=0xe0fff)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_are_knitted_only_when_every_letter_exists() {
        let knit = |text| knittable(text).unwrap_or_default();
        assert_eq!(knit("Группа крови – Live"), "Группа крови - Live");
        assert_eq!(knit("Don’t Stop\u{a0}🔥 "), "Don't Stop");
        assert_eq!(knit("Мои\u{306} рок-н-ролл"), "Мой рок-н-ролл");
        for foreign in ["真夜中のドア〜Stay With Me", "좋은 날", "حبيبي", "🔥🔥", ""]
        {
            assert_eq!(knittable(foreign), None, "{foreign}");
        }
        for upper in [
            "ГРУППА КРОВИ",
            "БЪЁ ЇЖАК ҐАНОК",
            "BEYONCÉ ØRE ŞIMARIK 24/7 (REMIX) #1",
        ] {
            assert!(Letters::Large.has_all(upper), "{upper}");
        }
    }

    #[test]
    fn long_titles_are_cut_to_the_room_they_have() {
        let letters = Letters::Small;
        let endless = "A".repeat(5_000);
        for title in ["BORN UNDER PUNCHES (THE HEAT GOES ON AND ON)", &endless] {
            let lines = letters.wrap_or_cut(title, 78, 2);
            assert!((1..=2).contains(&lines.len()), "{lines:?}");
            assert!(lines.last().unwrap().ends_with("..."), "{lines:?}");
            assert!(lines.iter().all(|l| letters.width(l) <= 78), "{lines:?}");
        }
    }
}
