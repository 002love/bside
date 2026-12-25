//! How loud the song is where, and where a new part of it hits.

use super::{
    analysis::{SILENCE_DB, Song, percentile, ramp},
    hits::{Drums, Hit},
    landing::Landing,
};

/// Time between two values of [`energy`] and [`wall`].
pub const STEP_SECS: f32 = 0.2;
/// Every value is the average over this time, long enough for a drum and short enough for a stop.
const WINDOW_SECS: f32 = 0.3;
/// So many decibels below the loud parts of the song there is no energy left.
const ENERGY_RANGE_DB: f32 = 12.0;
/// Recordings that are quiet all the way through have no drops.
const QUIET_SONG_DB: f32 = -24.0;

/// How long before and after a beat the song is compared.
const COMPARE_SECS: f32 = 8.0;
/// How different it has to be where Spotify starts a new section, and elsewhere.
const CHANGE_AT_SECTION: f32 = 1.5;
const CHANGE_ELSEWHERE: f32 = 2.2;
/// How far below the loud parts of the song a new part may still be.
const BELOW_LOUD_DB: f32 = 5.0;
/// So far apart, or only the clearer one counts.
const APART_SECS: f32 = 6.0;
/// How far from the start of its section the hit itself may be.
const HIT_REACH_SECS: f32 = 0.4;
/// Same boundary between a slow opening and a flash as DROP_POWER in mood.ts.
const DROP_POWER: u8 = 45;
/// Where the whole song lands it is never a small one, even right after a loud fill.
const LANDING_POWER: u8 = 60;

fn steps(song: &Song) -> impl Iterator<Item = f32> {
    let count = (song.duration / STEP_SECS).ceil() as usize;
    (0..count).map(|step| (step as f32 + 0.5) * STEP_SECS)
}

/// From 0 to 1, compared with the loud parts of the same song.
pub fn energy(song: &Song) -> Vec<f32> {
    let levels: Vec<f32> = steps(song)
        .map(|at| song.level(at - WINDOW_SECS / 2.0, at + WINDOW_SECS / 2.0))
        .collect();
    let loud = percentile(&levels, 85.0).max(SILENCE_DB + ENERGY_RANGE_DB);
    levels
        .into_iter()
        .map(|level| ramp(loud - ENERGY_RANGE_DB, loud, level))
        .collect()
}

/// Where the song is one dense, bright, loud sound, as with distorted guitars, from 0 to 1.
pub fn wall(song: &Song) -> Vec<f32> {
    let dense: Vec<(f32, f32, f32)> = song
        .segments
        .iter()
        .map(|segment| {
            let is_dense = ramp(10.0, 5.0, segment.rise())
                * ramp(-13.0, -5.0, segment.loudness_max)
                * ramp(15.0, 85.0, segment.tone(1));
            (segment.start, segment.end(), is_dense)
        })
        .collect();
    // About a bar, so that it neither opens for one chord nor closes for one snare.
    const AROUND_SECS: f32 = 1.2;
    steps(song)
        .map(|at| {
            let (from, to) = (at - AROUND_SECS, at + AROUND_SECS);
            let first = dense.partition_point(|(_, end, _)| *end <= from);
            let (mut sum, mut time) = (0.0, 0.0);
            for &(start, end, is_dense) in dense[first..].iter().take_while(|part| part.0 < to) {
                let secs = (end.min(to) - start.max(from)).max(0.0);
                sum += is_dense * secs;
                time += secs;
            }
            // Between the two it is just a loud song.
            ramp(0.3, 0.75, sum / f32::max(time, 0.001))
        })
        .collect()
}

/// Where a part starts that is clearly more than what was there before.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub at: f32,
    /// Since when it has been quieter, or the moment itself.
    pub quiet_from: f32,
    /// How many decibels are added.
    pub jump: f32,
    /// How deep the stop right before it was, in decibels.
    pub stop: f32,
    /// How much more the kick does than before, in hard kicks a second.
    pub kicks: f32,
    /// Whether the song is known to land here, or only opens up. Nothing if nobody can say.
    pub lands: Option<bool>,
}

