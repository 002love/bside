//! Spotify's clock and ours.
//!
//! Spotify says where a song was at a time of its own clock. If ours is wrong by two seconds, so
//! is every position we derive from that. The time an answer took tells how far off ours can be.

/// What we know about the difference, in milliseconds that ours is ahead.
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct ServerClock {
    /// From when a message was received: ours is ahead by no more than this.
    most: Option<i64>,
    /// From when a question was sent: ours is ahead by no less than this.
    least: Option<i64>,
    checked_at_ms: i64,
}

/// Clocks drift apart, and somebody may set ours, so nothing is true forever.
const VALID_FOR_MS: i64 = 30 * 60 * 1_000;
/// No message takes longer than this. A larger change means that a clock was set.
const MAX_UNDERWAY_MS: i64 = 5_000;
/// Clocks are not read at the very same moment.
const TICK_MS: i64 = 20;
/// How wrong a difference in whole seconds can be, with the time it was under way.
const ROUGHLY_MS: i64 = 2_500;

impl ServerClock {
    /// A message that Spotify sent at `server_ms` came in at `received_ms`. If it answers a
    /// question, that one was sent at `asked_ms`.
    pub(super) fn learn(&mut self, server_ms: i64, asked_ms: Option<i64>, received_ms: i64) {
        if server_ms <= 0 {
            return;
        }
        let most = received_ms - server_ms;
        let is_outdated = !(0..VALID_FOR_MS).contains(&(received_ms - self.checked_at_ms));
        let least = asked_ms.map(|asked_ms| asked_ms - server_ms);
        // What is true now and what was true before have to fit together.
        let has_jumped = self
            .most
            .is_some_and(|known| most - known > MAX_UNDERWAY_MS)
            || self.least.is_some_and(|known| most < known - TICK_MS)
            || matches!((least, self.most), (Some(least), Some(known)) if least > known + TICK_MS);
        if is_outdated || has_jumped {
            *self = Self {
                checked_at_ms: received_ms,
                ..Self::default()
            };
        }
        self.most = Some(self.most.map_or(most, |known| known.min(most)));
        if let Some(least) = least {
            self.least = Some(self.least.map_or(least, |known| known.max(least)));
        }
    }

    /// A time of Spotify's clock in ours. `roughly_ahead_ms` is how far ours is ahead by what
    /// Spotify said when we signed in, to the second.
    pub(super) fn to_local(self, server_ms: i64, roughly_ahead_ms: i64) -> i64 {
        if server_ms <= 0 {
            return server_ms;
        }
        let measured = match (self.least, self.most) {
            (Some(least), Some(most)) if least <= most => Some((least + most) / 2),
            (_, most) => most,
        };
        // Two sources that contradict each other are worth less than one that is only rough.
        let trusted = measured.filter(|ms| (ms - roughly_ahead_ms).abs() <= ROUGHLY_MS);
        let rough = Some(roughly_ahead_ms).filter(|ms| ms.abs() > ROUGHLY_MS);
        server_ms + trusted.or(rough).unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wrong_clock_is_corrected() {
        let mut clock = ServerClock::default();
        assert_eq!(clock.to_local(5_000, 0), 5_000, "nothing known yet");
        // Ours is 2 minutes ahead. The answer took 200 ms.
        let ahead = 120_000;
        let about = ahead + 700;
        clock.learn(1_000_000, Some(999_900 + ahead), 1_000_100 + ahead);
        assert_eq!(clock.to_local(1_000_000, about), 1_000_000 + ahead);
        // A push can only be late.
        clock.learn(1_010_000, None, 1_010_900 + ahead);
        assert_eq!(clock.to_local(1_010_000, about), 1_010_000 + ahead);
        clock.learn(1_020_000, None, 1_020_040 + ahead);
        assert_eq!(clock.to_local(1_020_000, about), 1_019_970 + ahead);
        // Now ours is only 5 seconds ahead. Nobody answered that fast.
        clock.learn(1_030_000, None, 1_035_060);
        assert_eq!(clock.to_local(1_030_000, 5_000), 1_035_060);
        assert_eq!(clock.to_local(0, about), 0, "no time at all");
    }

    #[test]
    fn a_clock_that_is_set_is_noticed() {
        let mut clock = ServerClock::default();
        clock.learn(1_000_000, None, 1_120_050);
        clock.learn(1_010_000, None, 1_010_050);
        assert_eq!(clock.to_local(1_010_000, 0), 1_010_050);
        clock.learn(1_020_000, None, 1_050_050);
        assert_eq!(clock.to_local(1_020_000, 30_000), 1_050_050);
        // Messages without a time say nothing.
        clock.learn(0, None, 9_000_000);
        assert_eq!(clock.to_local(1_020_000, 30_000), 1_050_050);
    }

    #[test]
    fn an_old_time_in_a_new_message_does_no_harm() {
        // Both clocks are right, but the message carries a time from a minute ago.
        let mut clock = ServerClock::default();
        clock.learn(1_000_000, Some(1_060_000), 1_060_200);
        assert_eq!(clock.to_local(1_000_000, 0), 1_000_000);
        assert_eq!(clock.to_local(1_000_000, -90_000), 910_000);
    }
}
