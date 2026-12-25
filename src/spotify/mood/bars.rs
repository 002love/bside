//! Where the bars of a song start.
//!
//! Spotify names bars too, but the first beat of them is the right one in less than half of the
//! songs. What gives it away is that the harmony changes there and a kick is hit, while the snare
//! comes later. All of that is asked of every half beat, and the one place in the bar is kept that
//! fits the whole song best.

use super::{analysis::Song, hits::Hit};

/// Half beats in a bar of four.
pub const BAR: usize = 8;
/// Loudness, the tone without its first number, and the twelve notes.
const SOUND: usize = 24;
const TONES: std::ops::Range<usize> = 1..12;
const NOTES: std::ops::Range<usize> = 12..24;
/// A segment starts a little before what one hears.
const LEAD_SECS: f64 = 0.02;
/// What it costs to give up a place in the bar, and where Spotify's beats slip by half of one.
const JUMP: f64 = 6.0;
const JUMP_AT_SLIP: f64 = 1.0;

/// How much the harmony changes over so many half beats, compared with the rest of the song.
const HARMONY: [(usize, f64); 3] = [(2, 0.8639), (4, 1.3874), (8, 0.5721)];
const TONE_OVER_4: f64 = 0.487;
/// Hits so many half beats after the start of the bar speak for it, or against it.
const KICKS: [(usize, f64); 3] = [(0, 1.2271), (1, -0.5827), (4, -0.4597)];
const SNARES: [(usize, f64); 4] = [(0, -0.8336), (2, 0.7531), (4, 1.2957), (6, 0.7236)];
const ON_BEAT: f64 = 0.6041;

pub type Sound = [f64; SOUND];

/// The song in half beats, from its first second to its last.
pub struct Steps {
    pub at: Vec<f64>,
    /// How hard a drum is hit on each of them.
    pub kicks: Vec<f64>,
    pub snares: Vec<f64>,
    /// Whether something starts in each part of the sound, from the lowest.
    pub rows: Vec<[f64; 8]>,
    /// How far each number of the tone spreads over the song.
    pub spread: [f64; 12],
    pub loud: f64,
    is_beat: Vec<bool>,
    /// From one to the next.
    pub length: Vec<f64>,
    starts: Vec<f64>,
    sums: Vec<Sound>,
}

/// The number so many percent of the others are below, between two of them if need be.
pub fn percentile(values: &[f64], percent: f64) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let Some(last) = sorted.len().checked_sub(1) else {
        return 0.0;
    };
    let place = last as f64 * percent / 100.0;
    let below = place as usize;
    let above = (below + 1).min(last);
    sorted[below] + (sorted[above] - sorted[below]) * (place - below as f64)
}

/// Nothing if there are none.
pub fn mean(values: impl Iterator<Item = f64>) -> f64 {
    let (sum, count) = values.fold((0.0, 0.0), |(sum, count), value| (sum + value, count + 1.0));
    sum / f64::max(count, 1.0)
}

/// How far two mixes of notes are from being the same, from 0 to 1.
pub fn harmony_change(a: &[f64], b: &[f64]) -> f64 {
    let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>();
    1.0 - dot(a, b) / (dot(a, a).sqrt() * dot(b, b).sqrt()).max(1e-6)
}

/// Spotify counts from the first beat it is sure of to the last one, the song is longer.
fn half_beats(beats: &[f64], duration: f64) -> (Vec<f64>, usize) {
    let mut at: Vec<f64> = beats
        .windows(2)
        .flat_map(|pair| [pair[0], (pair[0] + pair[1]) / 2.0])
        .collect();
    at.extend(beats.last());
    let usual = |part: &[f64]| {
        let gaps: Vec<f64> = part.windows(2).map(|pair| pair[1] - pair[0]).collect();
        percentile(&gaps, 50.0).max(0.05)
    };
    let near = at.len().min(32);
    let (first_gap, last_gap) = (usual(&at[..near]), usual(&at[at.len() - near..]));
    let (first, last) = (at[0], at[at.len() - 1]);
    let before = ((first + 0.02).max(0.0) / first_gap) as usize;
    let after = ((duration - last - 0.05).max(0.0) / last_gap) as usize;
    let lead = (1..=before)
        .rev()
        .map(|count| first - first_gap * count as f64);
    let all = lead
        .chain(at)
        .chain((1..=after).map(|count| last + last_gap * count as f64));
    (all.collect(), before)
}

