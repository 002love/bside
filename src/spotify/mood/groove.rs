//! Which drum is hit on which step of the beat, once the beat is known.
//!
//! Every beat has four steps, and each of them is asked the same: what starts here, how the song
//! sounds here, what it does at the same place in the bars around, and what a beat earlier and
//! later. A voice may be as loud and as sharp as a snare, but it does not come back to the same
//! step for eight bars, and it does not leave the beat next to it to the kick.
//!
//! What each answer is worth was found by comparing 21 songs with their drums alone, separated
//! from the previews. It is one sum per step, nothing is learned while bside runs.

use super::{
    analysis::{Song, nearest, percentile, ramp},
    hits::{Hit, SEGMENT_LEAD_SECS, best_apart},
};

const STEPS: usize = 4;
/// A bar of four beats.
const BAR: isize = 4 * STEPS as isize;
/// The same place this many bars away.
const BARS_AWAY: [isize; 8] = [-4, -3, -2, -1, 1, 2, 3, 4];
/// What starts this close to a step belongs to it.
const REACH_SECS: f32 = 0.035;
/// How much the bars around have to say about whether something is hit, next to the step itself.
const PATTERN_SHARE: f32 = 0.3;
/// A flash at the side has to be sure. The light on the floor may also follow the bass.
const SNARE_LIMIT: f32 = 0.0;
const KICK_LIMIT: f32 = -0.4;

const ROWS: usize = 8;
const NOTES: usize = 12;
const TONES: usize = 12;
/// Where in [`Answers`] the tone starts, and where it says how loud the song is.
const TONE: usize = ROWS + 7;
const LOUD: usize = ROWS + 5;
/// The parts of the sound something may start in, seven more about it, and its tone.
const ASKED: usize = TONE + TONES;
type Answers = [f32; ASKED];

/// In the order of [`answers`]: what each one is worth here, on average in the bars around, and
/// in the beats before and after.
struct Weights {
    base: f32,
    here: Answers,
    bars: Answers,
    next: Answers,
    /// On the beat, and on each of the steps after it.
    place: [f32; STEPS],
}

const KICK: Weights = Weights {
    base: -3.389,
    here: [
        0.475, -0.078, -0.025, -0.201, 0.246, -0.046, 0.003, 0.100, 0.136, 0.042, 0.437, -0.240,
        -0.096, 0.529, 2.427, 0.464, -0.139, -0.551, -0.166, -0.362, -0.103, 0.296, 0.020, 0.074,
        0.124, -0.091, 0.008,
    ],
    bars: [
        0.918, -0.598, 0.621, -0.459, 0.426, -0.074, -0.047, 0.149, 0.194, 0.384, 0.454, -0.859,
        -0.784, -0.330, 2.880, -0.080, -0.011, 0.018, -0.134, -0.042, -0.104, 0.069, 0.025, 0.079,
        0.427, -0.165, 0.206,
    ],
    next: [
        1.034, -0.519, 0.088, -0.074, 0.827, -0.172, -0.661, 0.714, 0.235, 0.278, 0.133, -1.373,
        1.029, -0.648, -2.341, -0.055, -0.042, -0.495, -0.240, 0.103, 0.347, 0.335, 0.056, -0.162,
        0.036, -0.651, 0.246,
    ],
    place: [0.112, -0.353, 0.397, -0.156],
};

const SNARE: Weights = Weights {
    base: -11.796,
    here: [
        0.609, 0.074, 0.140, 0.391, 0.320, 0.338, 0.295, 0.186, 0.655, 0.045, -0.246, 0.812, 0.850,
        2.784, 1.474, 0.431, 0.161, -0.327, -0.160, -0.124, 0.030, 0.151, 0.069, -0.008, -0.089,
        -0.032, 0.215,
    ],
    bars: [
        0.849, -0.298, 0.240, 0.413, 0.115, 0.623, 0.516, 0.053, 0.470, 0.171, -0.404, 0.376,
        1.457, 1.091, 1.044, -0.161, 0.261, 0.050, 0.121, 0.158, 0.140, -0.227, 0.153, -0.165,
        -0.375, 0.230, 0.214,
    ],
    next: [
        0.421, -0.676, -0.354, 0.672, 0.306, 0.368, -0.734, -0.721, -0.092, -0.228, -1.003, 0.941,
        0.547, 1.016, 3.787, 0.357, 0.047, -0.073, -0.597, 0.100, 0.484, 0.363, 0.367, -0.086,
        0.257, 0.380, 0.648,
    ],
    place: [0.166, 0.035, -0.414, 0.213],
};

