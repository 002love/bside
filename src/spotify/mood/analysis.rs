//! Spotify's audio analysis as it arrives, and what every part of the search needs of it.

use std::io::Read;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;

pub const SILENCE_DB: f32 = -60.0;
/// No song is longer, and nothing here has to work with what claims to be.
const MAX_SECS: f32 = 86_400.0;

/// The parts of the analysis that matter here. Times are in seconds.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Analysis {
    pub track: AnalysisTrack,
    pub beats: Vec<Interval>,
    /// The smallest steps of the rhythm, mostly half a beat.
    pub tatums: Vec<Interval>,
    pub sections: Vec<Interval>,
    pub segments: Vec<Segment>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct AnalysisTrack {
    pub duration: f32,
    pub tempo_confidence: f32,
    pub rhythmstring: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Interval {
    pub start: f32,
}

/// A moment of one sound, a third of a second on average.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Segment {
    pub start: f32,
    pub duration: f32,
    pub confidence: f32,
    pub loudness_start: f32,
    pub loudness_max: f32,
    pub loudness_max_time: f32,
    /// How much there is of every note from C to B. The strongest one is 1.
    pub pitches: Vec<f32>,
    /// The first one is its loudness, the second how bright it sounds.
    pub timbre: Vec<f32>,
}

impl Segment {
    pub fn end(&self) -> f32 {
        self.start + self.duration
    }

    /// Decibels from where it starts to its loudest moment.
    pub fn rise(&self) -> f32 {
        self.loudness_max - self.loudness_start
    }

    pub fn pitch(&self, note: usize) -> f32 {
        self.pitches.get(note).copied().unwrap_or(0.0)
    }

    pub fn tone(&self, index: usize) -> f32 {
        self.timbre.get(index).copied().unwrap_or(0.0)
    }

    /// 1 for a single clear note, 0 for noise, which has all of them.
    pub fn clarity(&self) -> f32 {
        if self.pitches.len() < 12 {
            return 0.0;
        }
        (1.0 - (self.pitches.iter().sum::<f32>() - 1.0) / 11.0).clamp(0.0, 1.0)
    }
}

/// The analysis, checked and in order, with the times of what was hit in each part of the sound.
pub struct Song {
    pub duration: f32,
    pub tempo_confidence: f32,
    pub beats: Vec<f32>,
    pub tatums: Vec<f32>,
    pub sections: Vec<f32>,
    pub segments: Vec<Segment>,
    /// One list for each 690 Hz, from the lowest. Empty if Spotify did not say.
    pub rhythm: Vec<Vec<f32>>,
    /// Decibels in steps of [`Song::CURVE_STEP`].
    curve: Vec<f32>,
}

impl Song {
    pub const CURVE_STEP: f32 = 0.01;

    pub fn new(analysis: Analysis) -> Option<Self> {
        let Analysis {
            track,
            beats,
            tatums,
            sections,
            mut segments,
        } = analysis;
        let duration = track.duration;
        if !(duration > 0.0 && duration < MAX_SECS) {
            return None;
        }
        segments.retain(|segment| {
            (0.0..duration).contains(&segment.start)
                && segment.duration > 0.0
                && segment.loudness_max.is_finite()
                && segment.loudness_start.is_finite()
        });
        segments.sort_by(|a, b| a.start.total_cmp(&b.start));
        if !segments
            .iter()
            .any(|segment| segment.loudness_max > SILENCE_DB)
        {
            return None;
        }
        let times = |list: Vec<Interval>| {
            let mut times: Vec<f32> = list
                .into_iter()
                .map(|interval| interval.start)
                .filter(|start| (0.0..duration).contains(start))
                .collect();
            times.sort_by(f32::total_cmp);
            times.dedup_by(|a, b| *a - *b < 0.02);
            times
        };
        let mut rhythm = read_rhythm(&track.rhythmstring).unwrap_or_default();
        for hits in &mut rhythm {
            hits.retain(|hit| *hit < duration);
        }
        Some(Self {
            curve: loudness_curve(&segments, duration),
            duration,
            tempo_confidence: track.tempo_confidence,
            beats: times(beats),
            tatums: times(tatums),
            sections: times(sections),
            segments,
            rhythm,
        })
    }

