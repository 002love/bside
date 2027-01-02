use std::borrow::Cow;

use axum::body::Bytes;
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rust_embed::{Embed, EmbeddedFile};

#[derive(Embed)]
#[folder = "web/dist"]
struct WebAssets;

const DASHBOARD: &str = "index.html";

pub(super) async fn serve_static(uri: Uri, headers: HeaderMap) -> Response {
    for file in files_for(uri.path()).into_iter().flatten() {
        if let Some(asset) = WebAssets::get(file) {
            return embedded_asset_response(file, asset, &headers);
        }
    }

    (
        StatusCode::NOT_FOUND,
        "Web UI assets not built. Run `npm install && npm run build` inside `web/`.",
    )
        .into_response()
}

/// The files that can answer `path`, the best one first.
fn files_for(path: &str) -> [Option<&str>; 2] {
    let path = path.trim_start_matches('/');
    let file = match path {
        "" => DASHBOARD,
        // The window of the mini player. The address has no dot, so a bside from before this page
        // answers with the dashboard, which shows the mini player there as well.
        "mini" => "mini.html",
        _ => path,
    };
    [
        (file != ".gitkeep").then_some(file),
        // The dashboard has pages of its own. What looks like a file and is none stays missing.
        (!path.contains('.')).then_some(DASHBOARD),
    ]
}

/// Files in `assets/` carry a hash of their content in the name, so a copy never goes out of date.
/// Everything else, above all the page that names them, is checked again on every visit.
fn is_immutable_asset(path: &str) -> bool {
    path.starts_with("assets/")
}

fn cache_control(path: &str) -> HeaderValue {
    HeaderValue::from_static(if is_immutable_asset(path) {
        "max-age=31536000, immutable"
    } else {
        "no-cache"
    })
}

