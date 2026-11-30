//! Tiny deterministic PRNG (SplitMix64) used to make the demo dataset reproducible
//! for a given seed without pulling in an external crate.

/// Stable 64-bit FNV-1a hash used to derive independent random streams from labels.
pub fn fnv1a(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in input.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

#[derive(Debug, Clone)]
pub struct Rng {
    state: u64,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        let mut rng = Self {
            state: seed ^ 0x9e37_79b9_7f4a_7c15,
        };
        // Warm up so nearby seeds diverge immediately.
        rng.next_u64();
        rng.next_u64();
        rng
    }

    /// Derives an independent, stable stream for `label` so that adding randomness in one
    /// part of the generator never reshuffles unrelated parts.
    pub fn derive(seed: u64, label: &str) -> Self {
        Self::new(seed.rotate_left(17) ^ fnv1a(label))
    }

    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// Uniform float in `[0, 1)`.
    pub fn f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    /// Uniform integer in `[lo, hi)`; returns `lo` when the range is empty.
    pub fn range(&mut self, lo: i64, hi: i64) -> i64 {
        if hi <= lo {
            return lo;
        }
        let span = (hi - lo) as u64;
        lo + (self.next_u64() % span) as i64
    }

    pub fn range_f64(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.f64()
    }

    pub fn index(&mut self, len: usize) -> usize {
        if len == 0 {
            0
        } else {
            (self.next_u64() % len as u64) as usize
        }
    }

    pub fn chance(&mut self, p: f64) -> bool {
        self.f64() < p
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.index(items.len())]
    }

    /// Picks an index proportionally to `weights`; non-positive weights are never picked
    /// unless every weight is non-positive.
    pub fn weighted_index(&mut self, weights: &[f64]) -> usize {
        let total: f64 = weights.iter().filter(|w| **w > 0.0).sum();
        if total <= 0.0 {
            return self.index(weights.len());
        }
        let mut target = self.f64() * total;
        for (idx, w) in weights.iter().enumerate() {
            if *w <= 0.0 {
                continue;
            }
            if target < *w {
                return idx;
            }
            target -= *w;
        }
        weights.iter().rposition(|w| *w > 0.0).unwrap_or(0)
    }

    pub fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            let j = self.index(i + 1);
            items.swap(i, j);
        }
    }

    /// Approximately normal sample (Box-Muller).
    pub fn normal(&mut self, mean: f64, sd: f64) -> f64 {
        let u1 = self.f64().max(1e-12);
        let u2 = self.f64();
        let z = (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos();
        mean + sd * z
    }

    /// Base62 identifier shaped like a Spotify ID (22 characters).
    pub fn base62_id(&mut self, len: usize) -> String {
        const ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
        (0..len)
            .map(|_| ALPHABET[self.index(ALPHABET.len())] as char)
            .collect()
    }

    /// Lowercase base36 identifier shaped like a modern Spotify user ID ("31" + 26 chars).
    pub fn user_id(&mut self) -> String {
        const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
        let tail: String = (0..26)
            .map(|_| ALPHABET[self.index(ALPHABET.len())] as char)
            .collect();
        format!("31{tail}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_seed_same_stream_and_labels_are_independent() {
        let mut a = Rng::new(7);
        let mut b = Rng::new(7);
        let xs: Vec<u64> = (0..16).map(|_| a.next_u64()).collect();
        let ys: Vec<u64> = (0..16).map(|_| b.next_u64()).collect();
        assert_eq!(xs, ys);

        let mut c = Rng::new(8);
        assert_ne!(xs[0], c.next_u64());

        let mut d1 = Rng::derive(7, "listens");
        let mut d2 = Rng::derive(7, "profiles");
        assert_ne!(d1.next_u64(), d2.next_u64());
    }

    #[test]
    fn helpers_stay_in_range() {
        let mut rng = Rng::new(1);
        for _ in 0..1000 {
            let v = rng.range(3, 9);
            assert!((3..9).contains(&v));
            let f = rng.f64();
            assert!((0.0..1.0).contains(&f));
        }
        assert_eq!(rng.weighted_index(&[0.0, 0.0, 5.0]), 2);
        assert_eq!(rng.base62_id(22).len(), 22);
        let uid = rng.user_id();
        assert_eq!(uid.len(), 28);
        assert!(uid.starts_with("31"));
    }
}
