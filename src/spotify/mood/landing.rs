//! On which beat the whole song lands: the drop, or the chorus after its fill.
//!
//! Spotify marks sections, but hardly ever on that beat, and the largest step in loudness is
//! often the first hit of the fill before it. So only the first beats of the bars found by
//! [`super::bars`] are asked, by two judges. One compares the bars before and after, the other
//! goes by sixteenths and by what usually happens at that place in the bar. They were found
//! apart from each other, and together they are right more often than either.
//!
//! What each answer is worth comes from 83 songs whose beats and parts were marked by people. On
//! 41 others, five of six landings were right, where before it was one of six. When in doubt
//! there is none.

use super::{
    analysis::{SILENCE_DB, Song},
    bars::{BAR, Steps, find_bars, harmony_change, mean, percentile},
    hits::Hit,
    parts::STEP_SECS,
};

/// From here on it is more than likely.
const SURE: f64 = -0.8;
/// From here on the song at least opens up there.
const LIKELY: f64 = -2.2;
/// How clear the place in the bar has to be for each of the two.
const CLEAR: f64 = 0.0;
const HALF_CLEAR: f64 = -0.1;
/// The first judge alone has to be this much surer.
const ALONE: f64 = 1.8;
/// So far apart in seconds, or only the clearer one counts, and no more than this in a song.
const APART_SECS: f64 = 12.0;
const MOST: usize = 8;
/// None right at the start, and none when it is nearly over.
const FIRST_SECS: f64 = 4.0;
const LAST_SECS: f64 = 8.0;
/// What is hit this close to the landing is the landing.
const TOGETHER_SECS: f64 = 0.05;

/// The usual value in all songs, how far it spreads, and what it is worth.
type Worth = (f64, f64, f64);

/// The first judge, in the order of [`by_bars`].
const BARS: [Worth; 20] = [
    (-0.6858, 1.1603, -0.2683),
    (-0.0433, 1.0135, 0.1813),
    (0.5698, 0.3143, 0.3989),
    (-0.012, 0.6414, -0.4146),
    (0.9831, 0.2224, 0.294),
    (0.9846, 0.2184, 0.1906),
    (0.9947, 0.3105, -0.3202),
    (0.984, 0.2436, 0.2359),
    (0.9304, 0.9225, -0.2492),
    (0.9878, 0.7198, -1.0273),
    (0.9858, 0.6473, 0.3679),
    (0.3633, 0.2836, 0.434),
    (0.9187, 0.9281, -0.5905),
    (0.9377, 0.8679, 0.2635),
    (0.9367, 0.8669, 0.202),
    (0.1335, 0.2765, 0.4374),
    (0.6935, 0.2714, -0.8666),
    (0.6928, 0.2727, 0.6487),
    (0.6934, 0.2501, -0.2067),
    (0.6914, 0.2542, 0.7059),
];
const BARS_BASE: f64 = -4.8249;
/// Landings are 2, 4 or 8 bars away from each other: itself, and what the bars there say.
const PHRASE: [f64; 4] = [0.9803, -0.6264, 0.7517, 0.7373];
const PHRASE_BASE: f64 = -0.22;

/// The second judge, in the order of [`by_sixteenths`].
const SIXTEENTHS: [f64; 20] = [
    15.8073, 8.8432, -5.257, 0.0637, 0.0763, 0.1022, -0.0126, -0.007, -0.0095, -0.02, -1.9702,
    1.8262, 1.4953, 11.3169, 8.1435, 3.0131, 1.4079, 2.3106, -0.2477, 16.8542,
];
const SIXTEENTHS_BASE: f64 = -8.5777;

/// A moment the whole song lands on. If that is not sure, it only opens up there.
#[derive(Debug, Clone, PartialEq)]
pub struct Landing {
    pub at: f32,
    pub is_sure: bool,
}

