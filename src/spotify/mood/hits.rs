//! The beat, and which drum is hit when.
//!
//! Nothing in the analysis is a drum by itself. The rhythm lists say when something starts in
//! eight parts of the sound, the segments how hard, and a drummer comes back to the same place
//! after a bar or two. Together they are right far more often than each of them alone. The weights
//! were set against the real drums of ten songs, heard in their previews.

use super::analysis::{Song, nearest, percentile, ramp};

/// Segments start a little early.
pub const SEGMENT_LEAD_SECS: f32 = 0.016;
/// What starts within this time is one hit.
const TOGETHER_SECS: f32 = 0.025;
/// This far from the beat, or from the same place in another bar, still counts as on it.
const ON_TIME_SECS: f32 = 0.03;
/// Closer than this, two hits are one.
const APART_SECS: f32 = 0.12;
const ROWS: f32 = 8.0;

/// So much more has to happen on the beats and between them than on the quarters around, or the
/// beats explain nothing about this song.
const GRID_PROOF: f32 = 1.6;
/// The kick is so much more often between the beats that they are off by half of one.
const OFF_BY_HALF: f32 = 1.3;
/// Without the rhythm lists there is only Spotify's word for the tempo.
const MIN_TEMPO_CONFIDENCE: f32 = 0.15;

/// Something that starts, and what speaks for a drum.
#[derive(Debug, Default, Clone)]
struct Start {
    at: f32,
    /// How many parts of the sound it starts in, and whether the lowest one is among them.
    rows: f32,
    is_low: f32,
    /// The segment that starts here: how sure, how steep and how fast.
    sure: f32,
    rise: f32,
    attack: f32,
    /// How loud the song is here.
    loud: f32,
    on_tatum: f32,
    /// How often the same place some bars away has the same: a low hit, or a loud one.
    low_again: f32,
    loud_again: f32,
}

impl Start {
    fn kick(&self) -> f32 {
        // In a break the other bars have a kick here, but this one only has a chord.
        if self.rows == 0.0 {
            return 0.0;
        }
        0.45 * self.is_low
            + 0.35 * self.rows
            + 0.15 * self.attack
            + 0.45 * self.on_tatum
            + 0.6 * self.low_again
            + 0.4 * self.loud_again
    }

    fn snare(&self) -> f32 {
        0.7 * self.rows
            + 0.4 * self.sure
            + 0.7 * self.rise
            + 0.5 * self.attack
            + 0.4 * self.low_again
    }

    fn power(&self) -> f32 {
        let hard = 0.35 * self.rows + 0.35 * self.rise.min(1.0) * self.sure + 0.3 * self.attack;
        hard.clamp(0.0, 1.0) * self.loud.clamp(0.15, 1.0)
    }
}

/// When it is hit, and how hard, from 0 to 1.
pub type Hit = (f32, f32);

pub struct Drums {
    pub kicks: Vec<Hit>,
    pub snares: Vec<Hit>,
}

pub fn find_drums(song: &Song) -> Drums {
    let starts = find_starts(song);
    Drums {
        kicks: pick(&starts, Start::kick, 0.9),
        snares: pick(&starts, Start::snare, 1.0),
    }
}

fn pick(starts: &[Start], score: fn(&Start) -> f32, limit: f32) -> Vec<Hit> {
    let scored: Vec<(f32, f32)> = starts.iter().map(|s| (s.at, score(s))).collect();
    let hits: Vec<Hit> = best_apart(&scored, limit)
        .into_iter()
        .map(|index| (starts[index].at, starts[index].power()))
        .collect();
    let powers: Vec<f32> = hits.iter().map(|hit| hit.1).collect();
    let strongest = percentile(&powers, 95.0).max(0.01);
    hits.into_iter()
        .map(|(at, power)| (at, (power / strongest).clamp(0.05, 1.0)))
        .collect()
}

/// Of some moments and their scores the best ones first, and nothing else right next to them.
pub fn best_apart(scored: &[(f32, f32)], limit: f32) -> Vec<usize> {
    let mut order: Vec<usize> = (0..scored.len())
        .filter(|&index| scored[index].1 >= limit)
        .collect();
    order.sort_by(|&a, &b| scored[b].1.total_cmp(&scored[a].1).then(a.cmp(&b)));
    let mut taken = vec![false; scored.len()];
    for index in order {
        let at = scored[index].0;
        let from = scored.partition_point(|other| other.0 <= at - APART_SECS);
        let to = scored.partition_point(|other| other.0 < at + APART_SECS);
        if !taken[from..to].contains(&true) {
            taken[index] = true;
        }
    }
    (0..scored.len()).filter(|&index| taken[index]).collect()
}

/// Adds some hits to others. What is already there keeps its time, and gets the harder power.
pub fn with(mut hits: Vec<Hit>, more: &[Hit]) -> Vec<Hit> {
    for &(at, power) in more {
        match hits.iter_mut().find(|hit| (hit.0 - at).abs() < APART_SECS) {
            Some(hit) => hit.1 = hit.1.max(power),
            None => {
                let index = hits.partition_point(|hit| hit.0 < at);
                hits.insert(index, (at, power));
            }
        }
    }
    hits
}