impl Steps {
    /// Needs what [`super::groove::find_groove`] needs, and enough beats to see bars in them.
    pub fn new(song: &Song, kicks: &[Hit], snares: &[Hit]) -> Option<Self> {
        if song.beats.len() < 32 || song.rhythm.len() != 8 {
            return None;
        }
        let beats: Vec<f64> = song.beats.iter().map(|&at| at.into()).collect();
        let (at, before) = half_beats(&beats, song.duration.into());
        let count = at.len();
        let length: Vec<f64> = (0..count)
            .map(|i| {
                let (from, to) = (i.saturating_sub(1), (i + 1).min(count - 1));
                (at[to] - at[from]) / (to - from) as f64
            })
            .collect();
        // The hardest hit that belongs to each step.
        let on_steps = |hits: &[Hit]| -> Vec<f64> {
            at.iter()
                .zip(&length)
                .map(|(at, length)| {
                    let reach = (length / 4.0).min(0.055);
                    let first = hits.partition_point(|hit| f64::from(hit.0) < at - reach);
                    hits[first..]
                        .iter()
                        .take_while(|hit| f64::from(hit.0) < at + reach)
                        .fold(0.0, |power, hit| f64::max(power, hit.1.into()))
                })
                .collect()
        };
        let mut rows = vec![[0.0; 8]; count];
        for (row, starts) in song.rhythm.iter().enumerate() {
            let starts: Vec<Hit> = starts.iter().map(|&at| (at, 1.0)).collect();
            for (step, hit) in rows.iter_mut().zip(on_steps(&starts)) {
                step[row] = hit;
            }
        }

        let mut sums = vec![[0.0; SOUND]];
        let mut levels = Vec::new();
        for segment in &song.segments {
            let notes: [f64; 12] = std::array::from_fn(|note| segment.pitch(note).into());
            let size = notes.iter().map(|note| note * note).sum::<f64>().sqrt();
            let level = f64::from(segment.loudness_max).clamp(-60.0, 0.0);
            levels.push(level);
            let mut sum = sums[sums.len() - 1];
            for (index, sum) in sum.iter_mut().enumerate() {
                let value = match index {
                    0 => level,
                    1..12 => segment.tone(index).into(),
                    _ => notes[index - 12] / size.max(1e-6),
                };
                *sum += value * f64::from(segment.duration);
            }
            sums.push(sum);
        }
        let last = song.segments.last()?;
        let starts = song.segments.iter().map(|segment| segment.start.into());
        let spread = std::array::from_fn(|index| {
            let tones = || {
                song.segments
                    .iter()
                    .map(|segment| f64::from(segment.tone(index)))
            };
            let middle = mean(tones());
            mean(tones().map(|tone| (tone - middle).powi(2))).sqrt()
        });
        Some(Self {
            kicks: on_steps(kicks),
            snares: on_steps(snares),
            rows,
            spread,
            loud: percentile(&levels, 80.0),
            is_beat: (0..count).map(|i| i.abs_diff(before) % 2 == 0).collect(),
            length,
            starts: starts.chain([last.end().into()]).collect(),
            sums,
            at,
        })
    }

    pub fn len(&self) -> usize {
        self.at.len()
    }

    /// The time so many steps later, as far as the song goes.
    pub fn away(&self, step: usize, by: isize) -> f64 {
        self.at[step.saturating_add_signed(by).min(self.len() - 1)]
    }

    fn sum_until(&self, at: f64) -> Sound {
        let last = self.starts.len() - 1;
        let at = at.clamp(self.starts[0], self.starts[last]);
        let next = self
            .starts
            .partition_point(|&start| start <= at)
            .clamp(1, last);
        let (from, to) = (self.starts[next - 1], self.starts[next]);
        let share = (at - from) / (to - from).max(1e-9);
        std::array::from_fn(|i| {
            self.sums[next - 1][i] + (self.sums[next][i] - self.sums[next - 1][i]) * share
        })
    }