/// The landings in order. Nothing if the analysis does not say enough to look for them.
pub fn find_landings(
    song: &Song,
    kicks: &[Hit],
    snares: &[Hit],
    energy: &[f32],
) -> Option<Vec<Landing>> {
    let steps = Steps::new(song, kicks, snares)?;
    let bars = find_bars(&steps);
    let first = by_phrase(&by_bars(song, &steps, &bars, energy));
    let second = by_sixteenths(song, kicks, snares)?;
    let duration = f64::from(song.duration);
    let time = |bar: usize| steps.at[bars[bar].0];
    let mut found: Vec<(bool, f64, usize)> = (0..bars.len())
        .filter_map(|bar| {
            let (at, clearness) = (time(bar), bars[bar].1);
            let near = second.iter().filter(|(time, _)| (time - at).abs() <= 0.07);
            let second = near.fold(-12.0, |best, (_, score)| f64::max(best, *score));
            let score = ((first[bar] + second) / 2.0).max(first[bar] - ALONE);
            let is_sure = score >= SURE && clearness >= CLEAR;
            let is_likely = score >= LIKELY && clearness >= HALF_CLEAR;
            let inside = at > FIRST_SECS && at < duration - LAST_SECS;
            (inside && is_likely).then_some((is_sure, score, bar))
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.total_cmp(&a.1)));

    let mut chosen: Vec<(bool, usize)> = Vec::new();
    for (is_sure, _, bar) in found {
        let is_apart = |other: &(bool, usize)| (time(other.1) - time(bar)).abs() >= APART_SECS;
        if chosen.len() < MOST && chosen.iter().all(is_apart) {
            chosen.push((is_sure, bar));
        }
    }
    let landed = chosen.into_iter().filter_map(|(is_sure, bar)| {
        let at = time(after_fill(&steps.kicks, &steps.snares, &bars, bar)?);
        // The light has to come with the drum, not with the count.
        let off = |hit: &Hit| (f64::from(hit.0) - at).abs();
        let hits = kicks.iter().chain(snares);
        let hit = hits
            .filter(|hit| off(hit) <= TOGETHER_SECS)
            .min_by(|a, b| off(a).total_cmp(&off(b)));
        let at = hit.map_or(at as f32, |hit| hit.0);
        Some(Landing { at, is_sure })
    });
    let mut landings: Vec<Landing> = landed.collect();
    landings.sort_by(|a, b| a.at.total_cmp(&b.at));
    Some(landings)
}

/// A fill has everything a landing has, only not yet the pattern of what follows. If the snares
/// of the next bars are missing in this one, and there are kicks they do not have, the song lands
/// a bar later. Any other bar with far more kicks than what follows is a fill of unknown length.
fn after_fill(kicks: &[f64], snares: &[f64], bars: &[(usize, f64)], bar: usize) -> Option<usize> {
    const ONLY_DRUMS: f64 = 1.6;
    const MISSING: f64 = 0.9;
    const THERE: f64 = 0.3;
    const MORE_KICKS: f64 = 0.05;
    let at = |hits: &[f64], step: usize| hits[step.min(hits.len() - 1)];
    let usual = |hits: &[f64], step: usize| mean((1..=4).map(|bars| at(hits, step + bars * BAR)));
    let start = bars[bar].0;
    let missing = |start: usize| {
        let of = (start..start + BAR).map(|step| {
            let usual = usual(snares, step);
            if usual > 0.25 {
                usual - at(snares, step)
            } else {
                0.0
            }
        });
        of.sum::<f64>()
    };
    let more_kicks = (start..start + BAR)
        .map(|step| (at(kicks, step) - usual(kicks, step)).max(0.0))
        .sum::<f64>();
    let next = bars.get(bar + 1).map(|next| next.0);
    let is_fill = missing(start) >= MISSING
        && more_kicks > MORE_KICKS
        && next.is_some_and(|next| missing(next) <= THERE);
    if is_fill {
        return Some(bar + 1);
    }
    let more = rate(kicks, start, 0, 8) - rate(kicks, start, 8, 32);
    let is_only_drums = more / (mean(kicks.iter().copied()) + 1e-3) >= ONLY_DRUMS;
    (!is_only_drums).then_some(bar)
}

