use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Result;
use axum::Json;
use axum::body::Bytes;
use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use tokio::sync::Semaphore;

use crate::db::Database;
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

pub(in crate::web) struct ReadPool {
    path: PathBuf,
    permits: Arc<Semaphore>,
    idle: Mutex<Vec<Database>>,
    cache: Mutex<Option<ResponseCache>>,
}

impl ReadPool {
    pub(in crate::web) fn new(path: &Path) -> Self {
        // Router construction is infallible. Retry initialization on first use
        // if the database was temporarily unavailable during startup.
        Self {
            path: path.to_owned(),
            permits: Arc::new(Semaphore::new(MAX_READERS)),
            idle: Mutex::new(Vec::new()),
            cache: Mutex::new(ResponseCache::open(path).ok()),
        }
    }

    #[cfg(test)]
    pub(in crate::web) fn hold_all_readers(&self) -> tokio::sync::SemaphorePermit<'_> {
        self.permits.try_acquire_many(MAX_READERS as u32).unwrap()
    }

    fn read<T>(&self, f: impl FnOnce(&Database) -> Result<T>) -> Result<T> {
        {
            let mut cache = self.cache.lock().unwrap();
            if cache.is_none() {
                *cache = Some(ResponseCache::open(&self.path)?);
            }
        }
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
    key: (Uri, String),
    created: Instant,
    body: Bytes,
}

struct ResponseCache {
    // PRAGMA data_version is connection-local. Always sample the same
    // read-only observer, independent of which worker serves the request.
    observer: Database,
    version: i64,
    entries: VecDeque<CachedResponse>,
}

impl ResponseCache {
    fn open(path: &Path) -> Result<Self> {
        Database::open(path)?;
        let observer = Database::open_read_only(path)?;
        let version = observer.data_version()?;
        Ok(Self {
            observer,
            version,
            entries: VecDeque::new(),
        })
    }

    fn refresh(&mut self) -> Result<i64> {
        let version = self.observer.data_version()?;
        if self.version != version {
            self.entries.clear();
            self.version = version;
        }
        Ok(version)
    }

    fn lookup(&mut self, key: &(Uri, String)) -> Result<Option<Bytes>> {
        self.refresh()?;
        Ok(self.get(key))
    }

    fn get(&mut self, key: &(Uri, String)) -> Option<Bytes> {
        let i = self.entries.iter().position(|entry| &entry.key == key)?;
        let entry = self.entries.remove(i)?;
        if entry.created.elapsed() >= CACHE_TTL {
            return None;
        }
        let body = entry.body.clone();
        self.entries.push_back(entry);
        Some(body)
    }

    fn insert(&mut self, key: (Uri, String), body: Bytes) {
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
            created: Instant::now(),
            body,
        });
    }
}

pub(super) async fn run_db_read<T, F>(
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

pub(super) type JsonResponse = Result<Response, (StatusCode, Json<ApiError>)>;

pub(in crate::web) async fn cached_json<T: Serialize, F>(
    pool: Arc<ReadPool>,
    uri: Uri,
    account: Option<&crate::web::live::AccountProfile>,
    f: F,
) -> JsonResponse
where
    F: FnOnce(&Database) -> Result<T> + Send + 'static,
{
    let key = (
        uri,
        serde_json::to_string(&account).map_err(|e| internal_error(e.into()))?,
    );
    // The observer has its own connection. Keep SQLite off the async runtime
    // without queueing hits behind long-running reads.
    let hit = tokio::task::spawn_blocking({
        let pool = pool.clone();
        let key = key.clone();
        move || {
            let mut guard = pool.cache.lock().unwrap();
            let Some(cache) = guard.as_mut() else {
                return Ok(None);
            };
            cache.lookup(&key)
        }
    })
    .await
    .map_err(|e| internal_error(anyhow::anyhow!("Cache lookup panicked: {e}")))?
    .map_err(internal_error)?;
    let response =
        |bytes: Bytes| ([(header::CONTENT_TYPE, "application/json")], bytes).into_response();
    if let Some(bytes) = hit {
        return Ok(response(bytes));
    }

    let bytes = run_db_read(pool.clone(), move |db| {
        // Another reader may have filled the cache while we waited for a permit.
        let version = {
            let mut guard = pool.cache.lock().unwrap();
            let cache = guard.as_mut().expect("initialized by ReadPool::read");
            if let Some(hit) = cache.lookup(&key)? {
                return Ok(hit);
            }
            cache.version
        };
        let body = Bytes::from(serde_json::to_vec(&f(db)?)?);
        let mut guard = pool.cache.lock().unwrap();
        let cache = guard.as_mut().expect("initialized by ReadPool::read");
        // A slow response must never replace a newer snapshot after a write.
        if cache.refresh()? == version {
            cache.insert(key, body.clone());
        }
        Ok(body)
    })
    .await?;
    Ok(response(bytes))
}