    /// How loud it is in every hundredth of a second between two moments. Never empty.
    pub fn loudness(&self, from: f32, to: f32) -> &[f32] {
        let step = |secs: f32| (secs.max(0.0) / Self::CURVE_STEP) as usize;
        let from = step(from).min(self.curve.len() - 1);
        &self.curve[from..step(to).clamp(from + 1, self.curve.len())]
    }

    /// How loud it is on average, as an ear would add it up.
    pub fn level(&self, from: f32, to: f32) -> f32 {
        let part = self.loudness(from, to);
        let power = part.iter().map(|db| 10_f32.powf(db / 10.0)).sum::<f32>() / part.len() as f32;
        // In f64: built on a new Linux, log10 of an f32 asks for glibc 2.43 and starts nowhere else.
        10.0 * f64::from(power + 1e-6).log10() as f32
    }

    /// The segment that sounds at a moment.
    pub fn segment_at(&self, secs: f32) -> usize {
        self.segments
            .partition_point(|segment| segment.start <= secs)
            .saturating_sub(1)
    }
}

/// Straight lines from the start of every segment to its loudest moment and on to the next one.
fn loudness_curve(segments: &[Segment], duration: f32) -> Vec<f32> {
    let mut points: Vec<(f32, f32)> = Vec::with_capacity(segments.len() * 2 + 1);
    for segment in segments {
        let peak = segment
            .loudness_max_time
            .clamp(0.001, segment.duration.max(0.001));
        points.push((segment.start, segment.loudness_start));
        points.push((segment.start + peak, segment.loudness_max));
    }
    if let Some(last) = segments.last() {
        points.push((last.end(), SILENCE_DB));
    }
    points.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut next = 0;
    (0..(duration / Song::CURVE_STEP).ceil().max(1.0) as usize)
        .map(|step| {
            let at = step as f32 * Song::CURVE_STEP;
            while next < points.len() && points[next].0 <= at {
                next += 1;
            }
            let db = match (
                next.checked_sub(1).map(|last| points[last]),
                points.get(next),
            ) {
                (Some((from, a)), Some(&(to, b))) => {
                    a + (b - a) * (at - from) / (to - from).max(1e-4)
                }
                (Some((_, db)), None) => db,
                (None, Some(&(_, db))) => db,
                (None, None) => SILENCE_DB,
            };
            db.max(SILENCE_DB)
        })
        .collect()
}

/// Spotify packs the hits as numbers in text: how many samples a second there are and in one step,
/// how many lists follow, and for each of them its length and the steps from one hit to the next.
fn read_rhythm(packed: &str) -> Option<Vec<Vec<f32>>> {
    const MAX_BYTES: u64 = 4 << 20;
    let bytes = URL_SAFE_NO_PAD.decode(packed.trim_end_matches('=')).ok()?;
    let mut text = String::new();
    flate2::read::ZlibDecoder::new(bytes.as_slice())
        .take(MAX_BYTES)
        .read_to_string(&mut text)
        .ok()?;
    let mut numbers = text.split_ascii_whitespace().map(|n| n.parse::<u32>().ok());
    let mut next = || numbers.next().flatten();
    let (rate, hop, lists) = (next()?, next()?, next()?);
    if rate == 0 || hop == 0 || lists == 0 || lists > 32 {
        return None;
    }
    let step = f64::from(hop) / f64::from(rate);
    (0..lists)
        .map(|_| {
            let mut at = 0_u64;
            (0..next()?)
                .map(|_| {
                    at += u64::from(next()?);
                    Some((at as f64 * step) as f32)
                })
                .collect()
        })
        .collect()
}

