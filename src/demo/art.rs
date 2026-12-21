//! Artwork for `bside demo`, served same-origin under `/demo-art/...` so the dashboard's
//! canvas-based accent extraction can read the pixels.
//!
//! * Album covers, artist photos and podcast art are the real images from the catalog. The
//!   server downloads them once ([`RemoteImages`]), keeps them in memory and on disk, and falls
//!   back to generated SVG art when there is no network.
//! * Playlists without custom art get Spotify's 2x2 mosaic of their first four album covers.
//! * Profile pictures are embedded JPEGs (`assets/avatars`).

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use futures_util::StreamExt;

use super::dataset::{ArtStyle, Catalog, GENRES, PERSONAS, hsl_hex};
use super::rng::{Rng, fnv1a};

/// Profile pictures, `assets/avatars/01.jpg` .. `17.jpg` (256x256).
const AVATARS: [&[u8]; 17] = [
    include_bytes!("assets/avatars/01.jpg"),
    include_bytes!("assets/avatars/02.jpg"),
    include_bytes!("assets/avatars/03.jpg"),
    include_bytes!("assets/avatars/04.jpg"),
    include_bytes!("assets/avatars/05.jpg"),
    include_bytes!("assets/avatars/06.jpg"),
    include_bytes!("assets/avatars/07.jpg"),
    include_bytes!("assets/avatars/08.jpg"),
    include_bytes!("assets/avatars/09.jpg"),
    include_bytes!("assets/avatars/10.jpg"),
    include_bytes!("assets/avatars/11.jpg"),
    include_bytes!("assets/avatars/12.jpg"),
    include_bytes!("assets/avatars/13.jpg"),
    include_bytes!("assets/avatars/14.jpg"),
    include_bytes!("assets/avatars/15.jpg"),
    include_bytes!("assets/avatars/16.jpg"),
    include_bytes!("assets/avatars/17.jpg"),
];

fn avatar_bytes(n: u8) -> &'static [u8] {
    AVATARS[(n as usize).clamp(1, AVATARS.len()) - 1]
}

pub enum ArtItem {
    Svg(Arc<str>),
    Jpeg(&'static [u8]),
    /// A downloaded image, with generated art if it can't be fetched.
    Remote {
        url: String,
        fallback: Arc<str>,
    },
    /// Spotify-style 2x2 playlist mosaic of four remote covers.
    Mosaic {
        urls: Vec<String>,
        fallback: Arc<str>,
    },
}

pub struct ArtRegistry {
    items: HashMap<String, ArtItem>,
}

impl ArtRegistry {
    pub fn build(cat: &Catalog) -> Self {
        let mut items: HashMap<String, ArtItem> = HashMap::new();
        let mut album_fallback: Vec<Arc<str>> = Vec::with_capacity(cat.albums.len());

        for (idx, album) in cat.albums.iter().enumerate() {
            let genre = cat.artists[album.artist].genre;
            let seed = cat.seed ^ fnv1a(&album.id);
            let svg: Arc<str> = wrap(&cover_inner(
                GENRES[genre].style,
                genre,
                seed,
                &format!("a{idx}"),
            ))
            .into();
            album_fallback.push(Arc::clone(&svg));
            items.insert(
                album.art_key.clone(),
                ArtItem::Remote {
                    url: album.cover.clone(),
                    fallback: svg,
                },
            );
        }

        for (idx, pl) in cat.playlists.iter().enumerate() {
            let genre = dominant_genre(cat, &pl.tracks);
            let fallback: Arc<str> = wrap(&playlist_inner(
                genre,
                cat.seed ^ fnv1a(&pl.id),
                &format!("p{idx}"),
            ))
            .into();
            let mut albums: Vec<usize> = Vec::new();
            for t in &pl.tracks {
                let a = cat.tracks[*t].album;
                if !albums.contains(&a) {
                    albums.push(a);
                }
                if albums.len() == 4 {
                    break;
                }
            }
            let item = match albums.as_slice() {
                // Custom art (or too few albums for a mosaic): one cover, full size.
                [first, ..] if pl.custom_art || albums.len() < 4 => ArtItem::Remote {
                    url: cat.albums[*first].cover.clone(),
                    fallback,
                },
                [_, _, _, _] => ArtItem::Mosaic {
                    urls: albums
                        .iter()
                        .map(|a| resized(&cat.albums[*a].cover, 320))
                        .collect(),
                    fallback,
                },
                _ => ArtItem::Svg(fallback),
            };
            items.insert(pl.art_key.clone(), item);
        }

        for person in &cat.people {
            items.insert(
                person.avatar_key.clone(),
                ArtItem::Jpeg(avatar_bytes(PERSONAS[person.persona].avatar)),
            );
        }

        for extra in &cat.extras {
            if let (Some(key), Some(n)) = (&extra.avatar_key, extra.avatar) {
                items.insert(key.clone(), ArtItem::Jpeg(avatar_bytes(n)));
            }
        }

        for (idx, artist) in cat.artists.iter().enumerate() {
            let seed = cat.seed ^ fnv1a(&artist.id);
            let mut rng = Rng::new(seed);
            let hues = GENRES[artist.genre].hues;
            let h1 = *rng.pick(hues);
            let h2 = *rng.pick(hues);
            let fallback: Arc<str> =
                wrap(&avatar_inner(h1, h2 + 30.0, seed, &format!("r{idx}"))).into();
            let item = match &artist.picture {
                Some(url) => ArtItem::Remote {
                    url: url.clone(),
                    fallback,
                },
                None => ArtItem::Svg(fallback),
            };
            items.insert(format!("artist/{}", artist.id), item);
        }

        for (idx, show) in cat.shows.iter().enumerate() {
            let seed = cat.seed ^ fnv1a(&show.id);
            items.insert(
                show.art_key.clone(),
                ArtItem::Remote {
                    url: show.cover.clone(),
                    fallback: wrap(&cover_inner(ArtStyle::Blocks, 2, seed, &format!("s{idx}")))
                        .into(),
                },
            );
        }

        Self { items }
    }

