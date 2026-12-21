//! Album covers for the cards. The address comes from a stranger, so only Spotify's image hosts
//! are ever contacted, and what they send is decoded and drawn again before it is passed on.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use reqwest::Client;
use reqwest::redirect::Policy;
use tokio::sync::Semaphore;
use url::Url;

use crate::web::embed::encode_base64;
use crate::web::embed::palette::read_cover;
use crate::web::embed::scarf::KnittedCover;

use super::read_capped;

const HOSTS: [&str; 2] = ["i.scdn.co", "mosaic.scdn.co"];
const MAX_URL_LEN: usize = 200;
const MAX_IMAGE_BYTES: usize = 512 * 1024;
/// Everything together, waiting for a free download included. GitHub gives up on slow images.
const TIMEOUT: Duration = Duration::from_secs(4);
const MAX_DOWNLOADS: usize = 4;
const MAX_CACHED: usize = 1_000;
const RETRY_FAILED_AFTER: Duration = Duration::from_secs(60);

/// Accepts plain `https` addresses on Spotify's image hosts and nothing else.
pub fn spotify_cover_url(raw: &str) -> Option<Url> {
    if raw.len() > MAX_URL_LEN {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let plain = url.scheme() == "https"
        && url.host_str().is_some_and(|host| HOSTS.contains(&host))
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    plain.then_some(url)
}

/// A cover in the forms the cards show it in.
pub struct DrawnCover {
    /// A small `data:` image.
    pub thumbnail: String,
    pub knitted: KnittedCover,
}

/// Covers never change, so one is good until the cache needs the room.
struct Cached {
    cover: Option<Arc<DrawnCover>>,
    used_at: Instant,
    fetched_at: Instant,
}

pub struct Covers {
    client: Client,
    cache: Mutex<HashMap<String, Cached>>,
    downloads: Semaphore,
}

impl Covers {
    pub fn new() -> reqwest::Result<Self> {
        Ok(Self {
            client: client()?,
            cache: Mutex::default(),
            downloads: Semaphore::new(MAX_DOWNLOADS),
        })
    }

    /// The cover, or `None` when it cannot be had right now.
    pub async fn get(&self, raw_url: &str) -> Option<Arc<DrawnCover>> {
        let url = spotify_cover_url(raw_url)?;
        if let Some(known) = self.cached(raw_url) {
            return known;
        }
        tokio::time::timeout(TIMEOUT, async {
            let _permit = self.downloads.acquire().await.ok()?;
            // Whoever held the permit before may have fetched the same cover.
            if let Some(known) = self.cached(raw_url) {
                return known;
            }
            let cover = match download(&self.client, url).await {
                Some(image) => tokio::task::spawn_blocking(move || draw(&image))
                    .await
                    .ok()?,
                None => None,
            };
            self.remember(raw_url, cover.clone());
            cover
        })
        .await
        .ok()?
    }

    /// `None` if this cover should be downloaded, `Some(None)` if that just failed.
    fn cached(&self, url: &str) -> Option<Option<Arc<DrawnCover>>> {
        let mut cache = self.cache.lock().unwrap();
        let entry = cache.get_mut(url)?;
        if entry.cover.is_none() && entry.fetched_at.elapsed() > RETRY_FAILED_AFTER {
            return None;
        }
        entry.used_at = Instant::now();
        Some(entry.cover.clone())
    }

    fn remember(&self, url: &str, cover: Option<Arc<DrawnCover>>) {
        let mut cache = self.cache.lock().unwrap();
        if cache.len() >= MAX_CACHED
            && let Some(oldest) = cache.iter().min_by_key(|(_, c)| c.used_at)
        {
            let oldest = oldest.0.clone();
            cache.remove(&oldest);
        }
        let now = Instant::now();
        let entry = Cached {
            cover,
            used_at: now,
            fetched_at: now,
        };
        cache.insert(url.to_string(), entry);
    }
}

fn client() -> reqwest::Result<Client> {
    Client::builder()
        // A redirect could lead anywhere, and Spotify's image hosts do not need one.
        .redirect(Policy::none())
        .timeout(TIMEOUT)
        .user_agent(concat!("bside-relay/", env!("CARGO_PKG_VERSION")))
        .build()
}

async fn download(client: &Client, url: Url) -> Option<Vec<u8>> {
    let response = client.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    read_capped(response, MAX_IMAGE_BYTES).await
}

fn draw(image: &[u8]) -> Option<Arc<DrawnCover>> {
    let cover = read_cover(image)?;
    let thumbnail = encode_base64(&cover.thumbnail_jpeg);
    Some(Arc::new(DrawnCover {
        thumbnail: format!("data:image/jpeg;base64,{thumbnail}"),
        knitted: cover.knitted,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    use axum::Router;
    use axum::response::Redirect;
    use axum::routing::get;

    #[test]
    fn only_spotify_image_hosts_are_allowed() {
        for ok in [
            "https://i.scdn.co/image/ab67616d00004851aabbcc",
            "https://mosaic.scdn.co/300/abc",
            "https://I.SCDN.CO:443/image/abc",
        ] {
            assert!(spotify_cover_url(ok).is_some(), "{ok}");
        }
        for bad in [
            "http://i.scdn.co/image/abc",
            "https://i.scdn.co:8443/image/abc",
            "https://i.scdn.co.example.com/image/abc",
            "https://example.com/i.scdn.co",
            "https://i.scdn.co@example.com/image/abc",
            "https://user@i.scdn.co/image/abc",
            "https://example.com\\@i.scdn.co/image/abc",
            "https://i.scdn.co./image/abc",
            "https://scdn.co/image/abc",
            "https://127.0.0.1/image/abc",
            "https://i.scdn.co/image/abc?next=https://example.com",
            "//i.scdn.co/image/abc",
            "file:///etc/passwd",
            "",
        ] {
            assert!(spotify_cover_url(bad).is_none(), "{bad}");
        }
        let long = format!("https://i.scdn.co/image/{}", "a".repeat(MAX_URL_LEN));
        assert!(spotify_cover_url(&long).is_none());
    }

    #[tokio::test]
    async fn downloads_do_not_follow_redirects_and_stop_at_the_size_limit() {
        let app = Router::new()
            .route("/ok", get(|| async { vec![7u8; 100] }))
            .route("/moved", get(|| async { Redirect::temporary("/ok") }))
            .route("/big", get(|| async { vec![7u8; MAX_IMAGE_BYTES + 1] }))
            .route(
                // No length up front, so only counting can catch it.
                "/endless",
                get(|| async {
                    let chunk = Ok::<_, std::io::Error>(bytes::Bytes::from(vec![7u8; 64 * 1024]));
                    axum::body::Body::from_stream(futures_util::stream::repeat_with(move || {
                        chunk.as_ref().map(Clone::clone).map_err(|_| "never")
                    }))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await });

        let client = client().unwrap();
        let fetch = |path: &str| download(&client, base.join(path).unwrap());
        assert_eq!(fetch("/ok").await.map(|b| b.len()), Some(100));
        assert_eq!(fetch("/moved").await, None);
        assert_eq!(fetch("/big").await, None);
        assert_eq!(fetch("/endless").await, None);
    }
}