/// How much there is in each step on average, from one to another counted from a third.
fn rate(values: &[f64], step: usize, from: isize, to: isize) -> f64 {
    let place = |by: isize| step.saturating_add_signed(by).min(values.len());
    values[place(from)..place(to)].iter().sum::<f64>() / (to - from) as f64
}

/// The bars before and after: how loud, how it sounds, how much is hit.
fn by_bars(song: &Song, steps: &Steps, bars: &[(usize, f64)], energy: &[f32]) -> Vec<f64> {
    let part = |rows: std::ops::Range<usize>| -> (Vec<f64>, f64) {
        let of = |step: &[f64; 8]| mean(rows.clone().map(|row| step[row]));
        let values: Vec<f64> = steps.rows.iter().map(of).collect();
        let usual = mean(values.iter().copied()) + 1e-3;
        (values, usual)
    };
    let (low, middle, high) = (part(0..2), part(2..5), part(5..8));
    let drum = |hits: &[f64]| (hits.to_vec(), mean(hits.iter().copied()) + 1e-3);
    let (kick, snare) = (drum(&steps.kicks), drum(&steps.snares));
    let bar_secs = percentile(&steps.length, 50.0) * BAR as f64;
    let energy: Vec<f64> = energy.iter().map(|&energy| energy.into()).collect();
    let score = |step: usize| {
        let much = |of: &(Vec<f64>, f64), from, to| rate(&of.0, step, from, to) / of.1;
        let hits = |of: &(Vec<f64>, f64), from, to| much(of, from, to).min(4.0);
        let near = |by| (steps.away(step, by) / f64::from(STEP_SECS)).round() as usize;
        let strength = |from, to| {
            let first = near(from).min(energy.len().saturating_sub(1));
            let last = near(to).min(energy.len()).max(first + 1);
            mean(energy.get(first..last).unwrap_or_default().iter().copied())
        };
        let (before, after) = (steps.sound(step, -8, 0), steps.sound(step, 0, 8));
        let earlier = steps.sound(step, -32, -8);
        let off = |section: &f32| (steps.at[step] - f64::from(*section)) / bar_secs;
        let sections = song.sections.iter().skip(1);
        let section = sections.fold(0.0, |near, at| f64::max(near, (-off(at).powi(2)).exp()));
        let asked = [
            (before[0] - steps.loud) / 5.0,
            (before[0] - earlier[0]) / 5.0,
            steps.tone_change(step, 8),
            (after[2] - before[2]) / (steps.spread[2] + 1e-6),
            much(&low, 0, 32),
            much(&middle, -32, 0),
            much(&high, 0, 8),
            much(&high, 0, 32),
            hits(&kick, -2, 0),
            hits(&kick, -8, 0),
            hits(&kick, 0, 32),
            steps.kicks[step],
            hits(&snare, -8, 0),
            hits(&snare, -32, 0),
            hits(&snare, 0, 32),
            section,
            strength(-8, 0),
            strength(0, 8),
            strength(-32, 0),
            strength(0, 32),
        ];
        let worth = asked.iter().zip(BARS);
        let worth = worth.map(|(value, (usual, spread, worth))| (value - usual) / spread * worth);
        BARS_BASE + worth.sum::<f64>()
    };
    bars.iter().map(|&(step, _)| score(step)).collect()
}