fn format_etag(sha256: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(34);
    out.push('"');
    for &byte in &sha256[..16] {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out.push('"');
    out
}

fn if_none_match_matches(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .any(|candidate| {
            candidate == "*" || candidate == etag || candidate.strip_prefix("W/") == Some(etag)
        })
}

fn cow_to_bytes(data: Cow<'static, [u8]>) -> Bytes {
    match data {
        Cow::Borrowed(bytes) => Bytes::from_static(bytes),
        Cow::Owned(bytes) => Bytes::from(bytes),
    }
}

/// The logo as SVG, for pages that have to do without any other request.
pub(super) fn logo() -> String {
    WebAssets::get("favicon.svg")
        .map(|file| String::from_utf8_lossy(&file.data).into_owned())
        .unwrap_or_default()
}

/// The page a relay shows to party guests. It is built apart from the dashboard, for its own path.
pub(super) struct GuestPage;

impl GuestPage {
    const FOLDER: &str = "p";

    pub fn html() -> Option<Bytes> {
        Some(Self::file("guest.html")?.1)
    }

    /// Something the page loads, with its content type.
    pub fn asset(name: &str) -> Option<(String, Bytes)> {
        // Debug builds read from the disk, where `..` would lead to the dashboard.
        let is_name = name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
        Self::file(&format!("assets/{name}")).filter(|_| is_name)
    }

    fn file(path: &str) -> Option<(String, Bytes)> {
        let file = WebAssets::get(&format!("{}/{path}", Self::FOLDER))?;
        let content_type = mime_guess::from_path(path).first_or_octet_stream();
        Some((content_type.to_string(), cow_to_bytes(file.data)))
    }
}

fn embedded_asset_response(path: &str, asset: EmbeddedFile, headers: &HeaderMap) -> Response {
    let etag = (!is_immutable_asset(path)).then(|| format_etag(&asset.metadata.sha256_hash()));
    asset_response(path, cow_to_bytes(asset.data), etag.as_deref(), headers)
}

fn asset_response(
    path: &str,
    bytes: Bytes,
    etag: Option<&str>,
    request_headers: &HeaderMap,
) -> Response {
    if let Some(etag) = etag
        && if_none_match_matches(request_headers, etag)
    {
        let mut response = StatusCode::NOT_MODIFIED.into_response();
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, cache_control(path));
        if let Ok(value) = HeaderValue::from_str(etag) {
            response.headers_mut().insert(header::ETAG, value);
        }
        return response;
    }

    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let mut response = (StatusCode::OK, bytes).into_response();
    if let Ok(value) = HeaderValue::from_str(mime.as_ref()) {
        response.headers_mut().insert(header::CONTENT_TYPE, value);
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, cache_control(path));
    if let Some(etag) = etag
        && let Ok(value) = HeaderValue::from_str(etag)
    {
        response.headers_mut().insert(header::ETAG, value);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mini_player_has_a_page_of_its_own_and_everything_else_is_the_dashboard() {
        let page = |path| files_for(path).into_iter().flatten().collect::<Vec<_>>();
        assert_eq!(page("/mini"), ["mini.html", DASHBOARD]);
        assert_eq!(page("/")[0], DASHBOARD);
        for path in ["/jam", "/mini/", "/miniature", "/party/ABCDEFGH"] {
            assert_eq!(page(path)[1], DASHBOARD, "{path}");
            assert_ne!(page(path)[0], "mini.html", "{path}");
        }
        assert_eq!(page("/assets/gone-1234.js"), ["assets/gone-1234.js"]);
        assert!(page("/.gitkeep").is_empty());
    }

    #[tokio::test]
    async fn the_mini_page_is_checked_again_on_every_visit() {
        // Without a build of the web UI from now on there is only the dashboard.
        let file = WebAssets::get("mini.html").or_else(|| WebAssets::get(DASHBOARD));
        let Some(file) = file else {
            return;
        };
        let get = |headers| serve_static(Uri::from_static("/mini"), headers);
        let page = get(HeaderMap::new()).await;
        assert_eq!(page.status(), StatusCode::OK);
        assert_eq!(page.headers()[header::CONTENT_TYPE], "text/html");
        assert_eq!(page.headers()[header::CACHE_CONTROL], "no-cache");
        let etag = page.headers()[header::ETAG].clone();
        assert_eq!(etag, format_etag(&file.metadata.sha256_hash()).as_str());
        let body = axum::body::to_bytes(page.into_body(), usize::MAX).await;
        assert_eq!(body.unwrap(), file.data.as_ref());

        let known = get(HeaderMap::from_iter([(header::IF_NONE_MATCH, etag)])).await;
        assert_eq!(known.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(known.headers()[header::CACHE_CONTROL], "no-cache");
    }

    #[test]
    fn only_files_with_a_hash_in_their_name_are_kept_for_good() {
        let empty = HeaderMap::new();
        let kept = asset_response("assets/index-BaNSE4I_.js", Bytes::new(), None, &empty);
        assert_eq!(
            kept.headers()[header::CACHE_CONTROL],
            "max-age=31536000, immutable"
        );
        assert!(!kept.headers().contains_key(header::ETAG));
        let page = asset_response("index.html", Bytes::new(), Some("\"abc123\""), &empty);
        assert_eq!(page.headers()[header::CACHE_CONTROL], "no-cache");
        assert_eq!(page.headers()[header::ETAG], "\"abc123\"");
    }

    #[test]
    fn etag_returns_304_not_modified_for_matching_if_none_match() {
        let hash = [0xab; 32];
        let etag = format_etag(&hash);
        assert_eq!(etag, "\"abababababababababababababababab\"");

        // Exact match -> 304
        let mut req = HeaderMap::new();
        req.insert(header::IF_NONE_MATCH, etag.parse().unwrap());
        let resp = asset_response(
            "index.html",
            Bytes::from_static(b"<html></html>"),
            Some(&etag),
            &req,
        );
        assert_eq!(resp.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(resp.headers()[header::ETAG], etag.as_str());
        assert_eq!(resp.headers()[header::CACHE_CONTROL], "no-cache");

        // Weak ETag and multi-ETag header -> 304
        let mut weak_req = HeaderMap::new();
        weak_req.insert(
            header::IF_NONE_MATCH,
            format!("\"other\", W/{etag}").parse().unwrap(),
        );
        let weak_resp = asset_response(
            "favicon.svg",
            Bytes::from_static(b"<svg/>"),
            Some(&etag),
            &weak_req,
        );
        assert_eq!(weak_resp.status(), StatusCode::NOT_MODIFIED);

        // Non-matching ETag -> 200 with ETag
        let mut miss_req = HeaderMap::new();
        miss_req.insert(header::IF_NONE_MATCH, "\"different\"".parse().unwrap());
        let miss_resp = asset_response(
            "manifest.webmanifest",
            Bytes::from_static(b"{}"),
            Some(&etag),
            &miss_req,
        );
        assert_eq!(miss_resp.status(), StatusCode::OK);
        assert_eq!(miss_resp.headers()[header::ETAG], etag.as_str());
    }

    #[test]
    fn cow_borrowed_stays_zero_copy_static_bytes() {
        static DATA: &[u8] = b"hello world";
        let bytes = cow_to_bytes(Cow::Borrowed(DATA));
        assert_eq!(bytes.as_ptr(), DATA.as_ptr());
        assert_eq!(&bytes[..], DATA);
    }
}
