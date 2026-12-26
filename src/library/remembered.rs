//! Answers that stay good for a while.

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::LibraryError;
use crate::spotify::ServiceError;

struct Kept<V> {
    value: Arc<V>,
    until: Instant,
    /// bside changed it here after a change at Spotify, and does not know every detail.
    is_guess: bool,
}

/// One place per question. Whoever asks holds it, so the others wait for the same answer instead
/// of asking again.
type Place<V> = Arc<tokio::sync::Mutex<Option<Kept<V>>>>;

pub(super) struct Remembered<K, V> {
    good_for: fn(&V) -> Duration,
    max: usize,
    places: Mutex<HashMap<K, (Place<V>, Instant)>>,
}

pub(super) struct Found<V> {
    pub value: Arc<V>,
    /// It was asked for just now.
    pub is_new: bool,
    /// It is past its time, but there was no newer answer.
    pub is_old: bool,
}

impl<K: Hash + Eq + Clone, V> Remembered<K, V> {
    pub fn new(good_for: fn(&V) -> Duration, max: usize) -> Self {
        Self {
            good_for,
            max,
            places: Mutex::new(HashMap::new()),
        }
    }

    /// An old answer is better than none, except if the thing is gone.
    pub async fn get<F, A>(&self, key: K, ask: F) -> Result<Found<V>, LibraryError>
    where
        F: FnOnce() -> A,
        A: Future<Output = Result<V, LibraryError>>,
    {
        self.get_with(key, false, ask).await
    }

    /// A write needs a fresh answer. Keep an older one for display only if the check fails.
    pub async fn refresh<F, A>(&self, key: K, ask: F) -> Result<Arc<V>, LibraryError>
    where
        F: FnOnce() -> A,
        A: Future<Output = Result<V, LibraryError>>,
    {
        Ok(self.get_with(key, true, ask).await?.value)
    }

    async fn get_with<F, A>(&self, key: K, refresh: bool, ask: F) -> Result<Found<V>, LibraryError>
    where
        F: FnOnce() -> A,
        A: Future<Output = Result<V, LibraryError>>,
    {
        let place = self.place(key);
        let mut kept = place.lock().await;
        if !refresh
            && let Some(kept) = kept
                .as_ref()
                .filter(|kept| Instant::now() < kept.until && !kept.is_guess)
        {
            return Ok(Found {
                value: Arc::clone(&kept.value),
                is_new: false,
                is_old: false,
            });
        }
        match ask().await {
            Ok(value) => {
                let until = Instant::now() + (self.good_for)(&value);
                let value = Arc::new(value);
                *kept = Some(Kept {
                    value: Arc::clone(&value),
                    until,
                    is_guess: false,
                });
                Ok(Found {
                    value,
                    is_new: true,
                    is_old: false,
                })
            }
            Err(LibraryError::Spotify(ServiceError::NotFound)) => {
                *kept = None;
                Err(ServiceError::NotFound.into())
            }
            Err(err) if refresh => Err(err),
            Err(err) => kept
                .as_ref()
                .map(|kept| Found {
                    value: Arc::clone(&kept.value),
                    is_new: false,
                    is_old: true,
                })
                .ok_or(err),
        }
    }

    /// Takes over a change that was just made at Spotify, if the thing is remembered. A guess is
    /// asked for again the next time.
    pub async fn change(
        &self,
        key: &K,
        is_guess: bool,
        change: impl FnOnce(&mut V),
    ) -> Option<Arc<V>>
    where
        V: Clone,
    {
        let place = {
            let places = self.places.lock().expect("remembered answers");
            Arc::clone(&places.get(key)?.0)
        };
        let mut kept = place.lock().await;
        let kept = kept.as_mut()?;
        change(Arc::make_mut(&mut kept.value));
        kept.is_guess |= is_guess;
        Some(Arc::clone(&kept.value))
    }

    /// Includes changes made here that are still missing details like row ids.
    pub fn current_or_guess(&self, key: &K) -> Option<Arc<V>> {
        let places = self.places.lock().expect("remembered answers");
        let kept = places.get(key)?.0.try_lock().ok()?;
        let kept = kept.as_ref()?;
        (Instant::now() < kept.until).then(|| Arc::clone(&kept.value))
    }

    /// Whether there is an answer that is still good, or somebody waits for one right now.
    pub fn knows(&self, key: &K) -> bool {
        let places = self.places.lock().expect("remembered answers");
        places.get(key).is_some_and(|(place, _)| {
            place.try_lock().map_or(true, |kept| {
                kept.as_ref().is_some_and(|kept| Instant::now() < kept.until)
            })
        })
    }

    pub fn forget(&self, key: &K) {
        self.places.lock().expect("remembered answers").remove(key);
    }

    pub fn clear(&self) {
        self.places.lock().expect("remembered answers").clear();
    }

    fn place(&self, key: K) -> Place<V> {
        let now = Instant::now();
        let mut places = self.places.lock().expect("remembered answers");
        if let Some((place, used)) = places.get_mut(&key) {
            *used = now;
            return Arc::clone(place);
        }
        if places.len() >= self.max
            && let Some(oldest) = places
                .iter()
                .min_by_key(|(_, (_, used))| *used)
                .map(|(key, _)| key.clone())
        {
            places.remove(&oldest);
        }
        let place = Place::default();
        places.insert(key, (Arc::clone(&place), now));
        place
    }
}