impl Entry {
    /// From 0 to 100: a chorus a little louder than its verse is below 50, a drop out of a
    /// breakdown close to 100. What tells them apart best is a kick that comes back.
    pub fn power(&self) -> u8 {
        let stop = ramp(12.0, 24.0, self.stop) * 15.0;
        let power = 20.0 + 9.0 * self.jump + 26.0 * self.kicks + stop;
        let (least, most) = match self.lands {
            Some(true) => (LANDING_POWER, 100),
            Some(false) => (20, DROP_POWER - 1),
            None => (20, 100),
        };
        power.clamp(least.into(), most.into()) as u8
    }
}

/// Loudness, its quiet floor between the hits, and five numbers for the sound.
const FEATURES: usize = 7;
/// Differences smaller than this are noise.
const SPREAD: [f32; FEATURES] = [1.0, 1.5, 12.0, 12.0, 10.0, 8.0, 8.0];

struct Beats {
    at: Vec<f32>,
    gap: f32,
    features: Vec<[f32; FEATURES]>,
}

impl Beats {
    fn new(song: &Song) -> Option<Self> {
        let mut at = song.beats.clone();
        if at.len() < 16 {
            at = (0..(song.duration * 2.0) as usize)
                .map(|half| half as f32 / 2.0)
                .collect();
        }
        if at.len() < 16 {
            return None;
        }
        let gaps: Vec<f32> = at.windows(2).map(|pair| pair[1] - pair[0]).collect();
        let gap = percentile(&gaps, 50.0).max(0.1);
        // Spotify counts from the first beat it hears, and the song may have begun long before.
        let mut before = at[0] - gap;
        let mut lead = Vec::new();
        while before > 0.3 {
            lead.push(before);
            before -= gap;
        }
        lead.reverse();
        lead.append(&mut at);
        let features = (0..lead.len())
            .map(|index| {
                let end = lead.get(index + 1).copied().unwrap_or(song.duration);
                Self::describe(song, lead[index], end)
            })
            .collect();
        Some(Self {
            at: lead,
            gap,
            features,
        })
    }

    fn describe(song: &Song, from: f32, to: f32) -> [f32; FEATURES] {
        let mut features = [0.0; FEATURES];
        let (start, end) = ((from - 0.02).max(0.0), to - 0.02);
        features[0] = song.level(start, end);
        features[1] = percentile(song.loudness(start, end), 20.0);
        let mut time = 0.0;
        for segment in song.segments[song.segment_at(from)..]
            .iter()
            .take_while(|segment| segment.start < to)
        {
            let secs = (segment.end().min(to) - segment.start.max(from)).max(0.0);
            time += secs;
            for (index, feature) in features[2..].iter_mut().enumerate() {
                *feature += segment.tone(index + 1) * secs;
            }
        }
        for feature in &mut features[2..] {
            *feature /= time.max(0.001);
        }
        features
    }

    fn within(&self, secs: f32) -> usize {
        ((secs / self.gap).round() as usize).max(3)
    }

    fn mean(&self, from: usize, to: usize, feature: usize) -> f32 {
        let part = &self.features[from..to.min(self.features.len()).max(from + 1)];
        part.iter().map(|features| features[feature]).sum::<f32>() / part.len() as f32
    }

    /// How loud the loud parts of the song are.
    fn loud(&self) -> f32 {
        let levels: Vec<f32> = self.features.iter().map(|features| features[0]).collect();
        percentile(&levels, 85.0)
    }

    fn level_after(&self, beat: usize) -> f32 {
        self.mean(beat, beat + self.within(COMPARE_SECS), 0)
    }

    /// What there is more of from a beat on, with the exact time of the hit.
    fn entry(&self, beat: usize, at: f32, kicks: &[Hit]) -> Entry {
        let level = self.level_after(beat);
        let jump = [2.0, 4.0, 8.0]
            .map(|secs| level - self.mean(beat.saturating_sub(self.within(secs)), beat, 0))
            .into_iter()
            .fold(0.0, f32::max);
        // Everything stops for a moment, and then it hits.
        let stop = self.features[beat.saturating_sub(2)..beat]
            .iter()
            .map(|features| level - features[1])
            .fold(0.0, f32::max);
        Entry {
            at,
            quiet_from: self.quiet_from(beat).unwrap_or(at).min(at),
            jump,
            stop,
            kicks: more_kicks(kicks, at),
            lands: None,
        }
    }