/// A landing makes others likely a whole phrase away from it.
fn by_phrase(scores: &[f64]) -> Vec<f64> {
    const FARTHEST: isize = 6;
    let near =
        |bar: usize, reach: usize| bar.saturating_sub(reach)..(bar + reach + 1).min(scores.len());
    let peaks: Vec<f64> = (0..scores.len())
        .map(|bar| {
            let is_peak = scores[near(bar, 1)]
                .iter()
                .all(|&other| other <= scores[bar]);
            if is_peak {
                (scores[bar] + 5.0).max(0.0)
            } else {
                0.0
            }
        })
        .collect();
    (0..scores.len())
        .map(|bar| {
            let around = mean(peaks[near(bar, 16)].iter().copied());
            let phrases = [2, 4, 8].map(|bars: isize| {
                let (mut sum, mut share) = (0.0, 0.0);
                for count in (-FARTHEST..=FARTHEST).filter(|&count| count != 0) {
                    let there = bar.checked_add_signed(count * bars);
                    if let Some(peak) = there.and_then(|there| peaks.get(there)) {
                        let weight = 0.8_f64.powi(count.unsigned_abs() as i32);
                        sum += weight * peak;
                        share += weight;
                    }
                }
                sum / f64::max(share, 1e-6) - around
            });
            let phrases = phrases.iter().zip(&PHRASE[1..]).map(|(a, b)| a * b);
            PHRASE_BASE + PHRASE[0] * scores[bar] + phrases.sum::<f64>()
        })
        .collect()
}

/// What each sixteenth sounds like, of beats between a third and three quarters of a second.
struct Cells {
    at: Vec<f64>,
    beat: f64,
    /// From one candidate to the next, which is half a beat of Spotify's.
    apart: usize,
    /// How loud on average and at most, compared with the loud parts of the song.
    level: Vec<f64>,
    peak: Vec<f64>,
    /// The first numbers of the tone and the notes.
    tones: Vec<[f64; 5]>,
    notes: Vec<[f64; 12]>,
    kicks: Vec<f64>,
    snares: Vec<f64>,
    rows: Vec<[f64; 8]>,
}

/// Before the first sixteenth and after the last one there is nothing.
fn cell<T: Copy>(cells: &[T], at: isize) -> Option<T> {
    usize::try_from(at)
        .ok()
        .and_then(|at| cells.get(at))
        .copied()
}

fn over<const N: usize>(cells: &[[f64; N]], from: isize, to: isize) -> [f64; N] {
    let mut sum = [0.0; N];
    for values in (from..to).filter_map(|at| cell(cells, at)) {
        sum.iter_mut()
            .zip(values)
            .for_each(|(sum, value)| *sum += value);
    }
    sum.map(|sum| sum / (to - from) as f64)
}

fn average(cells: &[f64], from: isize, to: isize, nothing: f64) -> f64 {
    mean((0..(to - from) as usize).map(|i| cell(cells, from + i as isize).unwrap_or(nothing)))
}

/// How much more there is in so many sixteenths after one than before it.
fn rise(cells: &[f64], at: usize, by: isize, nothing: f64) -> f64 {
    let at = at as isize;
    average(cells, at, at + by, nothing) - average(cells, at - by, at, nothing)
}

impl Cells {
    const LEAD_SECS: f64 = 0.015;
    const NOTHING_DB: f64 = -30.0;

