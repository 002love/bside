use std::path::Path;

use anyhow::{Result, anyhow};
use librespot_core::{
    authentication::Credentials, cache::Cache, config::SessionConfig, session::Session,
};
use librespot_oauth::OAuthClientBuilder;
use oauth2::{
    AuthUrl, AuthorizationCode, ClientId, CsrfToken, PkceCodeChallenge, PkceCodeVerifier,
    RedirectUrl, Scope, TokenResponse, TokenUrl, basic::BasicClient,
};
use url::Url;

use super::DEFAULT_REDIRECT_URI;

const SPOTIFY_AUTH_URL: &str = "https://accounts.spotify.com/authorize";
const SPOTIFY_TOKEN_URL: &str = "https://accounts.spotify.com/api/token";
const OAUTH_SCOPES: &[&str] = &[
    "streaming",
    "user-read-currently-playing",
    "user-read-playback-state",
    "user-read-recently-played",
    "user-modify-playback-state",
];

#[derive(Debug, Clone)]
pub struct PendingOAuthSession {
    pub auth_url: String,
    pub redirect_uri: String,
    pub state: String,
    pkce_verifier: String,
    client_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthCompletionInput {
    AuthorizationCode {
        code: String,
        state: Option<String>,
    },
    AccessToken(String),
}

pub fn open_cache(cache_dir: &Path) -> Result<Cache> {
    Cache::new(Some(cache_dir), None, None, None)
        .map_err(|e| anyhow!("Failed to open credentials cache at {}: {e}", cache_dir.display()))
}

/// The signed-in account's username, read from the credentials cache without connecting.
pub fn cached_username(cache_dir: &Path) -> Option<String> {
    open_cache(cache_dir)
        .ok()?
        .credentials()?
        .username
        .filter(|name| !name.is_empty())
}

pub fn begin_oauth_session(redirect_uri: Option<&str>) -> Result<PendingOAuthSession> {
    let config = SessionConfig::default();
    let redirect = redirect_uri.unwrap_or(DEFAULT_REDIRECT_URI).to_string();

    let auth_url =
        AuthUrl::new(SPOTIFY_AUTH_URL.to_string()).map_err(|e| anyhow!("Invalid auth URL: {e}"))?;
    let token_url = TokenUrl::new(SPOTIFY_TOKEN_URL.to_string())
        .map_err(|e| anyhow!("Invalid token URL: {e}"))?;
    let redirect_url =
        RedirectUrl::new(redirect.clone()).map_err(|e| anyhow!("Invalid redirect URI: {e}"))?;

    let client = BasicClient::new(ClientId::new(config.client_id.clone()))
        .set_auth_uri(auth_url)
        .set_token_uri(token_url)
        .set_redirect_uri(redirect_url);

    let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();
    let scopes: Vec<Scope> = OAUTH_SCOPES
        .iter()
        .map(|s| Scope::new((*s).to_string()))
        .collect();

    let (url, csrf_state) = client
        .authorize_url(CsrfToken::new_random)
        .add_scopes(scopes)
        .set_pkce_challenge(pkce_challenge)
        .url();

    Ok(PendingOAuthSession {
        auth_url: url.to_string(),
        redirect_uri: redirect,
        state: csrf_state.secret().to_string(),
        pkce_verifier: pkce_verifier.secret().to_string(),
        client_id: config.client_id,
    })
}

/// Parses user-pasted Spotify login input:
/// - Full redirect URL (`http://127.0.0.1:8898/login?code=...&state=...`)
/// - Query fragment (`?code=...` or `code=...`)
/// - Direct Spotify access token (`BQ...` or `Bearer ...`)
/// - Raw OAuth authorization code (`AQ...`)
pub fn parse_auth_completion_input(raw: &str) -> Result<AuthCompletionInput> {
    let trimmed = raw
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();

    if trimmed.is_empty() {
        return Err(anyhow!(
            "Paste the Spotify redirect URL (http://127.0.0.1:8898/login?code=...) or an access token."
        ));
    }

    // Explicit "Bearer <token>" prefix -> always treat as access token
    if let Some(rest) = trimmed
        .strip_prefix("Bearer ")
        .or_else(|| trimmed.strip_prefix("bearer "))
    {
        let token = rest.trim();
        if token.is_empty() {
            return Err(anyhow!("Access token after 'Bearer' is empty."));
        }
        return Ok(AuthCompletionInput::AccessToken(token.to_string()));
    }

    // Try parsing as full URL or query-string containing `code=` or `error=`
    let candidate_url = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Url::parse(trimmed).ok()
    } else if trimmed.starts_with('?') {
        Url::parse(&format!("http://localhost/login{trimmed}")).ok()
    } else if trimmed.contains("code=") || trimmed.contains("error=") || trimmed.contains("access_token=") {
        let query = trimmed.trim_start_matches('/');
        if let Some((_, qs)) = query.split_once('?') {
            Url::parse(&format!("http://localhost/login?{qs}")).ok()
        } else {
            Url::parse(&format!("http://localhost/login?{query}")).ok()
        }
    } else {
        None
    };