    pub fn get(&self, key: &str) -> Option<&ArtItem> {
        self.items.get(key)
    }

    /// Every remote image the registry may need, for warming the cache.
    pub fn remote_urls(&self) -> Vec<String> {
        let mut urls: Vec<String> = Vec::new();
        for item in self.items.values() {
            match item {
                ArtItem::Remote { url, .. } => urls.push(url.clone()),
                ArtItem::Mosaic { urls: tiles, .. } => urls.extend(tiles.iter().cloned()),
                ArtItem::Svg(_) | ArtItem::Jpeg(_) => {}
            }
        }
        urls.sort();
        urls.dedup();
        urls
    }
}

/// Same image at another size (Deezer encodes the size in the path).
fn resized(url: &str, px: u32) -> String {
    match url.find("/640x640-") {
        Some(pos) => format!("{}/{px}x{px}-{}", &url[..pos], &url[pos + 9..]),
        None => url.to_string(),
    }
}

/// Downloads remote artwork once and keeps it in memory and (optionally) on disk.
pub struct RemoteImages {
    client: Option<reqwest::Client>,
    dir: Option<PathBuf>,
    mem: Mutex<HashMap<String, Bytes>>,
    mosaics: Mutex<HashMap<String, Bytes>>,
    /// After a network-level failure, skip downloads until this instant (serve fallbacks).
    offline_until: Mutex<Option<Instant>>,
}

impl RemoteImages {
    /// Never touches the network: every remote image uses its generated fallback.
    pub fn offline() -> Self {
        Self {
            client: None,
            dir: None,
            mem: Mutex::new(HashMap::new()),
            mosaics: Mutex::new(HashMap::new()),
            offline_until: Mutex::new(None),
        }
    }

    /// Downloads on demand, caching files under `dir`.
    pub fn new(dir: Option<PathBuf>) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(12))
            .user_agent(concat!("bside-demo/", env!("CARGO_PKG_VERSION")))
            .build()
            .ok();
        if let Some(dir) = &dir {
            let _ = std::fs::create_dir_all(dir);
        }
        Self {
            client,
            dir,
            ..Self::offline()
        }
    }

    fn disk_path(&self, url: &str) -> Option<PathBuf> {
        self.dir
            .as_ref()
            .map(|d| d.join(format!("{:016x}.jpg", fnv1a(url))))
    }

    pub async fn get(&self, url: &str) -> Option<Bytes> {
        if let Some(hit) = self.mem.lock().unwrap().get(url) {
            return Some(hit.clone());
        }
        if let Some(path) = self.disk_path(url)
            && let Ok(data) = std::fs::read(&path)
            && !data.is_empty()
        {
            let data = Bytes::from(data);
            self.mem
                .lock()
                .unwrap()
                .insert(url.to_string(), data.clone());
            return Some(data);
        }
        let client = self.client.as_ref()?;
        if self
            .offline_until
            .lock()
            .unwrap()
            .is_some_and(|until| Instant::now() < until)
        {
            return None;
        }
        let data = match client.get(url).send().await {
            Ok(resp) if resp.status().is_success() => resp.bytes().await.ok()?,
            Ok(_) => return None,
            Err(_) => {
                *self.offline_until.lock().unwrap() =
                    Some(Instant::now() + Duration::from_secs(60));
                return None;
            }
        };
        if data.is_empty() {
            return None;
        }
        if let Some(path) = self.disk_path(url) {
            let tmp = path.with_extension(format!("tmp{}", std::process::id()));
            // Small files: plain blocking IO is fine here.
            if std::fs::write(&tmp, &data).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            }
        }
        self.mem
            .lock()
            .unwrap()
            .insert(url.to_string(), data.clone());
        Some(data)
    }

    async fn mosaic(&self, key: &str, urls: &[String]) -> Option<Bytes> {
        if let Some(hit) = self.mosaics.lock().unwrap().get(key) {
            return Some(hit.clone());
        }
        let tiles = futures_util::future::join_all(urls.iter().map(|u| self.get(u))).await;
        let mut svg = String::from(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640">"#,
        );
        for (slot, tile) in tiles.into_iter().enumerate() {
            let tile = tile?;
            let _ = write!(
                svg,
                r#"<image x="{x}" y="{y}" width="320" height="320" preserveAspectRatio="xMidYMid slice" href="data:image/jpeg;base64,{data}"/>"#,
                x = (slot % 2) * 320,
                y = (slot / 2) * 320,
                data = base64(&tile),
            );
        }
        svg.push_str("</svg>");
        let svg = Bytes::from(svg);
        self.mosaics
            .lock()
            .unwrap()
            .insert(key.to_string(), svg.clone());
        Some(svg)
    }

    /// Downloads `urls` in the background so the first page load is instant.
    pub async fn prefetch(self: Arc<Self>, urls: Vec<String>) {
        futures_util::stream::iter(urls)
            .map(|url| {
                let this = Arc::clone(&self);
                async move {
                    let _ = this.get(&url).await;
                }
            })
            .buffer_unordered(8)
            .collect::<Vec<()>>()
            .await;
    }
}