struct Step {
    /// The exact time of what starts here, or of the step if nothing does.
    at: f32,
    /// Above zero it is more likely hit than not.
    kick: f32,
    snare: f32,
    /// Compared with the loud parts of the song.
    loud: f32,
}

pub struct Groove {
    steps: Vec<Step>,
    /// Between two beats, in seconds.
    pub gap: f32,
}

/// Needs the beats of [`super::hits::find_beats`] and everything the analysis can say. Without
/// that, only what starts by itself can be looked at, see [`super::hits::find_drums`].
pub fn find_groove(song: &Song, beats: &[f32]) -> Option<Groove> {
    let is_whole = song.rhythm.len() == ROWS
        && song
            .segments
            .iter()
            .all(|segment| segment.pitches.len() == NOTES && segment.timbre.len() == TONES);
    if !is_whole || beats.len() < 16 {
        return None;
    }
    let gaps: Vec<f32> = beats.windows(2).map(|pair| pair[1] - pair[0]).collect();
    let gap = percentile(&gaps, 50.0).max(0.1);
    let beats = carried_on(beats, gap, song.duration);
    let times: Vec<f32> = beats
        .windows(2)
        .flat_map(|pair| {
            (0..STEPS).map(|step| pair[0] + (pair[1] - pair[0]) * step as f32 / STEPS as f32)
        })
        .collect();
    let asked = answers(song, &times);
    let kicks = with_pattern(&asked, &KICK);
    let snares = with_pattern(&asked, &SNARE);

    let mut starts = song.rhythm.concat();
    starts.sort_by(f32::total_cmp);
    let steps = times
        .iter()
        .enumerate()
        .map(|(index, &time)| Step {
            at: exact_time(song, &starts, time),
            kick: kicks[index],
            snare: snares[index],
            loud: asked[index][LOUD],
        })
        .collect();
    Some(Groove { steps, gap })
}

impl Groove {
    pub fn kicks(&self) -> Vec<Hit> {
        self.hits(KICK_LIMIT, |step| step.kick)
    }

    pub fn snares(&self) -> Vec<Hit> {
        self.hits(SNARE_LIMIT, |step| step.snare)
    }

    /// What is only just likely gets less light than what is sure.
    fn hits(&self, limit: f32, score: fn(&Step) -> f32) -> Vec<Hit> {
        let scored: Vec<(f32, f32)> = self.steps.iter().map(|s| (s.at, score(s))).collect();
        best_apart(&scored, limit)
            .into_iter()
            .map(|index| {
                let step = &self.steps[index];
                let sure = (0.4 + 0.2 * score(step)).clamp(0.4, 1.0);
                (step.at, sure * (0.5 + 0.5 * step.loud.clamp(0.15, 1.0)))
            })
            .collect()
    }

    /// The beats something is probably hit on, with the exact time of it, and whether it is more
    /// likely than not.
    pub fn hit_beats(&self) -> impl Iterator<Item = (f32, bool)> {
        self.steps
            .iter()
            .step_by(STEPS)
            .map(|step| (step.at, step.kick.max(step.snare)))
            .filter(|(_, score)| *score > KICK_LIMIT)
            .map(|(at, score)| (at, score > 0.0))
    }

    /// Whether the drums play for a good part of the song.
    pub fn has_drums(&self) -> bool {
        const PART_SECS: f32 = 8.0;
        const ENOUGH: usize = 4;
        const SHARE: f32 = 0.15;
        let snares = self.snares();
        let end = self.steps.last().map_or(0.0, |step| step.at);
        let parts = (end / PART_SECS) as usize;
        let with_drums = (0..parts)
            .filter(|&part| {
                let from = part as f32 * PART_SECS;
                let first = snares.partition_point(|&(at, _)| at < from);
                let last = snares.partition_point(|&(at, _)| at < from + PART_SECS);
                last - first >= ENOUGH
            })
            .count();
        parts > 0 && with_drums as f32 >= SHARE * parts as f32
    }
}