    fn new(song: &Song, kicks: &[Hit], snares: &[Hit]) -> Option<Self> {
        let beats: Vec<f64> = song.beats.iter().map(|&at| at.into()).collect();
        let gaps: Vec<f64> = beats.windows(2).map(|pair| pair[1] - pair[0]).collect();
        let mut gap = percentile(&gaps, 50.0);
        if gap < 0.05 {
            return None;
        }
        let (first, last) = (beats[0], beats[beats.len() - 1]);
        let before = (first / gap) as usize;
        let after = ((f64::from(song.duration) - last).max(0.0) / gap) as usize;
        let mut all: Vec<f64> = (1..=before).rev().map(|n| first - gap * n as f64).collect();
        all.extend(&beats);
        all.extend((1..=after).map(|n| last + gap * n as f64));
        let parts = if gap > 0.75 { 8 } else { 4 };
        if gap < 0.33 {
            all = all.iter().copied().skip(all.len() % 2).step_by(2).collect();
            gap *= 2.0;
        }
        let at: Vec<f64> = all
            .windows(2)
            .flat_map(|pair| {
                let (from, to) = (pair[0], pair[1]);
                (0..parts).map(move |part| from + (to - from) * part as f64 / parts as f64)
            })
            .collect();
        let beat = gap * 4.0 / parts as f64;
        let length = beat / 4.0;
        let mut edges: Vec<f64> = at.iter().map(|at| at - Self::LEAD_SECS).collect();
        edges.push(edges.last()? + length);

        let mut tones = averages(song, &edges, length, |segment, index| segment.tone(index));
        for index in 1..5 {
            let all: Vec<f64> = tones.iter().map(|tones| tones[index]).collect();
            let usual = percentile(&all, 50.0);
            tones.iter_mut().for_each(|tones| tones[index] -= usual);
        }
        let notes = averages(song, &edges, length, |segment, note| segment.pitch(note));

        let curve = song.loudness(0.0, song.duration);
        let place = |secs: f64| {
            let step = (secs / f64::from(Song::CURVE_STEP)).round();
            (step.max(0.0) as usize).min(curve.len())
        };
        let (mut level, mut peak) = (Vec::new(), Vec::new());
        for pair in edges.windows(2) {
            let (from, to) = (place(pair[0]), place(pair[1]));
            let db = |db: &f32| f64::from(db.max(SILENCE_DB)).max(-50.0);
            let part = &curve[from..to];
            level.push(if part.is_empty() {
                -50.0
            } else {
                mean(part.iter().map(db))
            });
            let part = &curve[from..to.max((from + 1).min(curve.len()))];
            peak.push(part.iter().map(db).fold(-50.0, f64::max));
        }
        let loud = percentile(&level, 85.0);
        level
            .iter_mut()
            .for_each(|db| *db = (*db - loud).clamp(-30.0, 10.0));
        peak.iter_mut()
            .for_each(|db| *db = (*db - loud).clamp(-30.0, 15.0));

        let on_cells = |hits: &mut dyn Iterator<Item = (f64, f64)>| -> Vec<f64> {
            let mut cells = vec![0.0; at.len()];
            for (hit, power) in hits {
                let near = at
                    .partition_point(|at| at + length / 2.0 < hit)
                    .min(at.len() - 1);
                if (at[near] - hit).abs() <= length / 2.0 + 1e-6 {
                    cells[near] = f64::max(cells[near], power);
                }
            }
            cells
        };
        let drums =
            |hits: &[Hit]| on_cells(&mut hits.iter().map(|&(at, power)| (at.into(), power.into())));
        let mut rows = vec![[0.0; 8]; at.len()];
        for (row, starts) in song.rhythm.iter().enumerate().take(8) {
            let starts = on_cells(&mut starts.iter().map(|&at| (at.into(), 1.0)));
            rows.iter_mut()
                .zip(starts)
                .for_each(|(cell, hit)| cell[row] = hit);
        }
        Some(Self {
            kicks: drums(kicks),
            snares: drums(snares),
            rows,
            level,
            peak,
            tones,
            notes,
            apart: parts / 2,
            beat,
            at,
        })
    }

    /// Everything a bar is made of, for comparing it with another one.
    fn look(&self, at: isize) -> [f64; 14] {
        const TONES: [f64; 4] = [12.0, 50.0, 45.0, 40.0];
        let Some(rows) = cell(&self.rows, at) else {
            return [0.0; 14];
        };
        let at = at as usize;
        std::array::from_fn(|index| match index {
            0..8 => rows[index] * 0.5,
            8 => self.kicks[at] * 1.5,
            9 => self.snares[at] * 1.5,
            _ => self.tones[at][index - 10] / TONES[index - 10],
        })
    }
}

/// Some numbers of the segments, for as long as each of them sounds in a sixteenth.
fn averages<const N: usize>(
    song: &Song,
    edges: &[f64],
    length: f64,
    value: impl Fn(&super::analysis::Segment, usize) -> f32,
) -> Vec<[f64; N]> {
    let segments = &song.segments;
    let end = |index: usize| -> f64 {
        let next = segments.get(index + 1).map(|segment| segment.start);
        next.unwrap_or_else(|| segments[index].end()).into()
    };
    let cells = edges.windows(2).map(|pair| {
        let mut sum = [0.0; N];
        let first = segments.partition_point(|segment| f64::from(segment.start) <= pair[0]);
        let sounding = segments.iter().enumerate().skip(first.saturating_sub(1));
        for (index, segment) in sounding {
            let start = f64::from(segment.start);
            if start >= pair[1] {
                break;
            }
            let secs = (end(index).min(pair[1]) - start.max(pair[0])).max(0.0);
            for (at, sum) in sum.iter_mut().enumerate() {
                *sum += f64::from(value(segment, at)) * secs / length;
            }
        }
        sum
    });
    cells.collect()
}