    /// How it sounds on average from one step to another, counted from a third.
    pub fn sound(&self, step: usize, from: isize, to: isize) -> Sound {
        let from = self.away(step, from) - LEAD_SECS;
        let to = self.away(step, to) - LEAD_SECS;
        let (start, end) = (self.sum_until(from), self.sum_until(to));
        std::array::from_fn(|i| (end[i] - start[i]) / (to - from).max(1e-3))
    }

    /// How differently it sounds in the steps after one than in as many before.
    pub fn tone_change(&self, step: usize, over: isize) -> f64 {
        let (before, after) = (self.sound(step, -over, 0), self.sound(step, 0, over));
        let moved = TONES.map(|i| ((after[i] - before[i]) / (self.spread[i] + 1e-6)).powi(2));
        mean(moved).sqrt()
    }

    /// Four bars either side say whether Spotify's beats have slipped by half of one. Above zero
    /// they are too slow.
    fn slips(&self) -> Vec<f64> {
        const AROUND: usize = 40;
        const NEAR: usize = 12;
        let count = self.len();
        let gap = |i: usize| self.at[(i + 1).min(count - 1)] - self.at[i.min(count - 2)];
        let gaps: Vec<f64> = (0..count)
            .map(|i| {
                if i + 1 < count {
                    gap(i)
                } else {
                    gap(count - 2)
                }
            })
            .collect();
        let mut sums = vec![0.0];
        for i in 0..count {
            let around: Vec<f64> = (0..=2 * AROUND)
                .map(|k| gaps[(i + k).saturating_sub(AROUND).min(count - 1)])
                .collect();
            sums.push(sums[i] + gaps[i] / percentile(&around, 50.0).max(1e-6) - 1.0);
        }
        (0..count)
            .map(|i| sums[(i + NEAR).min(count)] - sums[i.saturating_sub(NEAR)])
            .collect()
    }
}

/// The start of every bar, as an index into [`Steps`], and how much better this place in the bar
/// is around there than the best of the other seven.
pub fn find_bars(steps: &Steps) -> Vec<(usize, f64)> {
    let scores = ones(steps);
    let places = places_in_bar(&scores, &steps.slips());
    let bars = (0..steps.len()).filter(|&step| places[step] == 0);
    bars.map(|step| (step, clearness(&scores, step))).collect()
}

/// How much each step sounds like the first one of a bar.
fn ones(steps: &Steps) -> Vec<f64> {
    let count = steps.len();
    // Compared with the rest of the song.
    let compared = |values: Vec<f64>| -> Vec<f64> {
        let middle = mean(values.iter().copied());
        let spread = mean(values.iter().map(|value| (value - middle).powi(2))).sqrt() + 1e-6;
        let values = values.into_iter().map(|value| (value - middle) / spread);
        values.collect()
    };
    let mut scores = vec![0.0; count];
    let mut add = |values: &[f64], weight: f64| {
        for (score, value) in scores.iter_mut().zip(values) {
            *score += value * weight / BAR as f64;
        }
    };
    for (over, weight) in HARMONY {
        let over = over as isize;
        let change = |step| {
            let (before, after) = (steps.sound(step, -over, 0), steps.sound(step, 0, over));
            harmony_change(&before[NOTES], &after[NOTES])
        };
        add(&compared((0..count).map(change).collect()), weight);
    }
    let tone = (0..count).map(|step| steps.tone_change(step, 4)).collect();
    add(&compared(tone), TONE_OVER_4);
    let on_beat = steps.is_beat.iter().map(|&is_beat| f64::from(is_beat));
    add(&compared(on_beat.collect()), ON_BEAT);
    for (hits, weights) in [(&steps.kicks, &KICKS[..]), (&steps.snares, &SNARES[..])] {
        let hits = compared(hits.clone());
        for &(later, weight) in weights {
            add(&hits[later..], weight);
        }
    }
    scores
}