/// How far the nearest of some moments is. They have to be in order.
pub fn nearest(times: &[f32], secs: f32) -> f32 {
    let after = times.partition_point(|&time| time < secs);
    let gap = |index: usize| {
        times
            .get(index)
            .map_or(f32::INFINITY, |time| (time - secs).abs())
    };
    gap(after).min(after.checked_sub(1).map_or(f32::INFINITY, gap))
}

/// The value below which `share` percent of all values are.
pub fn percentile(values: &[f32], share: f32) -> f32 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f32::total_cmp);
    let at = (sorted.len().saturating_sub(1)) as f32 * share / 100.0;
    let (low, high) = (at.floor() as usize, at.ceil() as usize);
    match (sorted.get(low), sorted.get(high)) {
        (Some(a), Some(b)) => a + (b - a) * at.fract(),
        _ => 0.0,
    }
}

/// From 0 to 1 while a value goes from one limit to the other.
pub fn ramp(from: f32, to: f32, value: f32) -> f32 {
    ((value - from) / (to - from)).clamp(0.0, 1.0)
}

#[cfg(test)]
pub mod tests {
    use std::io::Write;

    use super::*;

    /// Packs hits as Spotify does, 344.5 steps a second.
    pub fn pack_rhythm(lists: &[Vec<f32>]) -> String {
        let mut text = format!("11025 32 {}", lists.len());
        for hits in lists {
            text += &format!(" {}", hits.len());
            let mut last = 0;
            for hit in hits {
                let at = (hit * 11_025.0 / 32.0).round() as u32;
                text += &format!(" {}", at - last);
                last = at;
            }
        }
        let mut zlib = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        zlib.write_all(text.as_bytes()).unwrap();
        URL_SAFE_NO_PAD.encode(zlib.finish().unwrap())
    }

    #[test]
    fn the_rhythm_is_unpacked_with_and_without_padding() {
        let packed = pack_rhythm(&[vec![0.5, 1.0, 2.5], vec![], vec![3.0]]);
        for text in [packed.clone(), format!("{packed}==")] {
            let lists = read_rhythm(&text).unwrap();
            assert_eq!(lists.iter().map(Vec::len).collect::<Vec<_>>(), [3, 0, 1]);
            assert!((lists[0][2] - 2.5).abs() < 0.003 && (lists[2][0] - 3.0).abs() < 0.003);
        }
        for broken in ["", "nope", "eJwz", &packed[..packed.len() / 2]] {
            assert!(read_rhythm(broken).is_none(), "{broken}");
        }
    }

    #[test]
    fn loudness_goes_up_to_the_loudest_moment_and_down_to_the_next_segment() {
        let segment = |start: f32| Segment {
            start,
            duration: 1.0,
            loudness_start: -40.0,
            loudness_max: -10.0,
            loudness_max_time: 0.2,
            ..Segment::default()
        };
        let curve = loudness_curve(&[segment(0.0), segment(1.0)], 3.0);
        let at = |secs: f32| curve[(secs / Song::CURVE_STEP).round() as usize].round();
        assert_eq!(
            (at(0.1), at(0.2), at(0.6), at(1.2)),
            (-25.0, -10.0, -25.0, -10.0)
        );
        assert_eq!((at(2.0), at(2.9)), (SILENCE_DB, SILENCE_DB));
    }

    #[test]
    fn small_helpers() {
        assert_eq!(nearest(&[1.0, 2.0], 1.8), 0.20000005);
        assert_eq!(nearest(&[], 1.0), f32::INFINITY);
        assert_eq!(percentile(&[4.0, 0.0, 2.0], 75.0), 3.0);
        assert_eq!(percentile(&[], 75.0), 0.0);
        assert_eq!((ramp(1.0, 3.0, 2.0), ramp(3.0, 1.0, 4.0)), (0.5, 0.0));
    }
}