    if let Some(url) = candidate_url {
        let mut code: Option<String> = None;
        let mut state: Option<String> = None;
        let mut error: Option<String> = None;
        let mut error_description: Option<String> = None;
        let mut access_token: Option<String> = None;

        for (k, v) in url.query_pairs() {
            match k.as_ref() {
                "code" if !v.is_empty() => code = Some(v.into_owned()),
                "state" if !v.is_empty() => state = Some(v.into_owned()),
                "error" if !v.is_empty() => error = Some(v.into_owned()),
                "error_description" if !v.is_empty() => error_description = Some(v.into_owned()),
                "access_token" if !v.is_empty() => access_token = Some(v.into_owned()),
                _ => {}
            }
        }

        if let Some(err) = error {
            return match error_description {
                Some(desc) => Err(anyhow!("Spotify authorization declined: {err} ({desc})")),
                None => Err(anyhow!("Spotify authorization declined: {err}")),
            };
        }

        if let Some(code) = code {
            return Ok(AuthCompletionInput::AuthorizationCode { code, state });
        }

        if let Some(token) = access_token {
            return Ok(AuthCompletionInput::AccessToken(token));
        }

        return Err(anyhow!(
            "No authorization code found in that URL. Make sure you copied the full redirect URL after approving Spotify login (it should contain ?code=...)."
        ));
    }

    if trimmed.contains(char::is_whitespace) {
        return Err(anyhow!(
            "Input contains spaces and does not look like a Spotify redirect URL, code, or access token."
        ));
    }

    // Spotify OAuth access tokens begin with "BQ"; authorization codes begin with "AQ".
    if trimmed.starts_with("BQ") && trimmed.len() >= 32 {
        return Ok(AuthCompletionInput::AccessToken(trimmed.to_string()));
    }

    Ok(AuthCompletionInput::AuthorizationCode {
        code: trimmed.to_string(),
        state: None,
    })
}

pub async fn exchange_oauth_code(pending: &PendingOAuthSession, code: &str) -> Result<String> {
    let auth_url =
        AuthUrl::new(SPOTIFY_AUTH_URL.to_string()).map_err(|e| anyhow!("Invalid auth URL: {e}"))?;
    let token_url = TokenUrl::new(SPOTIFY_TOKEN_URL.to_string())
        .map_err(|e| anyhow!("Invalid token URL: {e}"))?;
    let redirect_url = RedirectUrl::new(pending.redirect_uri.clone())
        .map_err(|e| anyhow!("Invalid redirect URI: {e}"))?;

    let client = BasicClient::new(ClientId::new(pending.client_id.clone()))
        .set_auth_uri(auth_url)
        .set_token_uri(token_url)
        .set_redirect_uri(redirect_url);

    let http_client = reqwest::Client::new();
    let token_resp = client
        .exchange_code(AuthorizationCode::new(code.to_string()))
        .set_pkce_verifier(PkceCodeVerifier::new(pending.pkce_verifier.clone()))
        .request_async(&http_client)
        .await
        .map_err(|e| {
            anyhow!(
                "Failed to exchange Spotify authorization code (it may be expired or already used): {e}"
            )
        })?;

    Ok(token_resp.access_token().secret().to_string())
}

pub async fn connect_with_access_token(cache_dir: &Path, access_token: String) -> Result<Session> {
    let config = SessionConfig::default();
    let cache = open_cache(cache_dir)?;
    let credentials = Credentials::with_access_token(access_token);
    let session = Session::new(config, Some(cache));
    session
        .connect(credentials, true)
        .await
        .map_err(|e| anyhow!("Failed to connect Spotify session: {e}"))?;

    Ok(session)
}