/// Spotify counts from the first beat it is sure of to the last one, the song is longer.
fn carried_on(beats: &[f32], gap: f32, duration: f32) -> Vec<f32> {
    let (first, last) = (beats[0], beats[beats.len() - 1]);
    let mut all: Vec<f32> = (1..)
        .map(|count| first - count as f32 * gap)
        .take_while(|&beat| beat > 0.0)
        .collect();
    all.reverse();
    all.extend(beats);
    all.extend(
        (1..)
            .map(|count| last + count as f32 * gap)
            .take_while(|&beat| beat < duration),
    );
    all
}

/// What the analysis says about every step.
fn answers(song: &Song, times: &[f32]) -> Vec<Answers> {
    let segments = &song.segments;
    let peaks: Vec<f32> = segments.iter().map(|s| s.loudness_max).collect();
    let loud = percentile(&peaks, 90.0);
    // The tone is compared with the rest of the song.
    let usual: [(f32, f32); TONES] = std::array::from_fn(|index| {
        let tones: Vec<f32> = segments.iter().map(|s| s.tone(index)).collect();
        let count = tones.len().max(1) as f32;
        let mean = tones.iter().sum::<f32>() / count;
        let spread = tones.iter().map(|tone| (tone - mean).powi(2)).sum::<f32>() / count;
        (percentile(&tones, 50.0), spread.sqrt() + 1e-6)
    });
    times
        .iter()
        .map(|&time| {
            let mut answers = [0.0; ASKED];
            for (row, hits) in song.rhythm.iter().enumerate() {
                answers[row] = f32::from(nearest(hits, time) < REACH_SECS);
            }
            let rows = answers[..ROWS].iter().sum::<f32>() / ROWS as f32;
            let starting = starting_near(song, time);
            let segment = &segments[starting.unwrap_or_else(|| song.segment_at(time + 0.03))];
            let starts = f32::from(starting.is_some());
            let flat = segment.pitches.iter().sum::<f32>() / NOTES as f32;
            answers[ROWS..TONE].copy_from_slice(&[
                rows,
                starts,
                starts * segment.confidence.clamp(0.0, 1.0),
                starts * (segment.rise() / 20.0).clamp(0.0, 1.5),
                starts * (1.0 - ramp(0.0, 0.1, segment.loudness_max_time)),
                (1.0 + (segment.loudness_max - loud) / 15.0).clamp(0.0, 1.2),
                flat,
            ]);
            for (index, (middle, spread)) in usual.iter().enumerate() {
                answers[TONE + index] = ((segment.tone(index) - middle) / spread).clamp(-3.0, 3.0);
            }
            answers
        })
        .collect()
}

/// The segment that starts at a step, if one does.
fn starting_near(song: &Song, time: f32) -> Option<usize> {
    let off = |index: usize| (song.segments[index].start + SEGMENT_LEAD_SECS - time).abs();
    let after = song
        .segments
        .partition_point(|segment| segment.start + SEGMENT_LEAD_SECS < time);
    let near = after.saturating_sub(1)..(after + 1).min(song.segments.len());
    near.min_by(|&a, &b| off(a).total_cmp(&off(b)))
        .filter(|&index| off(index) < REACH_SECS)
}

fn exact_time(song: &Song, starts: &[f32], time: f32) -> f32 {
    let first = starts.partition_point(|&start| start < time - REACH_SECS);
    let last = starts.partition_point(|&start| start <= time + REACH_SECS);
    if first < last {
        return percentile(&starts[first..last], 50.0);
    }
    starting_near(song, time).map_or(time, |index| song.segments[index].start + SEGMENT_LEAD_SECS)
}

/// The average of some steps, as far as the song has them.
fn average<const N: usize>(
    all: &[[f32; N]],
    from: usize,
    away: impl Iterator<Item = isize>,
) -> Option<[f32; N]> {
    let mut sum = [0.0; N];
    let mut count = 0.0;
    for away in away {
        let there = from.checked_add_signed(away).and_then(|at| all.get(at));
        if let Some(values) = there {
            count += 1.0;
            sum.iter_mut()
                .zip(values)
                .for_each(|(sum, value)| *sum += value);
        }
    }
    (count > 0.0).then(|| sum.map(|value| value / count))
}