/// How likely each half beat is a landing, and when that is.
fn by_sixteenths(song: &Song, kicks: &[Hit], snares: &[Hit]) -> Option<Vec<(f64, f64)>> {
    /// Spotify's beats are a little late.
    const LATE_SECS: f64 = 0.011;
    let cells = Cells::new(song, kicks, snares)?;
    let places: Vec<usize> = (0..cells.at.len()).step_by(cells.apart).collect();
    let nothing = Cells::NOTHING_DB;
    let notes: Vec<[f64; 12]> = cells
        .notes
        .iter()
        .map(|notes| {
            let size = notes.iter().map(|note| note * note).sum::<f64>().sqrt();
            notes.map(|note| note / size.max(1e-6))
        })
        .collect();
    let high: Vec<f64> = cells
        .rows
        .iter()
        .map(|rows| mean(rows[5..].iter().copied()))
        .collect();
    let tone =
        |index: usize| -> Vec<f64> { cells.tones.iter().map(|tones| tones[index]).collect() };
    let (deep, middle, sharp) = (tone(2), tone(3), tone(4));
    let looks: Vec<[f64; 14]> = (0..cells.at.len())
        .map(|at| cells.look(at as isize))
        .collect();
    // How far two bars are from each other, sixteenth by sixteenth.
    let bars_differ = |a: isize, b: isize| {
        let differ = |at: isize| {
            let of = |at| cell(&looks, at).unwrap_or([0.0; 14]);
            let (a, b) = (of(a + at), of(b + at));
            mean(a.iter().zip(&b).map(|(a, b)| (a - b).powi(2)))
        };
        mean((0..16_i32).map(|at| differ(at as isize))).sqrt()
    };

    let on_places =
        |of: &dyn Fn(usize) -> f64| -> Vec<f64> { places.iter().map(|&at| of(at)).collect() };
    let harmony = on_places(&|at| {
        let at = at as isize;
        harmony_change(&over(&notes, at, at + 4), &over(&notes, at - 4, at))
    });
    // The bars that come are like each other, and the one before is not like them.
    let new_pattern = on_places(&|at| {
        let at = at as isize;
        let before = [0, 16, 32].map(|after| bars_differ(at - 16, at + after));
        let after = [(0, 16), (0, 32), (16, 32)].map(|(a, b)| bars_differ(at + a, at + b));
        (before.iter().sum::<f64>() - after.iter().sum::<f64>()) / 3.0
    });
    let snare = |by: isize| on_places(&|at| cell(&cells.snares, at as isize + by).unwrap_or(0.0));
    let (snare_before, snare_after) = (snare(-4), snare(4));
    let kick = on_places(&|at| cells.kicks[at]);
    let louder = on_places(&|at| rise(&cells.peak, at, 4, nothing));

    let bar = (16 / cells.apart) as isize;
    // What usually happens so many bars away, compared with other places around.
    let usually = |values: &[f64], bars: isize, than: isize, reach: isize| -> Vec<f64> {
        let average = |place: usize, every: isize| {
            let away = (-reach..=reach)
                .step_by(every as usize)
                .filter(|&by| by != 0);
            let there = away.filter_map(|by| cell(values, place as isize + by));
            let there: Vec<f64> = there.map(|value| value.clamp(-5.0, 5.0)).collect();
            mean(there.into_iter())
        };
        (0..values.len())
            .map(|place| average(place, bars) - average(place, than))
            .collect()
    };
    let in_bar = |values: &[f64]| usually(values, bar, 1, 8 * bar);
    let in_two = |values: &[f64]| usually(values, 2 * bar, bar, 16 * bar);
    let usual = [
        in_bar(&harmony),
        in_two(&harmony),
        in_bar(&kick),
        in_bar(&snare_after),
        in_bar(&snare_before),
        in_bar(&louder),
        in_two(&new_pattern),
    ];
    let score = |place: usize| {
        let at = places[place];
        let sections = song.sections.iter();
        let off = sections.map(|&section| (cells.at[at] - f64::from(section)).abs());
        let off = off.fold(f64::INFINITY, f64::min);
        let here = [
            rise(&cells.kicks, at, 16, 0.0),
            rise(&cells.snares, at, 16, 0.0),
            rise(&high, at, 16, 0.0),
            rise(&cells.level, at, 2, nothing),
            rise(&cells.level, at, 4, nothing),
            rise(&cells.level, at, 32, nothing),
            rise(&deep, at, 2, 0.0),
            rise(&middle, at, 2, 0.0),
            rise(&deep, at, 32, 0.0),
            rise(&sharp, at, 64, 0.0),
            snare_before[place],
            new_pattern[place],
            (-off / cells.beat / 2.0).exp(),
        ];
        let asked = here
            .into_iter()
            .chain(usual.iter().map(|values| values[place]));
        SIXTEENTHS_BASE
            + asked
                .zip(SIXTEENTHS)
                .map(|(value, worth)| value * worth)
                .sum::<f64>()
    };
    let scores = (0..places.len()).map(|place| (cells.at[places[place]] - LATE_SECS, score(place)));
    Some(scores.collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// So many bars of the same drums, each one written as eight half beats.
    fn drums(parts: &[(usize, &str)]) -> (Vec<f64>, Vec<f64>) {
        let steps = |hit: char| -> Vec<f64> {
            let bars = parts.iter().map(|(bars, bar)| bar.repeat(*bars));
            let all = bars.collect::<String>();
            all.chars().map(|step| f64::from(step == hit)).collect()
        };
        (steps('k'), steps('s'))
    }

    fn lands_on(parts: &[(usize, &str)], bar: usize) -> Option<usize> {
        let (kicks, snares) = drums(parts);
        let bars: Vec<(usize, f64)> = (0..kicks.len() / BAR).map(|bar| (bar * BAR, 1.0)).collect();
        after_fill(&kicks, &snares, &bars, bar)
    }

    #[test]
    fn the_song_lands_when_the_fill_is_over() {
        const GROOVE: &str = "k.s.k.s.";
        const QUIET: &str = "........";
        let song = |fill| [(8, QUIET), (1, fill), (12, GROOVE)];
        // The drums start and the song is there.
        assert_eq!(lands_on(&song(GROOVE), 8), Some(8));
        // They only roll towards it.
        assert_eq!(lands_on(&song("k.k.k.k."), 8), Some(9));
        // Without the kicks of a fill it is just a landing with fewer drums.
        assert_eq!(lands_on(&song("k......."), 8), Some(8));
        // Nobody can say how long this one is.
        assert_eq!(
            lands_on(&[(8, QUIET), (2, "kkkkkkkk"), (12, "k.......")], 8),
            None
        );
    }

    #[test]
    fn landings_make_others_likely_a_phrase_away() {
        let mut scores = vec![-6.0; 65];
        for bar in (0..65).step_by(8) {
            scores[bar] = 1.0;
        }
        scores[32] = -3.0;
        scores[35] = -3.0;
        let scores = by_phrase(&scores);
        assert!(
            scores[32] > scores[35] + 1.0,
            "{} {}",
            scores[32],
            scores[35]
        );
    }

    #[test]
    fn before_and_after_the_song_there_is_nothing() {
        let cells = [1.0, 1.0, 1.0, 3.0];
        assert_eq!(rise(&cells, 0, 2, 0.0), 1.0);
        assert_eq!(rise(&cells, 3, 1, 0.0), 2.0);
        assert_eq!(rise(&cells, 4, 1, -30.0), -33.0);
        assert_eq!(cell(&cells, -1), None);
    }
}