    /// Back from the hit, as long as a bar is clearly below what comes.
    fn quiet_from(&self, hit: usize) -> Option<f32> {
        const LONGEST_SECS: f32 = 20.0;
        const SHORTEST_SECS: f32 = 1.5;
        let level = self.level_after(hit);
        let mut from = hit;
        while from > 0
            && self.at[hit] - self.at[from - 1] <= LONGEST_SECS
            && self.mean(from.saturating_sub(4), from, 0) < level - 2.0
        {
            from -= 1;
        }
        (self.at[hit] - self.at[from] >= SHORTEST_SECS).then(|| self.at[from])
    }

    /// How surely the seconds after a beat differ from those before it: by how much louder it is
    /// on average, and how many spreads each feature moves.
    fn change(&self, beat: usize) -> (f32, [f32; FEATURES]) {
        let around = self.within(COMPARE_SECS);
        let (from, to) = (
            beat.saturating_sub(around),
            (beat + around).min(self.at.len()),
        );
        let mut moved = [0.0; FEATURES];
        let mut louder = 0.0;
        for (feature, moved) in moved.iter_mut().enumerate() {
            let (before, after) = (self.mean(from, beat, feature), self.mean(beat, to, feature));
            let spread = |from: usize, to: usize, mean: f32| {
                let part = &self.features[from..to];
                part.iter()
                    .map(|features| (features[feature] - mean).powi(2))
                    .sum::<f32>()
                    / part.len() as f32
            };
            let both = (spread(from, beat, before) + spread(beat, to, after)) / 2.0;
            *moved = (after - before) / (both + SPREAD[feature].powi(2)).sqrt();
            if feature == 0 {
                louder = after - before;
            }
        }
        (louder, moved)
    }
}

/// What the moments are like at which the song lands or opens up.
pub fn entries_at(song: &Song, kicks: &[Hit], landings: &[Landing]) -> Vec<Entry> {
    let Some(beats) = Beats::new(song).filter(|beats| beats.loud() >= QUIET_SONG_DB) else {
        return Vec::new();
    };
    let entry = |landing: &Landing| {
        let off = |beat: usize| (beats.at[beat] - landing.at).abs();
        let next = beats.at.partition_point(|&at| at < landing.at);
        let near = next.saturating_sub(1)..(next + 1).min(beats.at.len());
        let beat = near.min_by(|&a, &b| off(a).total_cmp(&off(b)))?;
        Some(Entry {
            lands: Some(landing.is_sure),
            ..beats.entry(beat, landing.at, kicks)
        })
    };
    landings.iter().filter_map(entry).collect()
}

