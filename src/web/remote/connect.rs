//! Finds the bside behind an address as people type it.

use std::error::Error as _;
use std::time::Duration;

use axum::http::{StatusCode, header};
use reqwest::redirect::Policy;
use serde::Deserialize;
use url::{Host, Url};

use crate::web::guard::normalize_allowed_host;
use crate::web::relay::read_capped;

const PROBE_PATH: &str = "/api/password";
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_ANSWER_BYTES: usize = 16 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConnectError {
    NotAnAddress,
    ThisApp,
    NoAnswer { address: String },
    Certificate { address: String },
    /// bside is there but does not want to be called by this name.
    Refused { reason: String },
    NotBside { address: String },
    TooOld,
}

impl ConnectError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotAnAddress => "not_an_address",
            Self::ThisApp => "this_app",
            Self::NoAnswer { .. } => "no_answer",
            Self::Certificate { .. } => "bad_certificate",
            Self::Refused { .. } => "refused",
            Self::NotBside { .. } => "not_bside",
            Self::TooOld => "server_too_old",
        }
    }

    /// What the person gets to read.
    pub fn message(&self) -> String {
        match self {
            Self::NotAnAddress => "That is not an address. It looks like 192.168.1.10:8787 or \
                                   https://bside.example.com."
                .to_string(),
            Self::ThisApp => {
                "That is this app itself. Enter the address of your server.".to_string()
            }
            Self::NoAnswer { address } => format!(
                "Nothing answers at {address}. Check that bside runs there and that this computer \
                 can reach it."
            ),
            Self::Certificate { address } => {
                format!("This computer does not trust the certificate of {address}.")
            }
            Self::Refused { reason } => format!("Your bside refused: {reason}."),
            Self::NotBside { address } => format!(
                "Something answers at {address}, but not bside. If there is a sign-in page in \
                 front of it, the app cannot get past that."
            ),
            Self::TooOld => {
                "The bside on your server is too old for this. Update it, then try again."
                    .to_string()
            }
        }
    }
}

/// The part of `GET /api/password` that tells whether the app can use this bside.
#[derive(Deserialize)]
struct Probe {
    #[serde(rename = "unlocked")]
    _unlocked: bool,
    #[serde(default)]
    serves_app: bool,
}

#[derive(Default, Deserialize)]
struct Refusal {
    #[serde(default)]
    error: String,
    code: Option<String>,
}

/// Returns the address of the bside at `raw` the way the app uses it: scheme, host and port.
/// Without a scheme both are tried, and `https` is taken if it works.
pub async fn find_server(raw: &str, own_port: u16) -> Result<String, ConnectError> {
    let candidates = candidates(raw)?;
    if candidates.iter().any(|url| is_this_app(url, own_port)) {
        return Err(ConnectError::ThisApp);
    }
    match candidates.as_slice() {
        [https, http] => match tokio::join!(probe(https), probe(http)) {
            (Ok(address), _) | (_, Ok(address)) => Ok(address),
            // Whichever got further has more to say.
            (Err(ConnectError::NoAnswer { .. }), Err(err)) | (Err(err), _) => Err(err),
        },
        [only, ..] => probe(only).await,
        [] => Err(ConnectError::NotAnAddress),
    }
}

/// People also paste what the browser shows, so a path is cut off.
fn candidates(raw: &str) -> Result<Vec<Url>, ConnectError> {
    let raw = raw.trim();
    let with_schemes = match raw.contains("://") {
        true => vec![raw.to_string()],
        false => vec![format!("https://{raw}"), format!("http://{raw}")],
    };
    with_schemes
        .iter()
        .map(|address| parse(address).ok_or(ConnectError::NotAnAddress))
        .collect()
}

/// Only scheme, host and port are left of the address.
pub(super) fn parse(address: &str) -> Option<Url> {
    let mut url = Url::parse(address).ok()?;
    let is_name = match url.host()? {
        Host::Domain(name) => normalize_allowed_host(name).is_ok_and(|name| !name.is_empty()),
        Host::Ipv4(_) | Host::Ipv6(_) => true,
    };
    let accepted = matches!(url.scheme(), "http" | "https")
        && is_name
        && url.username().is_empty()
        && url.password().is_none();
    url.set_path("");
    url.set_query(None);
    url.set_fragment(None);
    accepted.then_some(url)
}