pub async fn login_oauth(
    cache_dir: &Path,
    open_browser: bool,
    redirect_uri: Option<&str>,
) -> Result<Session> {
    let config = SessionConfig::default();
    let cache = open_cache(cache_dir)?;

    let redirect = redirect_uri.unwrap_or(DEFAULT_REDIRECT_URI);
    let mut builder = OAuthClientBuilder::new(
        &config.client_id,
        redirect,
        OAUTH_SCOPES.to_vec(),
    )
    .with_custom_message(
        "Authorization successful! You can close this tab and return to bside.",
    );
    if open_browser {
        builder = builder.open_in_browser();
    }

    let oauth_client = builder
        .build()
        .map_err(|e| anyhow!("Failed to initialize OAuth client: {e}"))?;

    let token = oauth_client
        .get_access_token_async()
        .await
        .map_err(|e| anyhow!("OAuth login failed: {e}"))?;

    let credentials = Credentials::with_access_token(token.access_token);
    let session = Session::new(config, Some(cache));
    session
        .connect(credentials, true)
        .await
        .map_err(|e| anyhow!("Failed to connect Spotify session: {e}"))?;

    Ok(session)
}

pub async fn connect_cached(cache_dir: &Path) -> Result<Session> {
    let config = SessionConfig::default();
    let cache = open_cache(cache_dir)?;
    let credentials = cache.credentials().ok_or_else(|| {
        anyhow!(
            "No cached Spotify credentials found in {}. Run `bside login` first.",
            cache_dir.display()
        )
    })?;

    let session = Session::new(config, Some(cache));
    session
        .connect(credentials, true)
        .await
        .map_err(|e| anyhow!("Failed to connect Spotify session using cached credentials: {e}"))?;

    Ok(session)
}

#[allow(dead_code)]
pub fn clear_cached_credentials(cache_dir: &Path) -> Result<()> {
    let cred_path = cache_dir.join("credentials.json");
    match std::fs::remove_file(&cred_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(anyhow!(
            "Failed to remove cached credentials at {}: {err}",
            cred_path.display()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        AuthCompletionInput, begin_oauth_session, clear_cached_credentials,
        parse_auth_completion_input,
    };
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn begin_oauth_session_generates_pkce_spotify_url() {
        let session = begin_oauth_session(None).expect("begin oauth session");
        assert!(session.auth_url.starts_with("https://accounts.spotify.com/authorize?"));
        assert!(session.auth_url.contains("code_challenge_method=S256"));
        assert!(session.auth_url.contains("response_type=code"));
        assert!(session.auth_url.contains(&format!("state={}", session.state)));
        assert_eq!(session.redirect_uri, "http://127.0.0.1:8898/login");
        assert!(!session.state.is_empty());
    }

    #[test]
    fn parse_auth_completion_input_handles_urls_codes_and_tokens() {
        // Full redirect URL with code + state
        assert_eq!(
            parse_auth_completion_input(
                "  'http://127.0.0.1:8898/login?code=AQD12345&state=xyz999'  "
            )
            .expect("full url"),
            AuthCompletionInput::AuthorizationCode {
                code: "AQD12345".to_string(),
                state: Some("xyz999".to_string()),
            }
        );

        // Query fragment without host
        assert_eq!(
            parse_auth_completion_input("?code=AQFrag77&state=s1").expect("query fragment"),
            AuthCompletionInput::AuthorizationCode {
                code: "AQFrag77".to_string(),
                state: Some("s1".to_string()),
            }
        );

        // Raw authorization code
        assert_eq!(
            parse_auth_completion_input("AQRawCode987654321").expect("raw code"),
            AuthCompletionInput::AuthorizationCode {
                code: "AQRawCode987654321".to_string(),
                state: None,
            }
        );

        // Direct Spotify access token (BQ... prefix)
        let bq_token = "BQD1234567890abcdefghijklmnopqrstuvwxyz123456";
        assert_eq!(
            parse_auth_completion_input(bq_token).expect("bq token"),
            AuthCompletionInput::AccessToken(bq_token.to_string())
        );

        // Explicit Bearer prefix
        assert_eq!(
            parse_auth_completion_input("Bearer some-token-value").expect("bearer token"),
            AuthCompletionInput::AccessToken("some-token-value".to_string())
        );

        // Error redirect URL is rejected cleanly
        let err = parse_auth_completion_input("http://127.0.0.1:8898/login?error=access_denied")
            .unwrap_err();
        assert!(err.to_string().contains("access_denied"));

        // Empty input fails
        assert!(parse_auth_completion_input("   ").is_err());
    }

    #[test]
    fn clear_cached_credentials_removes_file_and_ignores_missing() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "bside-auth-test-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");

        // Missing file succeeds cleanly
        clear_cached_credentials(&dir).expect("clear missing");

        // Existing credentials.json is removed
        let cred = dir.join("credentials.json");
        std::fs::write(&cred, b"{}").expect("write cred");
        assert!(cred.exists());
        clear_cached_credentials(&dir).expect("clear existing");
        assert!(!cred.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
