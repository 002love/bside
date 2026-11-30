use std::net::{Ipv4Addr, Ipv6Addr};

use axum::Json;
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};

use super::error::ApiError;

// --- Request guard: CSRF and DNS rebinding protection ----------------------------------------

/// Middleware applied to every route (API, SSE and static assets) that rejects requests a foreign
/// website could make the user's browser send. See [`check_local_request`] for the rules.
pub(super) async fn local_request_guard(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    match check_local_request(request.method(), request.headers()) {
        Ok(()) => next.run(request).await,
        Err(rejection) => rejection.into_response(),
    }
}

/// Decides whether a request may reach the app.
///
/// 1. Host (every method and path): the `Host` header must name `localhost` or an IP literal.
///    DNS rebinding needs an attacker-controlled domain name, and an IP literal can't be rebound,
///    so LAN access via `--host 0.0.0.0` keeps working. Browsers always send `Host`, so a missing
///    one is rejected too.
/// 2. Origin (every method except GET/HEAD/OPTIONS): a present `Origin` must equal the request's
///    own origin, `http://{Host}`, compared by host and port (`null` never matches). Without
///    `Origin`, a `Sec-Fetch-Site` of `cross-site`/`same-site` is rejected; requests with neither
///    header come from non-browser clients (curl, scripts), which aren't a CSRF vector.
fn check_local_request(
    method: &Method,
    headers: &HeaderMap,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    // The server only speaks plain HTTP, so a Host without a port means port 80.
    let Some(own_origin) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|host| parse_local_authority(host, 80))
    else {
        return Err(request_forbidden(
            "forbidden_host",
            "Host header must be localhost or an IP address",
        ));
    };

    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Ok(());
    }

    let allowed = match headers.get(header::ORIGIN) {
        Some(origin) => origin
            .to_str()
            .ok()
            .and_then(parse_local_origin)
            .is_some_and(|origin| origin == own_origin),
        None => !headers
            .get("sec-fetch-site")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|site| {
                site.eq_ignore_ascii_case("cross-site") || site.eq_ignore_ascii_case("same-site")
            }),
    };
    if allowed {
        Ok(())
    } else {
        Err(request_forbidden(
            "forbidden_origin",
            "Cross-origin request rejected",
        ))
    }
}

fn request_forbidden(code: &str, message: &str) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::FORBIDDEN,
        Json(ApiError {
            error: message.to_string(),
            code: Some(code.to_string()),
        }),
    )
}

/// Parses an `Origin` header (`scheme://host[:port]`) into a normalized host and port, using the
/// scheme's default port when none is given. Returns `None` for `null`, schemes other than
/// http/https, and hosts that aren't `localhost` or an IP literal.
fn parse_local_origin(origin: &str) -> Option<(String, u16)> {
    let (scheme, authority) = origin.split_once("://")?;
    let default_port = if scheme.eq_ignore_ascii_case("http") {
        80
    } else if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        return None;
    };
    parse_local_authority(authority, default_port)
}