fn base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

pub struct ArtState {
    pub registry: Arc<ArtRegistry>,
    pub images: Arc<RemoteImages>,
}

impl ArtState {
    /// Resolves a `/demo-art/<kind>/<file>` path directly to `(bytes, mime_type)` for in-process
    /// consumers like SVG embed cards.
    pub async fn resolve_local_asset(&self, path: &str) -> Option<(Bytes, &'static str)> {
        let rest = path.strip_prefix("/demo-art/")?;
        let (kind, file) = rest.split_once('/')?;
        let id = file.split('.').next().unwrap_or_default();
        let key = format!("{kind}/{id}");
        let item = self.registry.get(&key)?;
        match item {
            ArtItem::Svg(s) => Some((Bytes::from(s.to_string()), "image/svg+xml")),
            ArtItem::Jpeg(data) => Some((Bytes::from_static(data), "image/jpeg")),
            ArtItem::Remote { url, fallback } => match self.images.get(url).await {
                Some(data) => Some((data, "image/jpeg")),
                None => Some((Bytes::from(fallback.to_string()), "image/svg+xml")),
            },
            ArtItem::Mosaic { urls, fallback } => match self.images.mosaic(&key, urls).await {
                Some(data) => Some((data, "image/svg+xml")),
                None => Some((Bytes::from(fallback.to_string()), "image/svg+xml")),
            },
        }
    }
}

impl crate::web::LocalArtResolver for ArtState {
    fn resolve<'a>(&'a self, path: &'a str) -> crate::web::LocalArtFuture<'a> {
        Box::pin(self.resolve_local_asset(path))
    }
}

fn image_response(body: Bytes, content_type: &'static str, cache: &'static str) -> Response {
    let mut resp = (StatusCode::OK, body).into_response();
    let headers = resp.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    resp
}

const LONG_CACHE: &str = "public, max-age=86400";
/// Fallback art is retried soon, in case the network comes back.
const SHORT_CACHE: &str = "public, max-age=60";

pub async fn art_handler(
    State(state): State<Arc<ArtState>>,
    Path((kind, file)): Path<(String, String)>,
) -> Response {
    let id = file.split('.').next().unwrap_or_default();
    let key = format!("{kind}/{id}");
    let Some(item) = state.registry.get(&key) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let svg =
        |s: &Arc<str>, cache| image_response(Bytes::from(s.to_string()), "image/svg+xml", cache);
    match item {
        ArtItem::Svg(s) => svg(s, LONG_CACHE),
        ArtItem::Jpeg(data) => image_response(Bytes::from_static(data), "image/jpeg", LONG_CACHE),
        ArtItem::Remote { url, fallback } => match state.images.get(url).await {
            Some(data) => image_response(data, "image/jpeg", LONG_CACHE),
            None => svg(fallback, SHORT_CACHE),
        },
        ArtItem::Mosaic { urls, fallback } => match state.images.mosaic(&key, urls).await {
            Some(data) => image_response(data, "image/svg+xml", LONG_CACHE),
            None => svg(fallback, SHORT_CACHE),
        },
    }
}

fn dominant_genre(cat: &Catalog, tracks: &[usize]) -> usize {
    let mut counts = [0usize; 8];
    for t in tracks {
        counts[cat.genre_of_track(*t)] += 1;
    }
    counts
        .iter()
        .enumerate()
        .max_by_key(|(_, c)| **c)
        .map(|(g, _)| g)
        .unwrap_or(0)
}

