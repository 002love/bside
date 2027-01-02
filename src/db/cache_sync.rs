use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};

/// Tables whose writes are disjoint from some or all cached analytics endpoints.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DisjointTable {
    /// `app_settings`, `library_pages`, `mood_pictures` — never read by cached analytics routes.
    Auxiliary,
    /// `presence_sessions` — read only by `/api/overview` (`session_count`, `avg_session_ms`).
    PresenceSessions,
}

/// Callback implemented by [`crate::web::api::query::ReadPool`] so in-process writes to proven
/// disjoint tables can advance `PRAGMA data_version` without flushing unrelated analytics caches.
pub(crate) trait CacheObserver: Send + Sync {
    /// Invoked while the writer holds SQLite's `BEGIN IMMEDIATE` write lock, just before commit.
    /// Must check `PRAGMA data_version` and flush caches if any prior unaccounted write occurred.
    fn sync_before_disjoint_commit(&self);

    /// Invoked immediately after the disjoint transaction commits.
    fn note_disjoint_commit(&self, table: DisjointTable);

    /// Invoked immediately after a non-disjoint `WriteTransaction` commits so concurrent
    /// disjoint commits cannot mask a real data write's `PRAGMA data_version` bump.
    fn invalidate_all(&self);
}

type ObserverMap = HashMap<PathBuf, Vec<Weak<dyn CacheObserver>>>;
type CommitLockMap = HashMap<PathBuf, Weak<Mutex<()>>>;

fn registry() -> &'static Mutex<ObserverMap> {
    static OBSERVERS: OnceLock<Mutex<ObserverMap>> = OnceLock::new();
    OBSERVERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn commit_locks() -> &'static Mutex<CommitLockMap> {
    static LOCKS: OnceLock<Mutex<CommitLockMap>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Returns the shared in-process commit mutex for `canonical_path`, serializing disjoint-table
/// commits against non-disjoint data commits so `note_disjoint_commit` can never swallow a
/// concurrent data write's `PRAGMA data_version` bump.
pub(crate) fn commit_lock(canonical_path: &Path) -> Arc<Mutex<()>> {
    let mut map = commit_locks().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = map.get(canonical_path).and_then(Weak::upgrade) {
        return existing;
    }
    map.retain(|_, w| w.strong_count() > 0);
    let lock = Arc::new(Mutex::new(()));
    map.insert(canonical_path.to_path_buf(), Arc::downgrade(&lock));
    lock
}

/// Normalizes a SQLite path so symlinks (e.g. `/var` vs `/private/var` on macOS) map to the same
/// key even before the database file exists on disk.
pub(crate) fn canonical_db_key(path: &Path) -> PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name())
        && let Ok(canon_parent) = std::fs::canonicalize(parent)
    {
        return canon_parent.join(name);
    }
    path.to_path_buf()
}

pub(crate) fn register_observer(path: &Path, observer: Weak<dyn CacheObserver>) {
    let key = canonical_db_key(path);
    let mut map = registry().lock().unwrap_or_else(|e| e.into_inner());
    let list = map.entry(key).or_default();
    list.retain(|w| w.strong_count() > 0);
    list.push(observer);
}

pub(crate) fn has_observers(path: &Path) -> bool {
    let map = registry().lock().unwrap_or_else(|e| e.into_inner());
    map.get(path)
        .is_some_and(|list| list.iter().any(|w| w.strong_count() > 0))
}

pub(crate) fn with_observers(path: &Path, mut f: impl FnMut(&dyn CacheObserver)) {
    let strong: Vec<Arc<dyn CacheObserver>> = {
        let mut map = registry().lock().unwrap_or_else(|e| e.into_inner());
        let Some(list) = map.get_mut(path) else {
            return;
        };
        let mut live = Vec::with_capacity(list.len());
        list.retain(|w| match w.upgrade() {
            Some(arc) => {
                live.push(arc);
                true
            }
            None => false,
        });
        if list.is_empty() {
            map.remove(path);
        }
        live
    };
    for obs in &strong {
        f(obs.as_ref());
    }
}