/// For songs of which too little is known to say where they land. A section suggests a change.
/// The sound on either side says whether it is one, and the first clear attack can be on either
/// side of the section boundary.
pub fn find_entries(song: &Song, drums: &Drums) -> Vec<Entry> {
    let Some(beats) = Beats::new(song) else {
        return Vec::new();
    };
    let count = beats.at.len();
    let loud = beats.loud();
    if loud < QUIET_SONG_DB {
        return Vec::new();
    }
    let after = |beat: usize| beats.level_after(beat);
    let scores: Vec<f32> = (0..count)
        .map(|beat| {
            if beat < 2 || beat + 3 >= count || after(beat) <= loud - BELOW_LOUD_DB {
                return 0.0;
            }
            let (louder, moved) = beats.change(beat);
            let up = ((moved[0] + moved[1]) / 2.0).max(0.0);
            let sound = moved[2..].iter().map(|by| by * by).sum::<f32>() / 5.0;
            up + if louder > -1.5 { sound.sqrt() } else { 0.0 }
        })
        .collect();

    // Prefer a change supported by a section over a nearby change in sound alone.
    let mut found: Vec<(bool, f32, f32, usize)> = Vec::new();
    for &section in song.sections.iter().skip(1) {
        let best = (0..count)
            .filter(|&beat| (beats.at[beat] - section).abs() < 1.5)
            .max_by(|&a, &b| scores[a].total_cmp(&scores[b]).then(b.cmp(&a)));
        if let Some(beat) = best.filter(|&beat| scores[beat] >= CHANGE_AT_SECTION) {
            let at = hardest_near(song, section, HIT_REACH_SECS, 0.0).unwrap_or(section);
            found.push((true, scores[beat], at, beat));
        }
    }
    for beat in 1..count.saturating_sub(1) {
        let near = &scores[beat.saturating_sub(6)..(beat + 7).min(count)];
        if scores[beat] >= CHANGE_ELSEWHERE && near.iter().all(|&other| other <= scores[beat]) {
            let at = beats.at[beat];
            found.push((
                false,
                scores[beat],
                hardest_near(song, at, 0.15, 5.0).map_or(at, |hit| hit + 0.012),
                beat,
            ));
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.total_cmp(&a.1)));

    let mut entries: Vec<Entry> = Vec::new();
    for (_, _, at, beat) in found {
        let allowed = |t: f32| {
            (4.0..song.duration - 10.0).contains(&t)
                && entries
                    .iter()
                    .all(|entry| (entry.at - t).abs() >= APART_SECS)
        };
        if !allowed(at) {
            continue;
        }
        let mut entry = beats.entry(beat, at, &drums.kicks);
        // Keep slow openings on the section. Only the flashes need a drum anchor.
        if entry.power() >= DROP_POWER {
            let hit = drum_entry(song, drums, at);
            if allowed(hit) {
                entry.at = hit;
                entry.quiet_from = beats.quiet_from(beat).unwrap_or(hit).min(hit);
            }
        }
        entries.push(entry);
    }
    entries.sort_by(|a, b| a.at.total_cmp(&b.at));
    entries
}

/// The kicks the drops start with. The bars before them have none, which speaks against each of
/// them, and still they are the ones nobody misses.
pub fn first_hits(entries: &[Entry], drums: &Drums) -> Vec<Hit> {
    const TOGETHER: f32 = 0.04;
    entries
        .iter()
        .filter(|entry| entry.power() >= DROP_POWER)
        .filter_map(|entry| {
            let first = drums
                .kicks
                .partition_point(|&(at, _)| at < entry.at - TOGETHER);
            let hit = drums.kicks.get(first).copied()?;
            (hit.0 <= entry.at + TOGETHER).then_some(hit)
        })
        .collect()
}

/// A shout can start the section before the drums, or the second hit of a fill can
/// be the loudest. Only move to a clear attack after a lull, with a bigger step up
/// in the sound than at the original marker. Keep the actual time of the drum.
fn drum_entry(song: &Song, drums: &Drums, at: f32) -> f32 {
    const REACH: f32 = 1.5;
    const LULL: f32 = 0.6;
    const TOGETHER: f32 = 0.035;
    const MIN_POWER: f32 = 0.25;
    let jump = |t| song.level(t, t + WINDOW_SECS) - song.level(t - WINDOW_SECS, t);
    let first = drums.kicks.partition_point(|&(t, _)| t < at - REACH - LULL);
    let mut hits = drums.kicks[first..]
        .iter()
        .copied()
        .take_while(|(t, _)| *t <= at + REACH + LULL)
        .filter(|&(_, power)| power >= MIN_POWER)
        .peekable();
    let mut last = f32::NEG_INFINITY;
    let mut best = at;
    let mut threshold = (jump(at) + 2.0).max(3.0);
    while let Some((t, power)) = hits.next() {
        if t > at + REACH {
            break;
        }
        let quiet = t - last >= LULL;
        last = t;
        if !quiet || t < at - REACH {
            continue;
        }
        // A single isolated thump is not the start of a drum pattern.
        if hits.peek().is_none_or(|&(next, _)| next - t > LULL) {
            continue;
        }
        let attack = &song.segments[song.segment_at(t)];
        if t - attack.start > 0.075 || attack.rise() < 10.0 {
            continue;
        }
        // A low note alone is not enough. Look for a sharp attack at the same time.
        let i = drums.snares.partition_point(|&(s, _)| s < t - TOGETHER);
        let Some(&(crack, strength)) = drums.snares.get(i) else {
            continue;
        };
        if crack > t + TOGETHER || strength < MIN_POWER {
            continue;
        }
        let change = jump(attack.start);
        if change > threshold {
            best = if strength > power { crack } else { t };
            threshold = change;
        }
    }
    best
}