/// The way through the song on which the first steps of the bars fit best, without changing the
/// count more often than the song does. Zero is the first step.
fn places_in_bar(scores: &[f64], slips: &[f64]) -> Vec<usize> {
    let count = scores.len();
    let around = |step: usize| {
        let near = &scores[step.saturating_sub(4)..(step + 4).min(count)];
        near.iter().sum::<f64>() / BAR as f64
    };
    let mut best = [0.0; BAR];
    best[0] = scores[0] - around(0);
    let mut came_from = vec![[0; BAR]; count];
    let highest =
        |of: &[f64; BAR]| (0..BAR).fold(0, |top, p| if of[p] > of[top] { p } else { top });
    for step in 1..count {
        let slip = ((slips[step].abs() - 0.35) / 0.45).clamp(0.0, 1.0);
        let top = highest(&best);
        let mut now = [0.0; BAR];
        for place in 0..BAR {
            let before = (place + BAR - 1) % BAR;
            let mut way = (best[before], before);
            let mut or = |score: f64, from: usize| {
                if score > way.0 {
                    way = (score, from);
                }
            };
            or(best[top] - JUMP, top);
            if slip > 0.0 {
                let from = if slips[step] > 0.0 {
                    before + BAR - 1
                } else {
                    before + 1
                } % BAR;
                or(best[from] - (JUMP - (JUMP - JUMP_AT_SLIP) * slip), from);
            }
            (now[place], came_from[step][place]) = way;
        }
        now[0] += scores[step] - around(step);
        best = now;
    }
    let mut place = highest(&best);
    let mut places = vec![0; count];
    for step in (0..count).rev() {
        places[step] = place;
        place = came_from[step][place];
    }
    places
}

fn clearness(scores: &[f64], step: usize) -> f64 {
    const AROUND: usize = 16 * BAR;
    let mut sums = [(0.0, 0.0); BAR];
    let from = step.saturating_sub(AROUND);
    for (at, score) in scores.iter().enumerate().skip(from) {
        if at > step + AROUND {
            break;
        }
        let place = (at + AROUND - step) % BAR;
        sums[place].0 += score;
        sums[place].1 += 1.0;
    }
    let of = |place: usize| sums[place].0 / f64::max(sums[place].1, 1.0);
    of(0) - (1..BAR).map(of).fold(f64::NEG_INFINITY, f64::max)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Scores that are high on the first step of every bar, which starts at the third one.
    fn scores(count: usize) -> Vec<f64> {
        let is_one = |step: usize| step % BAR == 3;
        (0..count).map(|step| f64::from(is_one(step))).collect()
    }

    fn starts(places: &[usize]) -> Vec<usize> {
        let steps = 0..places.len();
        steps.filter(|&step| places[step] == 0).collect()
    }

    #[test]
    fn the_count_that_fits_the_whole_song_wins() {
        let mut scores = scores(80);
        // One bar says something else, and that is not enough.
        scores[35] = 0.0;
        scores[37] = 2.0;
        let places = places_in_bar(&scores, &[0.0; 80]);
        assert_eq!(starts(&places)[..5], [3, 11, 19, 27, 35]);
        assert!(clearness(&scores, 19) > 0.6);
        assert!(clearness(&scores, 21) < -0.5);
    }

    #[test]
    fn half_a_beat_that_spotify_lost_is_counted_again() {
        // From step 40 on, everything comes one step earlier.
        let mut scores = scores(121);
        scores.remove(40);
        let mut slips = [0.0; 120];
        slips[38..43].fill(1.0);
        let places = places_in_bar(&scores, &slips);
        assert_eq!(
            starts(&places),
            (3..40)
                .step_by(8)
                .chain((42..120).step_by(8))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn half_beats_reach_both_ends_of_the_song() {
        let beats: Vec<f64> = (0..40).map(|beat| 1.1 + f64::from(beat) * 0.5).collect();
        let (at, before) = half_beats(&beats, 22.0);
        assert_eq!(before, 4);
        assert!((at[0] - 0.1).abs() < 1e-9 && (at[4] - 1.1).abs() < 1e-9);
        assert!(at[at.len() - 1] > 21.6 && at[at.len() - 1] < 22.0);
    }

    #[test]
    fn small_helpers() {
        assert_eq!(percentile(&[4.0, 0.0, 2.0], 75.0), 3.0);
        assert_eq!((percentile(&[], 50.0), mean([].into_iter())), (0.0, 0.0));
        assert!(harmony_change(&[1.0, 0.0], &[2.0, 0.0]).abs() < 1e-9);
        assert_eq!(harmony_change(&[1.0, 0.0], &[0.0, 1.0]), 1.0);
    }
}