/// Parses `host[:port]` into a normalized host and port. Returns `None` unless the host is
/// `localhost` (any case) or an IP literal (IPv6 in brackets); anything else, including paths,
/// userinfo or a malformed port, is rejected.
fn parse_local_authority(authority: &str, default_port: u16) -> Option<(String, u16)> {
    let (host, port) = match authority.rfind(':') {
        // A colon after any closing bracket starts the port; one inside brackets is IPv6.
        Some(idx) if !authority[idx..].contains(']') => {
            let port = &authority[idx + 1..];
            if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (&authority[..idx], port.parse::<u16>().ok()?)
        }
        _ => (authority, default_port),
    };

    let host = if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        format!("[{}]", inner.parse::<Ipv6Addr>().ok()?)
    } else if host.eq_ignore_ascii_case("localhost") {
        "localhost".to_string()
    } else {
        host.parse::<Ipv4Addr>().ok()?.to_string()
    };
    Some((host, port))
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::Arc;

    use axum::Router;
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::get;
    use serde_json::Value;
    use tower::ServiceExt;

    use crate::db::Database;
    use crate::web::tests::{TEST_HOST, make_temp_db_path};
    use crate::web::{LiveHub, build_router};

    // --- Request guard (CSRF / DNS rebinding) ---

    /// Minimal router with the same guard wiring as `build_router_with_hubs`.
    fn guarded_test_router() -> Router {
        async fn ok() -> &'static str {
            "ok"
        }
        Router::new()
            .route("/api/action", get(ok).post(ok).patch(ok))
            .fallback(ok)
            .layer(axum::middleware::from_fn(local_request_guard))
    }

    /// Sends a request with exactly the given headers. For a 403 (except to HEAD, whose body is
    /// stripped), also checks the JSON error shape and returns its `code`.
    async fn guarded_send(
        app: &Router,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, Option<String>) {
        let is_head = method == Method::HEAD;
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let resp = app
            .clone()
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .expect("router response");
        let status = resp.status();
        if status != StatusCode::FORBIDDEN || is_head {
            return (status, None);
        }
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .expect("read body");
        let json: Value = serde_json::from_slice(&bytes).expect("403 body is json");
        assert!(json["error"].as_str().is_some_and(|e| !e.is_empty()));
        (status, json["code"].as_str().map(str::to_string))
    }

    #[tokio::test]
    async fn test_guard_allows_same_origin_post() {
        let app = guarded_test_router();
        for (host, origin) in [
            ("127.0.0.1:8787", "http://127.0.0.1:8787"),
            ("localhost:8787", "http://localhost:8787"),
            ("[::1]:8787", "http://[::1]:8787"),
            ("192.168.1.20:8787", "http://192.168.1.20:8787"),
            // Case-insensitive host, scheme-default ports, equivalent IPv6 spellings.
            ("localhost:8787", "HTTP://LocalHost:8787"),
            ("127.0.0.1", "http://127.0.0.1"),
            ("127.0.0.1", "http://127.0.0.1:80"),
            ("127.0.0.1:80", "http://127.0.0.1"),
            ("[::1]:8787", "http://[0:0:0:0:0:0:0:1]:8787"),
        ] {
            for method in [Method::POST, Method::PATCH] {
                let (status, _) = guarded_send(
                    &app,
                    method.clone(),
                    "/api/action",
                    &[
                        ("host", host),
                        ("origin", origin),
                        ("sec-fetch-site", "same-origin"),
                    ],
                )
                .await;
                assert_eq!(
                    status,
                    StatusCode::OK,
                    "{method} host={host} origin={origin}"
                );
            }
        }
    }

    #[tokio::test]
    async fn test_guard_rejects_cross_origin_post() {
        let app = guarded_test_router();
        for origin in [
            "https://evil.example",
            "http://evil.example:8787",
            "http://localhost:8787", // localhost and 127.0.0.1 are different origins
            "http://127.0.0.1:9999",
            "http://127.0.0.1",
            "https://127.0.0.1", // default port 443, not 8787
            "http://127.0.0.2:8787",
            "http://127.0.0.1:8787/",
            "http://user@127.0.0.1:8787",
            "file://127.0.0.1:8787",
            "chrome-extension://abcdef",
            "127.0.0.1:8787",
            "",
        ] {
            for method in [Method::POST, Method::PATCH, Method::DELETE] {
                let (status, code) = guarded_send(
                    &app,
                    method.clone(),
                    "/api/action",
                    &[("host", "127.0.0.1:8787"), ("origin", origin)],
                )
                .await;
                assert_eq!(status, StatusCode::FORBIDDEN, "{method} origin={origin:?}");
                assert_eq!(code.as_deref(), Some("forbidden_origin"));
            }
        }

        // https origin vs a Host without a port: 443 vs this plain-HTTP server's 80.
        let (status, _) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[("host", "127.0.0.1"), ("origin", "https://127.0.0.1")],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn test_guard_rejects_null_origin() {
        let app = guarded_test_router();
        let (status, code) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[("host", "127.0.0.1:8787"), ("origin", "null")],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_origin"));
    }

    #[tokio::test]
    async fn test_guard_allows_post_without_origin() {
        let app = guarded_test_router();
        // curl / scripts send neither Origin nor Sec-Fetch-Site.
        let (status, _) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[("host", "127.0.0.1:8787")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        for site in ["same-origin", "none"] {
            let (status, _) = guarded_send(
                &app,
                Method::POST,
                "/api/action",
                &[("host", "127.0.0.1:8787"), ("sec-fetch-site", site)],
            )
            .await;
            assert_eq!(status, StatusCode::OK, "sec-fetch-site={site}");
        }
    }

    #[tokio::test]
    async fn test_guard_rejects_post_without_origin_from_other_site() {
        let app = guarded_test_router();
        for site in ["cross-site", "same-site", "Cross-Site"] {
            let (status, code) = guarded_send(
                &app,
                Method::POST,
                "/api/action",
                &[("host", "127.0.0.1:8787"), ("sec-fetch-site", site)],
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "sec-fetch-site={site}");
            assert_eq!(code.as_deref(), Some("forbidden_origin"));
        }
    }

    #[tokio::test]
    async fn test_guard_rejects_foreign_or_missing_host() {
        let app = guarded_test_router();
        for host in [
            "evil.example",
            "evil.example:8787",
            "localhost.evil.example:8787",
            "127.0.0.1.evil.example:8787",
            "sub.localhost:8787",
            "::1:8787",
            "[::1",
            "[evil.example]:8787",
            "127.1:8787",
            "127.0.0.1:",
            "127.0.0.1:+80",
            "127.0.0.1:99999",
            "",
        ] {
            for (method, uri) in [
                (Method::GET, "/api/action"),
                (Method::GET, "/"), // static assets / SPA fallback
                (Method::HEAD, "/index.html"),
                (Method::POST, "/api/action"),
            ] {
                let (status, code) =
                    guarded_send(&app, method.clone(), uri, &[("host", host)]).await;
                assert_eq!(
                    status,
                    StatusCode::FORBIDDEN,
                    "{method} {uri} host={host:?}"
                );
                let expected_code = (method != Method::HEAD).then_some("forbidden_host");
                assert_eq!(code.as_deref(), expected_code);
            }
        }

        // A matching Origin doesn't rescue a rebound host name.
        let (status, code) = guarded_send(
            &app,
            Method::POST,
            "/api/action",
            &[
                ("host", "evil.example:8787"),
                ("origin", "http://evil.example:8787"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));

        // No Host header at all.
        let (status, code) = guarded_send(&app, Method::GET, "/api/action", &[]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(code.as_deref(), Some("forbidden_host"));
    }

    #[tokio::test]
    async fn test_guard_allows_local_hosts() {
        let app = guarded_test_router();
        for host in [
            "127.0.0.1:8787",
            "localhost:8787",
            "LOCALHOST:8787",
            "[::1]:8787",
            "[::1]",
            "192.168.1.20:8787",
            "127.0.0.1",
        ] {
            for uri in ["/api/action", "/"] {
                let (status, _) = guarded_send(&app, Method::GET, uri, &[("host", host)]).await;
                assert_eq!(status, StatusCode::OK, "GET {uri} host={host}");
            }
        }
    }

    #[tokio::test]
    async fn test_guard_allows_reads_with_foreign_origin() {
        // Reads are covered by CORS (no Access-Control-Allow-Origin) plus the Host check.
        let app = guarded_test_router();
        for method in [Method::GET, Method::HEAD, Method::OPTIONS] {
            let (status, _) = guarded_send(
                &app,
                method.clone(),
                "/api/action",
                &[
                    ("host", "127.0.0.1:8787"),
                    ("origin", "https://evil.example"),
                    ("sec-fetch-site", "cross-site"),
                ],
            )
            .await;
            assert_ne!(status, StatusCode::FORBIDDEN, "{method}");
        }
    }

    #[tokio::test]
    async fn test_router_applies_request_guard() {
        let db_path = make_temp_db_path("request-guard");
        let _ = Database::open(&db_path).expect("open db");
        let app = build_router(db_path.clone(), Arc::new(LiveHub::new(15, true)));

        // Foreign Host is rejected on API, SSE and static routes.
        for uri in ["/api/overview", "/api/live/stream", "/", "/index.html"] {
            let (status, code) =
                guarded_send(&app, Method::GET, uri, &[("host", "evil.example:8787")]).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "GET {uri}");
            assert_eq!(code.as_deref(), Some("forbidden_host"));
        }

        // Cross-origin control requests are rejected before reaching the handler.
        for uri in [
            "/api/player/pause",
            "/api/auth/logout",
            "/api/listen-along/settings",
        ] {
            let (status, code) = guarded_send(
                &app,
                Method::POST,
                uri,
                &[("host", TEST_HOST), ("origin", "https://evil.example")],
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "POST {uri}");
            assert_eq!(code.as_deref(), Some("forbidden_origin"));
        }

        // Same-origin requests pass the guard (offline player answers 503 itself).
        let (status, _) = guarded_send(
            &app,
            Method::POST,
            "/api/player/pause",
            &[("host", TEST_HOST), ("origin", "http://127.0.0.1:8787")],
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);

        let _ = std::fs::remove_file(&db_path);
    }
}