fn wrap(inner: &str) -> String {
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">{inner}</svg>"#
    )
}

fn grain(id: &str) -> String {
    format!(
        r#"<filter id="{id}n" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="600" height="600" filter="url(#{id}n)" opacity="0.13" style="mix-blend-mode:overlay"/>"#
    )
}

fn soft_blob(out: &mut String, id: &str, cx: f64, cy: f64, r: f64, color: &str, opacity: f64) {
    let _ = write!(
        out,
        r#"<radialGradient id="{id}"><stop offset="0" stop-color="{color}" stop-opacity="{opacity:.2}"/><stop offset="0.55" stop-color="{color}" stop-opacity="{half:.2}"/><stop offset="1" stop-color="{color}" stop-opacity="0"/></radialGradient><circle cx="{cx:.0}" cy="{cy:.0}" r="{r:.0}" fill="url(#{id})"/>"#,
        half = opacity * 0.55
    );
}

fn linear(id: &str, x2: f64, y2: f64, stops: &[(f64, String)]) -> String {
    let mut s = format!(r#"<linearGradient id="{id}" x1="0" y1="0" x2="{x2}" y2="{y2}">"#);
    for (off, color) in stops {
        let _ = write!(s, r#"<stop offset="{off}" stop-color="{color}"/>"#);
    }
    s.push_str("</linearGradient>");
    s
}

/// Inner SVG content (600x600 canvas) for an album cover.
fn cover_inner(style: ArtStyle, genre: usize, seed: u64, p: &str) -> String {
    let mut rng = Rng::new(seed);
    let hues = GENRES[genre].hues;
    let h0 = *rng.pick(hues) + rng.range_f64(-10.0, 10.0);
    let h1 = *rng.pick(hues) + rng.range_f64(-14.0, 14.0);
    let mut s = String::with_capacity(4096);
    match style {
        ArtStyle::Aura => {
            let h2 = h0 + rng.range_f64(25.0, 60.0);
            s.push_str(&linear(
                &format!("{p}bg"),
                1.0,
                1.0,
                &[(0.0, hsl_hex(h0, 0.6, 0.3)), (1.0, hsl_hex(h1, 0.65, 0.46))],
            ));
            let _ = write!(s, r#"<rect width="600" height="600" fill="url(#{p}bg)"/>"#);
            let blobs = [
                (hsl_hex(h0, 0.9, 0.62), 0.95),
                (hsl_hex(h1, 0.85, 0.6), 0.9),
                (hsl_hex(h2, 0.92, 0.7), 0.85),
                (hsl_hex(h0 + 180.0, 0.6, 0.6), 0.35),
            ];
            for (i, (color, op)) in blobs.iter().enumerate() {
                soft_blob(
                    &mut s,
                    &format!("{p}b{i}"),
                    rng.range_f64(60.0, 540.0),
                    rng.range_f64(60.0, 540.0),
                    rng.range_f64(200.0, 340.0),
                    color,
                    *op,
                );
            }
            let _ = write!(
                s,
                r##"<circle cx="{:.0}" cy="{:.0}" r="{:.0}" fill="none" stroke="#ffffff" stroke-opacity="0.38" stroke-width="2"/>"##,
                rng.range_f64(180.0, 420.0),
                rng.range_f64(180.0, 420.0),
                rng.range_f64(50.0, 130.0)
            );
        }
        ArtStyle::Stripes => {
            let bg = hsl_hex(h0, 0.55, 0.11);
            let c1 = hsl_hex(h0, 0.9, 0.55);
            let c2 = hsl_hex(h1, 0.9, 0.6);
            let _ = write!(s, r#"<rect width="600" height="600" fill="{bg}"/>"#);
            let angle = rng.range_f64(-40.0, -20.0);
            let _ = write!(s, r#"<g transform="rotate({angle:.1} 300 300)">"#);
            let mut y = -300.0;
            let mut i = 0;
            while y < 900.0 {
                let w = rng.range_f64(18.0, 64.0);
                let color = match i % 3 {
                    0 => c1.as_str(),
                    1 => c2.as_str(),
                    _ => "#f5f1e8",
                };
                if rng.chance(0.75) {
                    let _ = write!(
                        s,
                        r#"<rect x="-300" y="{y:.0}" width="1200" height="{w:.0}" fill="{color}" opacity="{:.2}"/>"#,
                        rng.range_f64(0.75, 1.0)
                    );
                }
                y += w + rng.range_f64(16.0, 70.0);
                i += 1;
            }
            s.push_str("</g>");
            let _ = write!(
                s,
                r#"<circle cx="{:.0}" cy="{:.0}" r="{:.0}" fill="{}"/>"#,
                rng.range_f64(120.0, 480.0),
                rng.range_f64(120.0, 480.0),
                rng.range_f64(70.0, 130.0),
                hsl_hex(h1 + 160.0, 0.95, 0.58)
            );
        }
        ArtStyle::Blocks => {
            let dark = rng.chance(0.5);
            let bg = if dark {
                hsl_hex(h0, 0.35, 0.1)
            } else {
                hsl_hex(h0 + 20.0, 0.38, 0.9)
            };
            let ink = if dark {
                "#f2ede3".to_string()
            } else {
                hsl_hex(220.0, 0.35, 0.12)
            };
            let c1 = hsl_hex(h0, 0.82, 0.52);
            let c2 = hsl_hex(h1, 0.85, 0.56);
            let _ = write!(s, r#"<rect width="600" height="600" fill="{bg}"/>"#);
            let split = rng.range_f64(180.0, 360.0);
            let _ = write!(
                s,
                r#"<rect x="0" y="{split:.0}" width="600" height="{:.0}" fill="{c1}"/>"#,
                600.0 - split
            );
            let bx = rng.range_f64(40.0, 300.0);
            let _ = write!(
                s,
                r#"<rect x="{bx:.0}" y="{:.0}" width="{:.0}" height="{:.0}" fill="{c2}"/>"#,
                rng.range_f64(40.0, 160.0),
                rng.range_f64(120.0, 240.0),
                rng.range_f64(180.0, 380.0)
            );
            let _ = write!(
                s,
                r#"<circle cx="{:.0}" cy="{:.0}" r="{:.0}" fill="{ink}"/>"#,
                rng.range_f64(330.0, 520.0),
                rng.range_f64(120.0, 300.0),
                rng.range_f64(40.0, 90.0)
            );
            for k in 0..rng.range(3, 7) {
                let y = 40.0 + k as f64 * 22.0;
                let _ = write!(
                    s,
                    r#"<rect x="40" y="{y:.0}" width="{:.0}" height="6" fill="{ink}" opacity="0.85"/>"#,
                    rng.range_f64(90.0, 220.0)
                );
            }
        }
        ArtStyle::Chrome => {
            let h2 = h1 + rng.range_f64(40.0, 90.0);
            s.push_str(&linear(
                &format!("{p}bg"),
                0.3,
                1.0,
                &[
                    (0.0, hsl_hex(h0, 0.95, 0.62)),
                    (0.55, hsl_hex(h1, 0.95, 0.58)),
                    (1.0, hsl_hex(h2, 0.9, 0.55)),
                ],
            ));
            let _ = write!(s, r#"<rect width="600" height="600" fill="url(#{p}bg)"/>"#);
            for i in 0..rng.range(3, 6) {
                let _ = write!(
                    s,
                    r##"<circle cx="{:.0}" cy="{:.0}" r="{:.0}" fill="#ffffff" fill-opacity="0.12" stroke="#ffffff" stroke-opacity="0.55" stroke-width="{}"/>"##,
                    rng.range_f64(60.0, 540.0),
                    rng.range_f64(60.0, 540.0),
                    rng.range_f64(30.0, 110.0),
                    2 + i % 3
                );
            }
            for _ in 0..rng.range(3, 7) {
                let cx = rng.range_f64(60.0, 540.0);
                let cy = rng.range_f64(60.0, 540.0);
                let r = rng.range_f64(18.0, 70.0);
                let k = r * 0.16;
                let _ = write!(
                    s,
                    r##"<path d="M{cx:.0} {:.0} Q{:.0} {:.0} {:.0} {cy:.0} Q{:.0} {:.0} {cx:.0} {:.0} Q{:.0} {:.0} {:.0} {cy:.0} Q{:.0} {:.0} {cx:.0} {:.0} Z" fill="#ffffff" fill-opacity="0.92"/>"##,
                    cy - r,
                    cx + k,
                    cy - k,
                    cx + r,
                    cx + k,
                    cy + k,
                    cy + r,
                    cx - k,
                    cy + k,
                    cx - r,
                    cx - k,
                    cy - k,
                    cy - r,
                );
            }
        }
        ArtStyle::Landscape => {
            let sky_h = h0 + 190.0;
            s.push_str(&linear(
                &format!("{p}sky"),
                0.0,
                1.0,
                &[
                    (0.0, hsl_hex(sky_h, 0.55, 0.72)),
                    (1.0, hsl_hex(h0 + 10.0, 0.85, 0.7)),
                ],
            ));
            let _ = write!(s, r#"<rect width="600" height="600" fill="url(#{p}sky)"/>"#);
            let _ = write!(
                s,
                r#"<circle cx="{:.0}" cy="{:.0}" r="{:.0}" fill="{}"/>"#,
                rng.range_f64(160.0, 440.0),
                rng.range_f64(170.0, 260.0),
                rng.range_f64(60.0, 105.0),
                hsl_hex(h0, 0.95, 0.6)
            );
            let land = [h1, h1 + 12.0, h1 - 10.0];
            for (layer, base) in [(0usize, 330.0), (1, 400.0), (2, 470.0)] {
                let mut d = format!("M0 {:.0}", base + rng.range_f64(-30.0, 30.0));
                let mut x = 0.0;
                while x < 600.0 {
                    let nx = (x + rng.range_f64(120.0, 220.0)).min(600.0);
                    let _ = write!(
                        d,
                        " Q{:.0} {:.0} {nx:.0} {:.0}",
                        (x + nx) / 2.0,
                        base - rng.range_f64(20.0, 110.0),
                        base + rng.range_f64(-25.0, 25.0)
                    );
                    x = nx;
                }
                d.push_str(" L600 600 L0 600 Z");
                let l = 0.42 - layer as f64 * 0.1;
                let _ = write!(
                    s,
                    r#"<path d="{d}" fill="{}"/>"#,
                    hsl_hex(land[layer], 0.5, l)
                );
            }
            for _ in 0..rng.range(2, 5) {
                let bx = rng.range_f64(80.0, 520.0);
                let by = rng.range_f64(70.0, 160.0);
                let _ = write!(
                    s,
                    r##"<path d="M{:.0} {by:.0} q8 -8 16 0 q8 -8 16 0" fill="none" stroke="#2a2420" stroke-width="3" stroke-linecap="round"/>"##,
                    bx
                );
            }
        }
        ArtStyle::Rings => {
            s.push_str(&linear(
                &format!("{p}bg"),
                1.0,
                1.0,
                &[
                    (0.0, hsl_hex(h0, 0.55, 0.16)),
                    (1.0, hsl_hex(h0 + 30.0, 0.4, 0.05)),
                ],
            ));
            let _ = write!(s, r#"<rect width="600" height="600" fill="url(#{p}bg)"/>"#);
            let cx = rng.range_f64(150.0, 450.0);
            let cy = rng.range_f64(150.0, 450.0);
            let color = hsl_hex(h0, 0.95, 0.58);
            soft_blob(&mut s, &format!("{p}h"), cx, cy, 330.0, &color, 0.55);
            let n = rng.range(12, 22);
            for i in 0..n {
                let r = 16.0 + i as f64 * rng.range_f64(15.0, 24.0);
                let op = 1.0 - i as f64 / n as f64 * 0.85;
                let _ = write!(
                    s,
                    r#"<circle cx="{cx:.0}" cy="{cy:.0}" r="{r:.0}" fill="none" stroke="{color}" stroke-opacity="{op:.2}" stroke-width="{}"/>"#,
                    if i % 4 == 0 { 9 } else { 3 }
                );
            }
            soft_blob(
                &mut s,
                &format!("{p}g"),
                cx,
                cy,
                140.0,
                &hsl_hex(h0 + 15.0, 1.0, 0.7),
                0.95,
            );
            for k in 0..12 {
                let v = k as f64 * 50.0;
                let _ = write!(
                    s,
                    r##"<path d="M{v:.0} 0 V600 M0 {v:.0} H600" stroke="#ffffff" stroke-opacity="0.05"/>"##
                );
            }
            let _ = write!(
                s,
                r#"<rect x="{:.0}" y="{:.0}" width="90" height="12" fill="{}"/>"#,
                rng.range_f64(30.0, 470.0),
                rng.range_f64(520.0, 560.0),
                hsl_hex(h1, 0.95, 0.6)
            );
        }
        ArtStyle::Window => {
            s.push_str(&linear(
                &format!("{p}bg"),
                0.0,
                1.0,
                &[
                    (0.0, hsl_hex(h0, 0.5, 0.24)),
                    (1.0, hsl_hex(h1, 0.62, 0.52)),
                ],
            ));
            let _ = write!(s, r#"<rect width="600" height="600" fill="url(#{p}bg)"/>"#);
            for _ in 0..rng.range(14, 30) {
                let _ = write!(
                    s,
                    r##"<circle cx="{:.0}" cy="{:.0}" r="{:.1}" fill="#fff7e0" fill-opacity="0.8"/>"##,
                    rng.range_f64(0.0, 600.0),
                    rng.range_f64(0.0, 300.0),
                    rng.range_f64(1.0, 2.6)
                );
            }
            let mx = rng.range_f64(150.0, 450.0);
            let my = rng.range_f64(110.0, 220.0);
            soft_blob(
                &mut s,
                &format!("{p}m"),
                mx,
                my,
                150.0,
                &hsl_hex(48.0, 0.95, 0.75),
                0.6,
            );
            let _ = write!(
                s,
                r#"<circle cx="{mx:.0}" cy="{my:.0}" r="54" fill="{}"/>"#,
                hsl_hex(46.0, 0.9, 0.84)
            );
            let frame = hsl_hex(h0, 0.35, 0.12);
            let _ = write!(
                s,
                r#"<rect x="0" y="0" width="600" height="600" fill="none" stroke="{frame}" stroke-width="60"/><rect x="292" y="0" width="16" height="600" fill="{frame}"/><rect x="0" y="292" width="600" height="16" fill="{frame}"/>"#
            );
            let _ = write!(
                s,
                r#"<rect x="0" y="520" width="600" height="80" fill="{frame}"/>"#
            );
            let px = rng.range_f64(380.0, 500.0);
            let leaf = hsl_hex(h1 + 120.0, 0.55, 0.4);
            for k in 0..5 {
                let ang = -60.0 + k as f64 * 30.0;
                let _ = write!(
                    s,
                    r#"<ellipse cx="{px:.0}" cy="470" rx="16" ry="58" fill="{leaf}" transform="rotate({ang:.0} {px:.0} 520)"/>"#
                );
            }
            let _ = write!(
                s,
                r#"<rect x="{:.0}" y="500" width="64" height="40" rx="6" fill="{}"/>"#,
                px - 32.0,
                hsl_hex(h0 + 30.0, 0.7, 0.55)
            );
        }
        ArtStyle::Sunset => {
            s.push_str(&linear(
                &format!("{p}sky"),
                0.0,
                1.0,
                &[
                    (0.0, hsl_hex(h1 + 260.0, 0.6, 0.3)),
                    (0.5, hsl_hex(330.0 + rng.range_f64(-10.0, 10.0), 0.85, 0.58)),
                    (1.0, hsl_hex(h0, 0.95, 0.62)),
                ],
            ));
            s.push_str(&linear(
                &format!("{p}sun"),
                0.0,
                1.0,
                &[
                    (0.0, hsl_hex(50.0, 1.0, 0.66)),
                    (1.0, hsl_hex(h0 - 8.0, 0.95, 0.58)),
                ],
            ));
            let _ = write!(s, r#"<rect width="600" height="600" fill="url(#{p}sky)"/>"#);
            let sx = rng.range_f64(220.0, 380.0);
            let _ = write!(
                s,
                r#"<clipPath id="{p}cut"><rect x="0" y="0" width="600" height="300"/>"#
            );
            for k in 0..6 {
                let y = 300.0 + k as f64 * 18.0;
                let _ = write!(
                    s,
                    r#"<rect x="0" y="{y:.0}" width="600" height="{:.0}"/>"#,
                    12.0 - k as f64 * 1.6
                );
            }
            s.push_str("</clipPath>");
            let _ = write!(
                s,
                r#"<circle cx="{sx:.0}" cy="330" r="150" fill="url(#{p}sun)" clip-path="url(#{p}cut)"/>"#
            );
            let sea = hsl_hex(h1 + 200.0, 0.65, 0.22);
            let _ = write!(
                s,
                r#"<rect x="0" y="410" width="600" height="190" fill="{sea}"/>"#
            );
            for k in 0..9 {
                let y = 425.0 + k as f64 * 19.0;
                let w = rng.range_f64(80.0, 260.0);
                let x = sx - w / 2.0 + rng.range_f64(-60.0, 60.0);
                let _ = write!(
                    s,
                    r#"<rect x="{x:.0}" y="{y:.0}" width="{w:.0}" height="4" rx="2" fill="{}" opacity="{:.2}"/>"#,
                    hsl_hex(h0, 0.95, 0.68),
                    0.9 - k as f64 * 0.08
                );
            }
            if rng.chance(0.6) {
                let px = if rng.chance(0.5) { 70.0 } else { 520.0 };
                let palm = hsl_hex(h1 + 260.0, 0.5, 0.12);
                let _ = write!(
                    s,
                    r#"<path d="M{px:.0} 600 Q{:.0} 420 {:.0} 260" stroke="{palm}" stroke-width="14" fill="none"/>"#,
                    px + 18.0,
                    px - 6.0
                );
                for k in 0..6 {
                    let ang = k as f64 * 60.0 + 10.0;
                    let _ = write!(
                        s,
                        r#"<ellipse cx="{:.0}" cy="260" rx="85" ry="16" fill="{palm}" transform="rotate({ang:.0} {:.0} 260)"/>"#,
                        px + 74.0,
                        px - 6.0
                    );
                }
            }
        }
    }
    s.push_str(&grain(p));
    s
}

fn playlist_inner(genre: usize, seed: u64, p: &str) -> String {
    let mut rng = Rng::new(seed);
    let hues = GENRES[genre].hues;
    let h0 = *rng.pick(hues);
    let h1 = h0 + rng.range_f64(35.0, 120.0);
    let mut s = String::with_capacity(2048);
    s.push_str(&linear(
        &format!("{p}bg"),
        1.0,
        0.8,
        &[
            (0.0, hsl_hex(h0, 0.9, 0.58)),
            (1.0, hsl_hex(h1, 0.85, 0.32)),
        ],
    ));
    let _ = write!(s, r#"<rect width="600" height="600" fill="url(#{p}bg)"/>"#);
    soft_blob(
        &mut s,
        &format!("{p}b0"),
        rng.range_f64(380.0, 520.0),
        rng.range_f64(60.0, 200.0),
        300.0,
        &hsl_hex(h0 + 30.0, 0.95, 0.7),
        0.9,
    );
    soft_blob(
        &mut s,
        &format!("{p}b1"),
        rng.range_f64(60.0, 220.0),
        rng.range_f64(380.0, 540.0),
        260.0,
        &hsl_hex(h1 - 20.0, 0.9, 0.55),
        0.8,
    );
    match rng.index(3) {
        0 => {
            for k in 0..5 {
                let r = 70.0 + k as f64 * 46.0;
                let _ = write!(
                    s,
                    r##"<circle cx="300" cy="300" r="{r:.0}" fill="none" stroke="#ffffff" stroke-opacity="{:.2}" stroke-width="3"/>"##,
                    0.75 - k as f64 * 0.12
                );
            }
        }
        1 => {
            let _ = write!(
                s,
                r##"<path d="M90 470 A210 210 0 0 1 510 470" fill="none" stroke="#ffffff" stroke-opacity="0.85" stroke-width="26" stroke-linecap="round"/><path d="M170 470 A130 130 0 0 1 430 470" fill="none" stroke="#ffffff" stroke-opacity="0.5" stroke-width="18" stroke-linecap="round"/>"##
            );
        }
        _ => {
            for k in 0..7 {
                let h = rng.range_f64(60.0, 300.0);
                let x = 105.0 + k as f64 * 58.0;
                let _ = write!(
                    s,
                    r##"<rect x="{x:.0}" y="{:.0}" width="30" height="{h:.0}" rx="15" fill="#ffffff" fill-opacity="0.8"/>"##,
                    300.0 - h / 2.0
                );
            }
        }
    }
    s.push_str(&grain(p));
    s
}

fn avatar_inner(h1: f64, h2: f64, seed: u64, p: &str) -> String {
    let mut rng = Rng::new(seed);
    let mut s = String::with_capacity(1500);
    // One dominant hue per person keeps tiny avatars distinguishable; the second hue is a glow.
    s.push_str(&linear(
        &format!("{p}bg"),
        0.9,
        1.0,
        &[
            (0.0, hsl_hex(h1, 0.82, 0.6)),
            (1.0, hsl_hex(h1 + 28.0, 0.75, 0.3)),
        ],
    ));
    let _ = write!(s, r#"<rect width="600" height="600" fill="url(#{p}bg)"/>"#);
    soft_blob(
        &mut s,
        &format!("{p}b1"),
        rng.range_f64(380.0, 560.0),
        rng.range_f64(380.0, 560.0),
        rng.range_f64(230.0, 300.0),
        &hsl_hex(h2, 0.9, 0.6),
        0.85,
    );
    soft_blob(
        &mut s,
        &format!("{p}b0"),
        rng.range_f64(160.0, 300.0),
        rng.range_f64(140.0, 260.0),
        rng.range_f64(170.0, 230.0),
        &hsl_hex(h1 - 10.0, 0.95, 0.8),
        0.9,
    );
    s.push_str(&grain(p));
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    #[test]
    fn registry_covers_every_referenced_asset() {
        let cat = Catalog::generate(3, NaiveDate::from_ymd_opt(2026, 3, 14).unwrap());
        let reg = ArtRegistry::build(&cat);
        for album in &cat.albums {
            match reg.get(&album.art_key).expect("album art") {
                ArtItem::Remote { url, fallback } => {
                    assert!(url.starts_with("https://"));
                    assert!(fallback.starts_with("<svg") && fallback.ends_with("</svg>"));
                }
                _ => panic!("album art should be a remote cover"),
            }
        }
        for pl in &cat.playlists {
            assert!(reg.get(&pl.art_key).is_some());
        }
        for person in &cat.people {
            assert!(matches!(
                reg.get(&person.avatar_key),
                Some(ArtItem::Jpeg(_))
            ));
        }
        assert!(reg.remote_urls().len() > cat.albums.len());
    }

    #[test]
    fn avatars_are_jpegs_and_mosaic_tiles_are_resized() {
        for n in 1..=17u8 {
            assert_eq!(&avatar_bytes(n)[..2], &[0xFF, 0xD8]);
        }
        assert_eq!(
            resized("https://x/images/cover/abc/640x640-000000-80-0-0.jpg", 320),
            "https://x/images/cover/abc/320x320-000000-80-0-0.jpg"
        );
        assert_eq!(base64(b"bside"), "YnNpZGU=");
    }

    #[tokio::test]
    async fn offline_images_fall_back() {
        let images = RemoteImages::offline();
        assert!(images.get("https://example.invalid/a.jpg").await.is_none());
    }
}