fn is_this_app(url: &Url, own_port: u16) -> bool {
    let is_here = match url.host() {
        Some(Host::Domain(name)) => name.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Some(Host::Ipv6(ip)) => ip.is_loopback() || ip.is_unspecified(),
        None => false,
    };
    is_here && url.port_or_known_default() == Some(own_port)
}

fn origin(url: &Url) -> String {
    url.origin().ascii_serialization()
}

async fn probe(url: &Url) -> Result<String, ConnectError> {
    let no_answer = || ConnectError::NoAnswer {
        address: origin(url),
    };
    let http = reqwest::Client::builder()
        .timeout(PROBE_TIMEOUT)
        // A proxy may send http on to https.
        .redirect(Policy::limited(3))
        .build()
        .map_err(|_| no_answer())?;
    let mut probe_url = url.clone();
    probe_url.set_path(PROBE_PATH);
    let answer = http
        .get(probe_url)
        .header(header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|err| match is_about_certificate(&err) {
            true => ConnectError::Certificate {
                address: origin(url),
            },
            false => no_answer(),
        })?;

    let status = answer.status();
    let address = origin(answer.url());
    // A proxy is up, but what is behind it is not.
    if matches!(status.as_u16(), 502..=504) {
        return Err(no_answer());
    }
    let body = read_capped(answer, MAX_ANSWER_BYTES).await.unwrap_or_default();
    if status.is_success() {
        return match serde_json::from_slice::<Probe>(&body) {
            Ok(Probe { serves_app, .. }) if serves_app => Ok(address),
            Ok(_) => Err(ConnectError::TooOld),
            Err(_) => Err(ConnectError::NotBside { address }),
        };
    }
    let refusal: Refusal = serde_json::from_slice(&body).unwrap_or_default();
    Err(match (status, refusal.code.as_deref()) {
        (StatusCode::FORBIDDEN, Some("forbidden_host")) => ConnectError::Refused {
            reason: format!(
                "it does not know the name {}. Use its IP address, or add the name to \
                 BSIDE_ALLOWED_HOSTS on the server",
                url.host_str().unwrap_or_default()
            ),
        },
        (StatusCode::FORBIDDEN, Some("forbidden_funnel")) => ConnectError::Refused {
            reason: refusal.error,
        },
        // From before there was a password.
        (StatusCode::NOT_FOUND, _) if refusal.error == "API endpoint not found" => {
            ConnectError::TooOld
        }
        _ => ConnectError::NotBside { address },
    })
}

/// Every TLS library says it in its own words, and all of them name the certificate.
fn is_about_certificate(err: &reqwest::Error) -> bool {
    let mut source = err.source();
    while let Some(err) = source {
        if err.to_string().to_lowercase().contains("certificate") {
            return true;
        }
        source = err.source();
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addresses(raw: &str) -> Option<Vec<String>> {
        Some(candidates(raw).ok()?.iter().map(origin).collect())
    }

    #[test]
    fn addresses_are_taken_as_people_write_them() {
        let both = |host: &str| Some(vec![format!("https://{host}"), format!("http://{host}")]);
        for (raw, expected) in [
            (" 192.168.1.10:8787 ", both("192.168.1.10:8787")),
            ("homeserver.local:8787/", both("homeserver.local:8787")),
            ("[fd00::1]:8787", both("[fd00::1]:8787")),
            (
                "http://192.168.1.10:8787/friends?friend=a#b",
                Some(vec!["http://192.168.1.10:8787".to_string()]),
            ),
            (
                "https://pc.tail1234.ts.net",
                Some(vec!["https://pc.tail1234.ts.net".to_string()]),
            ),
        ] {
            assert_eq!(addresses(raw), expected, "{raw}");
        }
    }

    #[test]
    fn other_text_is_not_an_address() {
        for raw in [
            "",
            "   ",
            "my server",
            "ftp://192.168.1.10",
            "file:///etc/passwd",
            "http://user:secret@192.168.1.10",
            "http://a\"b",
        ] {
            assert_eq!(addresses(raw), None, "{raw}");
        }
    }

    #[tokio::test]
    async fn the_app_does_not_connect_to_itself() {
        for raw in ["127.0.0.1:4321", "http://localhost:4321/", "[::1]:4321"] {
            assert_eq!(find_server(raw, 4321).await, Err(ConnectError::ThisApp), "{raw}");
        }
    }
}
