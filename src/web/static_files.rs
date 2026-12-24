use std::borrow::Cow;

use axum::body::Bytes;
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use rust_embed::Embed;

#[derive(Embed)]
#[folder = "web/dist"]
struct WebAssets;

pub(super) async fn serve_static(uri: Uri) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };

    if path != ".gitkeep"
        && let Some(asset) = WebAssets::get(path)
    {
        return asset_response(path, asset.data.into_owned());
    }

    // SPA fallback for client-side routes (only when not requesting a missing file with an extension)
    if !path.contains('.')
        && let Some(index) = WebAssets::get("index.html")
    {
        return asset_response("index.html", index.data.into_owned());
    }

    (
        StatusCode::NOT_FOUND,
        "Web UI assets not built. Run `npm install && npm run build` inside `web/`.",
    )
        .into_response()
}

/// Files in `assets/` carry a hash of their content in the name, so a copy never goes out of date.
/// Everything else, above all the page that names them, is checked again on every visit.
fn cache_control(path: &str) -> HeaderValue {
    HeaderValue::from_static(if path.starts_with("assets/") {
        "max-age=31536000, immutable"
    } else {
        "no-cache"
    })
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
        let bytes = match file.data {
            Cow::Borrowed(bytes) => Bytes::from_static(bytes),
            Cow::Owned(bytes) => Bytes::from(bytes),
        };
        Some((content_type.to_string(), bytes))
    }
}

fn asset_response(path: &str, bytes: Vec<u8>) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let mut response = (StatusCode::OK, bytes).into_response();
    if let Ok(value) = HeaderValue::from_str(mime.as_ref()) {
        response.headers_mut().insert(header::CONTENT_TYPE, value);
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, cache_control(path));
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_files_with_a_hash_in_their_name_are_kept_for_good() {
        let kept = asset_response("assets/index-BaNSE4I_.js", Vec::new());
        assert_eq!(
            kept.headers()[header::CACHE_CONTROL],
            "max-age=31536000, immutable"
        );
        let page = asset_response("index.html", Vec::new());
        assert_eq!(page.headers()[header::CACHE_CONTROL], "no-cache");
    }
}
