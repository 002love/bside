use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Result;
use axum::Json;
use axum::body::Bytes;
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use flate2::Compression;
use flate2::write::GzEncoder;
use serde::Serialize;
use tokio::sync::{Semaphore, watch};

use crate::db::Database;
use crate::db::cache_sync::{self, CacheObserver, DisjointTable};
use crate::web::error::{ApiError, internal_error};

pub(super) fn clean_opt_str(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub(super) fn parse_users_filter(friend: Option<String>, users: Option<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in [users, friend].into_iter().flatten() {
        for part in raw.split(',') {
            let trimmed = part.trim();
            if !trimmed.is_empty() && !out.iter().any(|x| x.eq_ignore_ascii_case(trimmed)) {
                out.push(trimmed.to_string());
            }
        }
    }
    out
}

pub(super) fn parse_opt_i64(v: Option<String>) -> Option<i64> {
    clean_opt_str(v).and_then(|s| s.parse::<i64>().ok()).filter(|&n| n > 0)
}

pub(super) fn parse_opt_usize(v: Option<String>) -> Option<usize> {
    clean_opt_str(v).and_then(|s| s.parse::<usize>().ok()).filter(|&n| n > 0)
}

pub(super) fn parse_offset_usize(v: Option<String>) -> usize {
    clean_opt_str(v)
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0)
}

pub(super) fn parse_bool(v: Option<String>) -> bool {
    clean_opt_str(v)
        .map(|s| matches!(s.to_lowercase().as_str(), "1" | "true" | "yes" | "on"))
        .unwrap_or(false)
}

pub(in crate::web) async fn run_db<T, F>(db_path: Arc<PathBuf>, f: F) -> Result<T, (StatusCode, Json<ApiError>)>
where
    T: Send + 'static,
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    tokio::task::spawn_blocking(move || {
        let db = Database::open(&db_path)?;
        f(&db)
    })
    .await
    .map_err(|e| internal_error(anyhow::anyhow!("Database task panicked: {e}")))?
    .map_err(internal_error)
}

const MAX_READERS: usize = 4;
const MAX_RESPONSES: usize = 64;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const CACHE_TTL: Duration = Duration::from_secs(15);
/// Smaller answers are left to the compression layer.
const MIN_GZIP_BYTES: usize = 1024;

/// The address asked for, and the account it was answered for.
type CacheKey = (Uri, String);
type Failure = (StatusCode, Json<ApiError>);
/// Holds the answer once the query behind it is done.
type Pending = watch::Receiver<Option<Result<CachedBody, Failure>>>;

/// An answer as JSON, and compressed once for every browser that asks for it.
#[derive(Clone)]
struct CachedBody {
    raw: Bytes,
    gzip: Option<Bytes>,
}

impl CachedBody {
    fn encode<T: Serialize>(value: &T) -> Result<Self> {
        let raw = Bytes::from(serde_json::to_vec(value)?);
        let gzip = if raw.len() >= MIN_GZIP_BYTES {
            // Packed once and kept, so a few more milliseconds are fine. The fastest level makes the
            // answers up to three times as big, which the way to one's own server has to pay for.
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(&raw)?;
            Some(Bytes::from(encoder.finish()?))
        } else {
            None
        };
        Ok(Self { raw, gzip })
    }

    fn len(&self) -> usize {
        self.raw.len() + self.gzip.as_ref().map_or(0, Bytes::len)
    }

    fn into_response(self, wants_gzip: bool) -> Response {
        let json = (header::CONTENT_TYPE, "application/json");
        match self.gzip {
            Some(gzip) if wants_gzip => {
                let headers = [
                    json,
                    (header::CONTENT_ENCODING, "gzip"),
                    (header::VARY, "accept-encoding"),
                ];
                (headers, gzip).into_response()
            }
            _ => ([json], self.raw).into_response(),
        }
    }
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|coding| {
            let mut parts = coding.split(';').map(str::trim);
            let is_gzip = parts.next().is_some_and(|name| name.eq_ignore_ascii_case("gzip"));
            let refused = parts
                .filter_map(|part| part.split_once('='))
                .any(|(name, q)| {
                    name.trim().eq_ignore_ascii_case("q")
                        && q.trim().parse::<f32>().is_ok_and(|q| q <= 0.0)
                });
            is_gzip && !refused
        })
}

