//! What is played: single notes that stand out, and the chords the song goes around in.
//!
//! The analysis knows how much there is of each of the twelve notes, but not in which octave, and
//! not which instrument plays it. So a note is only a name here, and how clearly it was heard.

use super::analysis::{Segment, Song, ramp};

const NOTES: usize = 12;
/// What is left of the last sound counts against a note, or a held bass would be heard forever.
const STILL_THERE: f32 = 0.8;
/// Closer than this, one note is still starting while the next one does.
const APART_SECS: f32 = 0.09;
const FAINTEST: f32 = 0.12;

#[derive(Debug, Clone, PartialEq)]
pub struct Note {
    pub at: f32,
    /// From 0 for C to 11 for B.
    pub name: u8,
    /// How clearly it stands out, from 0 to 1.
    pub power: f32,
}

/// The notes that are struck: a sound that starts with one note clearly in front.
pub fn find_notes(song: &Song) -> Vec<Note> {
    let mut notes: Vec<Note> = Vec::new();
    let mut last: Option<&Segment> = None;
    for segment in &song.segments {
        let before = last.replace(segment);
        if segment.pitches.len() < NOTES {
            continue;
        }
        let left = before.map_or(0.0, |before| {
            10_f32
                .powf((before.loudness_max - segment.loudness_max) / 40.0)
                .min(1.0)
        });
        let new = |note: usize| {
            segment.pitch(note) - STILL_THERE * left * before.map_or(0.0, |b| b.pitch(note))
        };
        let mut order: [usize; NOTES] = std::array::from_fn(|note| note);
        order.sort_by(|&a, &b| new(b).total_cmp(&new(a)));
        let ahead = new(order[0]) - new(order[1]);
        // Drums and noise have all notes at once. A note that only goes on does not start.
        let power = ramp(0.05, 0.55, ahead)
            * ramp(0.5, 0.8, segment.clarity())
            * ramp(1.0, 9.0, segment.rise())
            * (0.4 + 0.6 * segment.confidence.clamp(0.0, 1.0));
        if power < FAINTEST {
            continue;
        }
        let at = segment.start + 0.012;
        let note = Note {
            at,
            name: order[0] as u8,
            power,
        };
        match notes.last_mut() {
            Some(last) if at - last.at < APART_SECS => {
                if power > last.power {
                    *last = note;
                }
            }
            _ => notes.push(note),
        }
    }
    notes
}

/// The song goes around in so many groups of chords. More are hard to tell apart, for the eye too.
pub const CHORDS: usize = 4;
/// How much better another chord has to fit before it is one.
const CHANGE_COST: f32 = 0.6;

type Pitches = [f32; NOTES];

fn dot(a: &Pitches, b: &Pitches) -> f32 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

fn scaled(a: &Pitches) -> Pitches {
    let length = dot(a, a).sqrt().max(1e-6);
    a.map(|value| value / length)
}

/// When the harmony changes, and to which of the song's own [`CHORDS`]. The same number is always
/// the same harmony. `beats` may be empty.
pub fn find_chords(song: &Song, beats: &[f32]) -> Vec<(f32, u8)> {
    let mut beats = beats.to_vec();
    if beats.len() < 16 {
        beats = (0..(song.duration / 0.6) as usize)
            .map(|step| step as f32 * 0.6)
            .collect();
    }
    if beats.len() < 16 || song.segments.iter().all(|s| s.pitches.len() < NOTES) {
        return Vec::new();
    }

    let heard: Vec<Pitches> = (0..beats.len())
        .map(|beat| {
            let end = beats.get(beat + 1).copied().unwrap_or(song.duration);
            scaled(&heard_between(song, beats[beat], end))
        })
        .collect();
    // What all chords of the song share says nothing about which one it is.
    let mut around: Vec<Pitches> = (0..heard.len())
        .map(|beat| {
            let part = &heard[beat.saturating_sub(1)..(beat + 2).min(heard.len())];
            std::array::from_fn(|note| {
                part.iter().map(|pitches| pitches[note]).sum::<f32>() / part.len() as f32
            })
        })
        .collect();
    let common: Pitches = std::array::from_fn(|note| {
        around.iter().map(|pitches| pitches[note]).sum::<f32>() / around.len() as f32
    });
    for pitches in &mut around {
        for (value, common) in pitches.iter_mut().zip(common) {
            *value -= 0.8 * common;
        }
    }
    let clear: Vec<f32> = around.iter().map(|p| dot(p, p).sqrt()).collect();
    let chords: Vec<Pitches> = around.iter().map(scaled).collect();
    let groups = group(&chords, &clear);
    let path = follow(&chords, &groups);

    // The one that is there most is the first.
    let mut counts = [0_usize; CHORDS];
    for &chord in &path {
        counts[chord] += 1;
    }
    let mut order: [usize; CHORDS] = std::array::from_fn(|chord| chord);
    order.sort_by_key(|&chord| std::cmp::Reverse(counts[chord]));
    let place = |chord: usize| order.iter().position(|&c| c == chord).unwrap_or(0) as u8;
    path.iter()
        .enumerate()
        .filter(|&(beat, chord)| beat == 0 || path[beat - 1] != *chord)
        .map(|(beat, &chord)| (beats[beat], place(chord)))
        .collect()
}