/// How much more the kick does after a moment than before it, in hard kicks a second.
fn more_kicks(kicks: &[Hit], at: f32) -> f32 {
    const AROUND_SECS: f32 = 4.0;
    // The hit itself belongs to what comes.
    let at = at - 0.06;
    let between = |from: f32, to: f32| {
        let first = kicks.partition_point(|(at, _)| *at < from);
        let hits = kicks[first..].iter().take_while(|(at, _)| *at < to);
        hits.map(|(_, power)| power).sum::<f32>() / AROUND_SECS
    };
    (between(at, at + AROUND_SECS) - between(at - AROUND_SECS, at)).clamp(0.0, 2.5)
}

/// The hardest hit close to a moment, and of similar ones the closest.
fn hardest_near(song: &Song, secs: f32, reach: f32, at_least: f32) -> Option<f32> {
    let from = song
        .segments
        .partition_point(|segment| segment.start < secs - reach);
    song.segments[from..]
        .iter()
        .take_while(|segment| segment.start <= secs + reach)
        .map(|segment| {
            let off = (segment.start - secs).abs() / reach;
            (segment.rise() * (1.0 - 0.5 * off), segment.start)
        })
        .filter(|(weight, _)| *weight > at_least)
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, start)| start)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spotify::mood::analysis::{Analysis, AnalysisTrack, Segment};

    fn entrance() -> Song {
        Song::new(Analysis {
            track: AnalysisTrack {
                duration: 20.0,
                ..Default::default()
            },
            segments: vec![
                Segment {
                    duration: 10.0,
                    loudness_start: -24.0,
                    loudness_max: -20.0,
                    ..Default::default()
                },
                Segment {
                    start: 10.0,
                    duration: 10.0,
                    loudness_start: -22.0,
                    loudness_max: -4.0,
                    loudness_max_time: 0.02,
                    ..Default::default()
                },
            ],
            ..Default::default()
        })
        .unwrap()
    }

    #[test]
    fn a_section_can_start_before_or_after_the_drums() {
        let song = entrance();
        let drums = Drums {
            kicks: vec![(9.8, 0.1), (10.03, 0.6), (10.4, 1.0)],
            snares: vec![(10.02, 0.9)],
        };
        assert_eq!(drum_entry(&song, &drums, 8.8), 10.02);
        assert_eq!(drum_entry(&song, &drums, 10.4), 10.02);
        assert_eq!(drum_entry(&song, &drums, 8.0), 8.0);
    }

    #[test]
    fn a_drop_starts_with_its_kick() {
        let entry = |at, jump| Entry {
            at,
            quiet_from: at,
            jump,
            stop: 0.0,
            kicks: 0.0,
            lands: None,
        };
        let drums = Drums {
            kicks: vec![(10.0, 0.7), (20.02, 0.9), (30.2, 0.8)],
            snares: Vec::new(),
        };
        let entries = [entry(10.0, 1.0), entry(20.0, 6.0), entry(30.0, 6.0)];
        assert_eq!(first_hits(&entries, &drums), [(20.02, 0.9)]);
    }

    #[test]
    fn require_a_new_drum_pattern_and_a_matching_attack() {
        let song = entrance();
        let mut drums = Drums {
            kicks: vec![(10.03, 0.9)],
            snares: vec![(10.02, 0.6)],
        };
        assert_eq!(drum_entry(&song, &drums, 9.0), 9.0);
        drums.kicks.push((10.4, 0.8));
        assert_eq!(drum_entry(&song, &drums, 9.0), 10.03);
        drums.kicks.insert(0, (9.6, 0.7));
        assert_eq!(drum_entry(&song, &drums, 9.0), 9.0);
        drums.kicks.remove(0);
        drums.snares.clear();
        assert_eq!(drum_entry(&song, &drums, 9.0), 9.0);
    }
}