/// Cache domain determining which disjoint-table writes invalidate an entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::web) enum CacheDomain {
    /// Standard analytics/profile/history/overlap routes — unaffected by `app_settings`,
    /// `library_pages`, `mood_pictures`, or `presence_sessions` writes.
    Analytics,
    /// Routes that also aggregate `presence_sessions` (`/api/overview`) — unaffected by
    /// `app_settings`, `library_pages`, `mood_pictures`, but invalidated by `presence_sessions`.
    AnalyticsWithPresence,
}

/// Filter key for caching `/api/history` total counts across paginated offsets within the same
/// database snapshot and TTL window.
pub(in crate::web) type HistoryFilterKey = (Vec<String>, Option<i64>, Option<String>, &'static str);

struct PoolCacheObserver {
    cache: Arc<Mutex<Option<ResponseCache>>>,
}

impl CacheObserver for PoolCacheObserver {
    fn sync_before_disjoint_commit(&self) {
        let mut guard = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cache) = guard.as_mut() {
            let _ = cache.refresh();
        }
    }

    fn note_disjoint_commit(&self, table: DisjointTable) {
        let mut guard = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cache) = guard.as_mut() {
            let _ = cache.note_disjoint_commit(table);
        }
    }

    fn invalidate_all(&self) {
        let mut guard = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cache) = guard.as_mut() {
            cache.invalidate_all();
        }
    }
}

pub(in crate::web) struct ReadPool {
    path: PathBuf,
    permits: Arc<Semaphore>,
    idle: Mutex<Vec<Database>>,
    cache: Arc<Mutex<Option<ResponseCache>>>,
    _observer: Arc<dyn CacheObserver>,
    /// Queries under way, by the logical generation of the domain they were asked about.
    /// Whoever asks after a write gets a query of their own.
    pending: Mutex<HashMap<(CacheKey, i64), Pending>>,
}

impl ReadPool {
    pub(in crate::web) fn new(path: &Path) -> Self {
        Self::from_cache(path, ResponseCache::open(path).ok())
    }

    /// Creates a `ReadPool` when the caller has already initialized the SQLite schema via
    /// [`Database::open`], skipping a redundant writable open during startup.
    pub(in crate::web) fn new_initialized(path: &Path) -> Self {
        Self::from_cache(path, ResponseCache::open_initialized(path).ok())
    }

    fn from_cache(path: &Path, initial: Option<ResponseCache>) -> Self {
        // Router construction is infallible. Retry initialization on first use
        // if the database was temporarily unavailable during startup.
        let cache = Arc::new(Mutex::new(initial));
        let observer: Arc<dyn CacheObserver> = Arc::new(PoolCacheObserver {
            cache: Arc::clone(&cache),
        });
        cache_sync::register_observer(path, Arc::downgrade(&observer));
        Self {
            path: path.to_owned(),
            permits: Arc::new(Semaphore::new(MAX_READERS)),
            idle: Mutex::new(Vec::new()),
            cache,
            _observer: observer,
            pending: Mutex::new(HashMap::new()),
        }
    }