fn find_starts(song: &Song) -> Vec<Start> {
    const SEGMENT: usize = usize::MAX;
    let mut all: Vec<(f32, usize, usize)> = Vec::new();
    for (row, hits) in song.rhythm.iter().enumerate() {
        all.extend(hits.iter().map(|&at| (at, row, 0)));
    }
    for (index, segment) in song.segments.iter().enumerate() {
        all.push((segment.start + SEGMENT_LEAD_SECS, SEGMENT, index));
    }
    all.sort_by(|a, b| a.0.total_cmp(&b.0));

    let peaks: Vec<f32> = song.segments.iter().map(|s| s.loudness_max).collect();
    let loud = percentile(&peaks, 90.0);
    let mut starts: Vec<Start> = Vec::new();
    let mut rest = all.as_slice();
    while let Some(&(first, ..)) = rest.first() {
        let count = rest.partition_point(|(at, ..)| *at - first <= TOGETHER_SECS);
        let (group, after) = rest.split_at(count);
        rest = after;
        let mut rows: Vec<usize> = Vec::new();
        let mut times: Vec<f32> = Vec::new();
        let mut segment = None;
        for &(at, row, index) in group {
            if row == SEGMENT {
                segment = Some(&song.segments[index]);
                continue;
            }
            times.push(at);
            if !rows.contains(&row) {
                rows.push(row);
            }
        }
        let at = if times.is_empty() {
            first
        } else {
            percentile(&times, 50.0)
        };
        let here = &song.segments[song.segment_at(at + 0.02)];
        let mut start = Start {
            at,
            rows: rows.len() as f32 / ROWS,
            is_low: f32::from(rows.contains(&0)),
            loud: (1.0 + (here.loudness_max - loud) / 15.0).clamp(0.0, 1.2),
            on_tatum: f32::from(nearest(&song.tatums, at) < ON_TIME_SECS),
            ..Start::default()
        };
        if let Some(segment) = segment {
            start.sure = segment.confidence.clamp(0.0, 1.0);
            start.rise = (segment.rise() / 20.0).clamp(0.0, 1.5);
            start.attack = 1.0 - ramp(0.0, 0.1, segment.loudness_max_time);
        }
        starts.push(start);
    }
    look_at_other_bars(song, &mut starts);
    starts
}

/// The same place 4, 8 and 16 beats away, both ways.
fn look_at_other_bars(song: &Song, starts: &mut [Start]) {
    const AWAY: [f32; 6] = [-16.0, -8.0, -4.0, 4.0, 8.0, 16.0];
    let beats = &song.beats;
    if beats.len() < 2 {
        return;
    }
    let low = song.rhythm.first().map_or(&[][..], Vec::as_slice);
    let loud: Vec<f32> = song
        .segments
        .iter()
        .filter(|segment| segment.rise() > 6.0)
        .map(|segment| segment.start + SEGMENT_LEAD_SECS)
        .collect();
    let last = (beats.len() - 1) as f32;
    let at_beat = |beat: f32| {
        let index = (beat as usize).min(beats.len() - 2);
        beats[index] + (beats[index + 1] - beats[index]) * (beat - index as f32)
    };
    for start in starts {
        let next = beats.partition_point(|&beat| beat <= start.at);
        if next == 0 || next == beats.len() {
            continue;
        }
        let (a, b) = (beats[next - 1], beats[next]);
        let beat = (next - 1) as f32 + (start.at - a) / (b - a).max(0.001);
        let (mut looked, mut low_hits, mut loud_hits) = (0.0, 0.0, 0.0);
        for away in AWAY {
            let there = beat + away;
            if !(0.0..=last).contains(&there) {
                continue;
            }
            let secs = at_beat(there);
            looked += 1.0;
            low_hits += f32::from(nearest(low, secs) < ON_TIME_SECS);
            loud_hits += f32::from(nearest(&loud, secs) < ON_TIME_SECS);
        }
        if looked > 0.0 {
            start.low_again = low_hits / looked;
            start.loud_again = loud_hits / looked;
        }
    }
}

/// The beats, half a beat later if that is where the kick is, or none if they explain nothing.
pub fn find_beats(song: &Song) -> Vec<f32> {
    const REACH_SECS: f32 = 0.035;
    let beats = &song.beats;
    if beats.len() < 16 {
        return Vec::new();
    }
    let hits_at = |hits: &[f32], share: f32| {
        let count = beats
            .windows(2)
            .filter(|pair| nearest(hits, pair[0] + (pair[1] - pair[0]) * share) < REACH_SECS)
            .count();
        count as f32 / (beats.len() - 1) as f32
    };
    let (Some(low), Some(high)) = (song.rhythm.first(), song.rhythm.get(6..8)) else {
        return if song.tempo_confidence < MIN_TEMPO_CONFIDENCE {
            Vec::new()
        } else {
            beats.clone()
        };
    };
    let mut high = high.concat();
    high.sort_by(f32::total_cmp);
    let on = hits_at(&high, 0.0) + hits_at(&high, 0.5);
    let off = hits_at(&high, 0.25) + hits_at(&high, 0.75);
    if on < GRID_PROOF * off.max(0.001) {
        return Vec::new();
    }
    if hits_at(low, 0.5) <= OFF_BY_HALF * hits_at(low, 0.0).max(0.001) {
        return beats.clone();
    }
    let first = beats[0] - (beats[1] - beats[0]) / 2.0;
    std::iter::once(first)
        .chain(beats.windows(2).map(|pair| (pair[0] + pair[1]) / 2.0))
        .filter(|&beat| beat >= 0.0)
        .collect()
}