fn heard_between(song: &Song, from: f32, to: f32) -> Pitches {
    let mut heard = [0.0; NOTES];
    for segment in song.segments[song.segment_at(from)..]
        .iter()
        .take_while(|segment| segment.start < to)
    {
        let secs = (segment.end().min(to) - segment.start.max(from)).max(0.0);
        let weight = secs
            * 10_f32.powf(segment.loudness_max / 20.0)
            * ramp(0.35, 0.85, segment.clarity()).max(0.02);
        for (note, heard) in heard.iter_mut().enumerate() {
            *heard += segment.pitch(note) * weight;
        }
    }
    heard
}

/// Starts with the chords that have the least in common and moves each to the middle of its group.
fn group(chords: &[Pitches], clear: &[f32]) -> [Pitches; CHORDS] {
    let clearest = (0..chords.len())
        .max_by(|&a, &b| clear[a].total_cmp(&clear[b]))
        .unwrap_or(0);
    let mut groups = vec![chords[clearest]];
    while groups.len() < CHORDS {
        let closest = |chord: &Pitches| {
            groups
                .iter()
                .map(|group| dot(chord, group))
                .fold(f32::MIN, f32::max)
        };
        let odd = chords
            .iter()
            .min_by(|a, b| closest(a).total_cmp(&closest(b)))
            .copied()
            .unwrap_or_default();
        groups.push(odd);
    }
    let mut groups: [Pitches; CHORDS] = std::array::from_fn(|index| groups[index]);
    for _ in 0..25 {
        let mut sums = [[0.0; NOTES]; CHORDS];
        for (chord, clear) in chords.iter().zip(clear) {
            let best = best_of(&groups.map(|group| dot(chord, &group)));
            for (sum, value) in sums[best].iter_mut().zip(chord) {
                *sum += value * clear;
            }
        }
        for (group, sum) in groups.iter_mut().zip(sums) {
            if dot(&sum, &sum) > 0.0 {
                *group = scaled(&sum);
            }
        }
    }
    groups
}

fn best_of(values: &[f32; CHORDS]) -> usize {
    (0..CHORDS).fold(0, |best, index| {
        if values[index] > values[best] {
            index
        } else {
            best
        }
    })
}

/// The way through the chords that fits best without jumping back and forth.
fn follow(chords: &[Pitches], groups: &[Pitches; CHORDS]) -> Vec<usize> {
    let mut score = [0.0_f32; CHORDS];
    let mut from: Vec<[usize; CHORDS]> = Vec::with_capacity(chords.len());
    for chord in chords {
        let mut came_from = [0; CHORDS];
        let mut next = [0.0; CHORDS];
        for to in 0..CHORDS {
            let ways: [f32; CHORDS] = std::array::from_fn(|last| {
                score[last] - if last == to { 0.0 } else { CHANGE_COST }
            });
            came_from[to] = best_of(&ways);
            next[to] = ways[came_from[to]] + dot(chord, &groups[to]);
        }
        from.push(came_from);
        score = next;
    }
    let mut at = best_of(&score);
    let mut path: Vec<usize> = Vec::with_capacity(chords.len());
    for came_from in from.iter().rev() {
        path.push(at);
        at = came_from[at];
    }
    path.reverse();
    path
}