    #[cfg(test)]
    pub(in crate::web) fn hold_all_readers(&self) -> tokio::sync::SemaphorePermit<'_> {
        self.permits.try_acquire_many(MAX_READERS as u32).unwrap()
    }

    fn with_cache<T>(&self, f: impl FnOnce(&mut ResponseCache) -> Result<T>) -> Result<T> {
        let mut guard = self.cache.lock().unwrap();
        let cache = match &mut *guard {
            Some(cache) => cache,
            empty => empty.insert(ResponseCache::open(&self.path)?),
        };
        f(cache)
    }

    pub(in crate::web) fn lookup_history_total(
        &self,
        key: &HistoryFilterKey,
        want_total: bool,
    ) -> (Option<i64>, Option<i64>) {
        self.with_cache(|cache| {
            let generation = cache.refresh_domain(CacheDomain::Analytics)?;
            let total = if want_total {
                cache.get_history_total(key)
            } else {
                None
            };
            Ok((total, Some(generation)))
        })
        .unwrap_or((None, None))
    }

    pub(in crate::web) fn record_history_total(
        &self,
        key: HistoryFilterKey,
        total: i64,
        expected_gen: i64,
    ) {
        let _ = self.with_cache(|cache| {
            if cache.refresh_domain(CacheDomain::Analytics)? == expected_gen {
                cache.set_history_total(key, total);
            }
            Ok(())
        });
    }

    fn read<T>(&self, f: impl FnOnce(&Database) -> Result<T>) -> Result<T> {
        // Opening the cache sets up the schema, which a read-only connection cannot do.
        self.with_cache(|_| Ok(()))?;
        let reader = self.idle.lock().unwrap().pop();
        let db = match reader {
            Some(db) => db,
            None => Database::open_read_only(&self.path)?,
        };
        // One snapshot across all the queries making up a response.
        let tx = db.conn.unchecked_transaction()?;
        let result = f(&db);
        tx.commit()?;
        self.idle.lock().unwrap().push(db);
        result
    }
}

struct CachedResponse {
    key: CacheKey,
    domain: CacheDomain,
    created: Instant,
    body: CachedBody,
}

struct ResponseCache {
    // PRAGMA data_version is connection-local. Always sample the same
    // read-only observer, independent of which worker serves the request.
    observer: Database,
    version: i64,
    analytics_gen: i64,
    presence_gen: i64,
    entries: VecDeque<CachedResponse>,
    history_totals: HashMap<HistoryFilterKey, (Instant, i64)>,
}

impl ResponseCache {
    fn open(path: &Path) -> Result<Self> {
        Database::open(path)?;
        Self::open_initialized(path)
    }

    fn open_initialized(path: &Path) -> Result<Self> {
        let observer = Database::open_read_only(path)?;
        let version = observer.data_version()?;
        Ok(Self {
            observer,
            version,
            analytics_gen: 0,
            presence_gen: 0,
            entries: VecDeque::new(),
            history_totals: HashMap::new(),
        })
    }

    fn gen_for(&self, domain: CacheDomain) -> i64 {
        match domain {
            CacheDomain::Analytics => self.analytics_gen,
            CacheDomain::AnalyticsWithPresence => self.presence_gen,
        }
    }

    fn invalidate_all(&mut self) {
        self.entries.clear();
        self.history_totals.clear();
        self.analytics_gen = self.analytics_gen.wrapping_add(1);
        self.presence_gen = self.presence_gen.wrapping_add(1);
        if let Ok(version) = self.observer.data_version() {
            self.version = version;
        }
    }

    fn refresh(&mut self) -> Result<()> {
        let version = self.observer.data_version()?;
        if self.version != version {
            self.entries.clear();
            self.history_totals.clear();
            self.version = version;
            self.analytics_gen = self.analytics_gen.wrapping_add(1);
            self.presence_gen = self.presence_gen.wrapping_add(1);
        }
        Ok(())
    }

    fn refresh_domain(&mut self, domain: CacheDomain) -> Result<i64> {
        self.refresh()?;
        Ok(self.gen_for(domain))
    }

    /// Called immediately after an in-process commit proven to touch ONLY `table`.
    /// Because `sync_before_disjoint_commit` already checked `PRAGMA data_version` under the
    /// per-DB commit mutex and SQLite's write lock prior to commit, advancing `self.version` here
    /// avoids flushing unrelated domains. `PresenceSessions` always flushes `AnalyticsWithPresence`
    /// and bumps `presence_gen` even if `data_version` was already observed at `after`.
    fn note_disjoint_commit(&mut self, table: DisjointTable) -> Result<()> {
        let after = self.observer.data_version()?;
        self.version = after;
        match table {
            DisjointTable::Auxiliary => {}
            DisjointTable::PresenceSessions => {
                self.presence_gen = self.presence_gen.wrapping_add(1);
                self.entries
                    .retain(|entry| entry.domain != CacheDomain::AnalyticsWithPresence);
            }
        }
        Ok(())
    }

