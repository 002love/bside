//! How far another computer's clock is from ours.
//!
//! Clocks of two computers differ by seconds, sometimes by minutes, so a time from another one
//! means nothing until it is converted. As in NTP, we ask the other side for its time and take the
//! middle between the question and the answer. The faster the answer, the smaller the error.

use std::time::Instant;

/// One question for the time, in milliseconds. `asked` and `answered` are ours.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sample {
    pub asked_ms: i64,
    pub theirs_ms: i64,
    pub answered_ms: i64,
}

impl Sample {
    fn round_trip_ms(&self) -> i64 {
        self.answered_ms - self.asked_ms
    }

    fn offset_ms(&self) -> i64 {
        self.theirs_ms - (self.asked_ms + self.answered_ms) / 2
    }
}

/// What to add to our time to get theirs, from the fastest answer.
pub fn offset_ms(samples: &[Sample]) -> Option<i64> {
    samples
        .iter()
        .filter(|sample| sample.round_trip_ms() >= 0)
        .min_by_key(|sample| sample.round_trip_ms())
        .map(Sample::offset_ms)
}

/// Notices when the computer slept or its clock was set. Everything measured before is void then.
pub struct JumpDetector {
    at: Instant,
    wall_ms: i64,
}

impl JumpDetector {
    const TOLERANCE_MS: i64 = 400;

    pub fn new(at: Instant, wall_ms: i64) -> Self {
        Self { at, wall_ms }
    }

    /// Whether the clock on the wall moved differently from the one that only counts.
    pub fn has_jumped(&mut self, at: Instant, wall_ms: i64) -> bool {
        let counted_ms = at.duration_since(self.at).as_millis() as i64;
        let has_jumped = (wall_ms - self.wall_ms - counted_ms).abs() > Self::TOLERANCE_MS;
        *self = Self::new(at, wall_ms);
        has_jumped
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn the_fastest_answer_wins() {
        let slow = Sample {
            asked_ms: 1_000,
            theirs_ms: 61_900,
            answered_ms: 2_000,
        };
        let fast = Sample {
            asked_ms: 5_000,
            theirs_ms: 65_020,
            answered_ms: 5_040,
        };
        assert_eq!(offset_ms(&[slow, fast]), Some(60_000));
        assert_eq!(offset_ms(&[slow]), Some(60_400));
        assert_eq!(offset_ms(&[]), None);
        let nonsense = Sample {
            answered_ms: 900,
            ..slow
        };
        assert_eq!(offset_ms(&[nonsense]), None, "our clock was set back");
    }

    #[test]
    fn sleep_and_a_set_clock_are_noticed() {
        let start = Instant::now();
        let mut detector = JumpDetector::new(start, 1_000_000);
        let after = |secs| start + Duration::from_secs(secs);
        assert!(!detector.has_jumped(after(10), 1_010_050));
        assert!(detector.has_jumped(after(20), 1_080_050), "it slept");
        assert!(!detector.has_jumped(after(30), 1_090_050));
        assert!(detector.has_jumped(after(40), 1_000_000), "it was set back");
    }
}