fn with_pattern(asked: &[Answers], weights: &Weights) -> Vec<f32> {
    let worth = |answers: &Answers, weights: &Answers| -> f32 {
        answers
            .iter()
            .zip(weights)
            .map(|(a, weight)| a * weight)
            .sum()
    };
    let in_bars = |at: usize, off: isize| {
        let here = (off != 0).then_some(off);
        average(
            asked,
            at,
            BARS_AWAY.iter().map(|bars| bars * BAR + off).chain(here),
        )
    };
    let scores: Vec<[f32; 1]> = (0..asked.len())
        .map(|at| {
            let mut score = weights.base + weights.place[at % STEPS];
            score += worth(&asked[at], &weights.here);
            if let Some(bars) = in_bars(at, 0) {
                score += worth(&bars, &weights.bars);
            }
            let beat = STEPS as isize;
            if let (Some(before), Some(after)) = (in_bars(at, -beat), in_bars(at, beat)) {
                score += (worth(&before, &weights.next) + worth(&after, &weights.next)) / 2.0;
            }
            [score]
        })
        .collect();
    (0..scores.len())
        .map(|at| {
            let bars = average(&scores, at, BARS_AWAY.iter().map(|bars| bars * BAR));
            scores[at][0] * (1.0 - PATTERN_SHARE) + bars.map_or(0.0, |bars| bars[0]) * PATTERN_SHARE
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn groove(scores: &[(f32, f32)]) -> Groove {
        let steps = scores
            .iter()
            .enumerate()
            .map(|(index, &(kick, snare))| Step {
                at: index as f32 * 0.125,
                kick,
                snare,
                loud: 1.0,
            });
        Groove {
            steps: steps.collect(),
            gap: 0.5,
        }
    }

    #[test]
    fn beats_go_on_to_both_ends_of_the_song() {
        let beats = [1.2, 1.7, 2.2, 2.7];
        let all = carried_on(&beats, 0.5, 4.0);
        let all: Vec<i32> = all.iter().map(|at| (at * 10.0).round() as i32).collect();
        assert_eq!(all, [2, 7, 12, 17, 22, 27, 32, 37]);
    }

    #[test]
    fn the_same_place_in_the_bars_around_makes_a_step_more_or_less_likely() {
        let with = |others: f32| {
            let mut asked = vec![[0.0; ASKED]; 160];
            let mut answers = [0.0; ASKED];
            answers[1..ROWS + 1].fill(others);
            for at in (4..160).step_by(16) {
                asked[at] = answers;
            }
            asked[84] = [0.0; ASKED];
            asked[84][1..ROWS + 1].fill(1.0);
            with_pattern(&asked, &SNARE)
        };
        let (alone, repeated) = (with(0.0), with(1.0));
        assert!(
            repeated[84] > alone[84] + 2.0,
            "{} {}",
            repeated[84],
            alone[84]
        );
        // Next to it nothing changes.
        assert_eq!(repeated[90], alone[90]);
    }

    #[test]
    fn what_is_sure_gets_more_light_and_two_hits_are_never_one() {
        let mut scores = vec![(-3.0, -3.0); 32];
        scores[4] = (-3.0, 0.5);
        scores[12] = (-3.0, 4.0);
        scores[8] = (-0.2, -0.2);
        let groove = groove(&scores);
        let snares = groove.snares();
        assert_eq!(
            snares.iter().map(|hit| hit.0).collect::<Vec<_>>(),
            [0.5, 1.5]
        );
        assert!(snares[0].1 < 0.6 && snares[1].1 == 1.0, "{snares:?}");
        // The floor may follow what is only likely, the sides may not.
        assert_eq!(groove.kicks().len(), 1);
        let beats: Vec<(f32, bool)> = groove.hit_beats().collect();
        assert_eq!(beats, [(0.5, true), (1.0, false), (1.5, true)]);
    }

    #[test]
    fn a_few_hits_are_not_the_drums_of_a_song() {
        // Two minutes, with a snare on every second beat for so many of them.
        let song = |beats: usize| {
            let scores: Vec<(f32, f32)> = (0..960)
                .map(|step| {
                    (
                        0.0,
                        if step % 8 == 4 && step < beats * 4 {
                            2.0
                        } else {
                            -2.0
                        },
                    )
                })
                .collect();
            groove(&scores)
        };
        assert!(!song(0).has_drums() && !song(24).has_drums());
        assert!(song(80).has_drums());
    }
}