    fn get_history_total(&mut self, key: &HistoryFilterKey) -> Option<i64> {
        if let Some(&(created, total)) = self.history_totals.get(key) {
            if created.elapsed() < CACHE_TTL {
                return Some(total);
            }
            self.history_totals.remove(key);
        }
        None
    }

    fn set_history_total(&mut self, key: HistoryFilterKey, total: i64) {
        if self.history_totals.len() >= MAX_RESPONSES {
            self.history_totals
                .retain(|_, (created, _)| created.elapsed() < CACHE_TTL);
            if self.history_totals.len() >= MAX_RESPONSES {
                self.history_totals.clear();
            }
        }
        self.history_totals.insert(key, (Instant::now(), total));
    }

    /// What is kept under `key`, and the generation of `domain` that is current.
    fn lookup(&mut self, key: &CacheKey, domain: CacheDomain) -> Result<(Option<CachedBody>, i64)> {
        let version = self.refresh_domain(domain)?;
        Ok((self.get(key), version))
    }

    fn get(&mut self, key: &CacheKey) -> Option<CachedBody> {
        let i = self.entries.iter().position(|entry| &entry.key == key)?;
        let entry = self.entries.remove(i)?;
        if entry.created.elapsed() >= CACHE_TTL {
            return None;
        }
        let body = entry.body.clone();
        self.entries.push_back(entry);
        Some(body)
    }

    fn insert(&mut self, key: CacheKey, domain: CacheDomain, body: CachedBody) {
        if body.len() > MAX_BYTES {
            return;
        }
        self.entries
            .retain(|entry| entry.key != key && entry.created.elapsed() < CACHE_TTL);
        let mut size = self
            .entries
            .iter()
            .map(|entry| entry.body.len())
            .sum::<usize>()
            + body.len();
        while self.entries.len() >= MAX_RESPONSES || size > MAX_BYTES {
            size -= self.entries.pop_front().unwrap().body.len();
        }
        self.entries.push_back(CachedResponse {
            key,
            domain,
            created: Instant::now(),
            body,
        });
    }
}

pub(in crate::web) async fn run_db_read<T, F>(
    pool: Arc<ReadPool>,
    f: F,
) -> Result<T, (StatusCode, Json<ApiError>)>
where
    T: Send + 'static,
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    let permit = pool
        .permits
        .clone()
        .acquire_owned()
        .await
        .expect("read pool stays open");
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        pool.read(f)
    })
    .await
    .map_err(|e| internal_error(anyhow::anyhow!("Database task panicked: {e}")))?
    .map_err(|error| {
        let missing_pair = error.is::<crate::db::PairNotFound>();
        let (status, body) = internal_error(error);
        (
            if missing_pair {
                StatusCode::NOT_FOUND
            } else {
                status
            },
            body,
        )
    })
}

pub(super) type JsonResponse = Result<Response, Failure>;

/// Runs work on the database or on its answers away from the async runtime.
async fn off_runtime<T: Send + 'static>(
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T, Failure> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| internal_error(anyhow::anyhow!("Database task panicked: {e}")))?
        .map_err(internal_error)
}

/// Takes the query out of the list when it is done, also after a panic.
struct PendingEntry {
    pool: Arc<ReadPool>,
    key: (CacheKey, i64),
}

impl Drop for PendingEntry {
    fn drop(&mut self) {
        self.pool.pending.lock().unwrap().remove(&self.key);
    }
}

async fn compute<T, F>(
    pool: &Arc<ReadPool>,
    key: CacheKey,
    domain: CacheDomain,
    f: F,
) -> Result<CachedBody, Failure>
where
    T: Serialize + Send + 'static,
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    let (value, version) = run_db_read(pool.clone(), {
        let pool = pool.clone();
        move |db| {
            let version = pool.with_cache(|cache| cache.refresh_domain(domain))?;
            Ok((f(db)?, version))
        }
    })
    .await?;

    // The reader is free again by now: a large answer takes longer to write out and compress than
    // to query.
    let pool = pool.clone();
    off_runtime(move || {
        let body = CachedBody::encode(&value)?;
        pool.with_cache(|cache| {
            // A slow response must never replace a newer snapshot after a write.
            if cache.refresh_domain(domain)? == version {
                cache.insert(key, domain, body.clone());
            }
            Ok(())
        })?;
        Ok(body)
    })
    .await
}

/// Answers with JSON that is kept until the data changes. The same question asked by several pages
/// at once is one query.
pub(in crate::web) async fn cached_json<T, F>(
    pool: Arc<ReadPool>,
    uri: Uri,
    headers: &HeaderMap,
    account: Option<&crate::web::live::AccountProfile>,
    f: F,
) -> JsonResponse
where
    T: Serialize + Send + 'static,
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    let scope = serde_json::to_string(&account).map_err(|e| internal_error(e.into()))?;
    cached_json_in(pool, uri, headers, scope, CacheDomain::Analytics, f).await
}

/// Like [`cached_json`], for endpoints that also aggregate `presence_sessions` (`/api/overview`).
pub(in crate::web) async fn cached_json_with_presence<T, F>(
    pool: Arc<ReadPool>,
    uri: Uri,
    headers: &HeaderMap,
    account: Option<&crate::web::live::AccountProfile>,
    f: F,
) -> JsonResponse
where
    T: Serialize + Send + 'static,
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    let scope = serde_json::to_string(&account).map_err(|e| internal_error(e.into()))?;
    cached_json_in(
        pool,
        uri,
        headers,
        scope,
        CacheDomain::AnalyticsWithPresence,
        f,
    )
    .await
}

/// Like [`cached_json`], keyed by an arbitrary string scope (e.g. resolved own user URI).
pub(in crate::web) async fn cached_json_scoped<T, F>(
    pool: Arc<ReadPool>,
    uri: Uri,
    headers: &HeaderMap,
    scope: Option<&str>,
    f: F,
) -> JsonResponse
where
    T: Serialize + Send + 'static,
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    cached_json_in(
        pool,
        uri,
        headers,
        scope.unwrap_or_default().to_string(),
        CacheDomain::Analytics,
        f,
    )
    .await
}

async fn cached_json_in<T, F>(
    pool: Arc<ReadPool>,
    uri: Uri,
    headers: &HeaderMap,
    scope: String,
    domain: CacheDomain,
    f: F,
) -> JsonResponse
where
    T: Serialize + Send + 'static,
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    let wants_gzip = accepts_gzip(headers);
    let key = (uri, scope);
    // The observer has its own connection. Keep SQLite off the async runtime
    // without queueing hits behind long-running reads.
    let (hit, version) = off_runtime({
        let pool = pool.clone();
        let key = key.clone();
        move || pool.with_cache(|cache| cache.lookup(&key, domain))
    })
    .await?;
    if let Some(body) = hit {
        return Ok(body.into_response(wants_gzip));
    }

    let pending_key = (key.clone(), version);
    let mut answer = pool
        .pending
        .lock()
        .unwrap()
        .entry(pending_key.clone())
        .or_insert_with(|| {
            let (tx, rx) = watch::channel(None);
            let entry = PendingEntry {
                pool: pool.clone(),
                key: pending_key,
            };
            // On its own, so that a page that is closed does not take the answer from the others.
            tokio::spawn(async move {
                let body = compute(&entry.pool, key, domain, f).await;
                tx.send_replace(Some(body));
            });
            rx
        })
        .clone();
    let answer = match answer.wait_for(Option::is_some).await {
        Ok(answer) => answer.clone(),
        Err(_) => None,
    };
    answer
        .unwrap_or_else(|| Err(internal_error(anyhow::anyhow!("Database task panicked"))))
        .map(|body| body.into_response(wants_gzip))
}
