//! Automatic Soloist pairing via RFC 8693 DPoP-bound token exchange + local ZeroConf `addUser`.
//!
//! Uses bside's already-authenticated `librespot_core::session::Session` so a user never
//! has to open the official Spotify app to pair Soloist. If Spotify ever changes this
//! unofficial endpoint, Soloist stays running and automatically falls back to official
//! Spotify Connect pairing.

use std::future::Future;
use std::pin::Pin;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use librespot_core::session::Session;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// All steps together.
const PAIR_WITHIN: Duration = Duration::from_secs(20);

const TOKEN_URL: &str = "https://accounts.spotify.com/api/token";

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZeroConfInfo {
    pub auth_info_id: String,
    pub client_id: String,
    pub jkt: String,
    pub challenge: String,
}

/// Single-use authorization code minted for a specific Soloist ZeroConf challenge.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MintedPairCode {
    pub username: String,
    pub code: String,
}

/// Classified error returned when asking a remote bside server to pair a local Soloist instance.
#[derive(Debug)]
pub enum RemotePairError {
    /// Remote server does not expose `/api/soloist/pair-code` (404 / 405).
    Unsupported,
    /// Remote dashboard requires authentication (401).
    Unauthorized,
    /// Remote server has no active Spotify session yet (503 `no_session`).
    NoSession,
    /// Spotify rejected the pairing token exchange (`"rate_limited"` or `"declined"`).
    Rejected(&'static str),
    /// Transient network, timeout, local ZeroConf, or upstream failure.
    Transient(anyhow::Error),
}

impl std::fmt::Display for RemotePairError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unsupported => write!(f, "Remote server does not support automatic pairing"),
            Self::Unauthorized => write!(f, "Remote server requires dashboard authentication"),
            Self::NoSession => write!(f, "Remote server has no active Spotify session yet"),
            Self::Rejected(reason) => write!(f, "Spotify rejected player pairing ({reason})"),
            Self::Transient(err) => write!(f, "{err:#}"),
        }
    }
}

impl std::error::Error for RemotePairError {}

/// Client that asks a remote bside server to mint a single-use Soloist pairing code.
pub trait RemotePairingClient: Send + Sync {
    /// Exchanges Soloist's local ZeroConf challenge parameters for a single-use
    /// `(username, code)` pair via the remote bside server's Spotify session.
    fn mint_pair_code<'a>(
        &'a self,
        client_id: &'a str,
        jkt: &'a str,
        challenge: &'a str,
    ) -> BoxFuture<'a, std::result::Result<MintedPairCode, RemotePairError>>;

    /// Subscribes to remote dashboard auth-session changes (e.g. password unlock) so
    /// pairing can resume immediately once the user unlocks the remote server.
    fn subscribe_session(&self) -> tokio::sync::watch::Receiver<u64>;
}

#[derive(Debug)]
struct Declined(reqwest::StatusCode);

#[cfg(test)]
pub(crate) fn test_declined_error(status: reqwest::StatusCode) -> anyhow::Error {
    Declined(status).into()
}

impl std::fmt::Display for Declined {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Spotify declined player sign-in ({})", self.0)
    }
}

impl std::error::Error for Declined {}

/// Network and local startup failures can clear. Repeating a rejected authorization
/// (including rate limiting) with the same session is not useful.
pub(crate) fn rejection(err: &anyhow::Error) -> Option<&'static str> {
    let status = err.downcast_ref::<Declined>().map(|err| err.0)
        .or_else(|| err.downcast_ref::<reqwest::Error>().and_then(reqwest::Error::status))?;
    match status {
        reqwest::StatusCode::TOO_MANY_REQUESTS => Some("rate_limited"),
        status if status.is_client_error() => Some("declined"),
        _ => None,
    }
}

/// Mints a single-use DPoP+PKCE-bound authorization code using `session`.
///
/// Only the resulting `(username, code)` pair is returned — the session's Spotify access token
/// (`subject_token`) never leaves this function.
pub async fn mint_pairing_code(
    http: &reqwest::Client,
    session: &Session,
    client_id: &str,
    jkt: &str,
    challenge: &str,
) -> Result<MintedPairCode> {
    tokio::time::timeout(
        PAIR_WITHIN,
        mint_pairing_code_inner(http, session, client_id, jkt, challenge),
    )
    .await
    .context("Pairing code minting took too long")?
}

async fn mint_pairing_code_inner(
    http: &reqwest::Client,
    session: &Session,
    client_id: &str,
    jkt: &str,
    challenge: &str,
) -> Result<MintedPairCode> {
    let subject_token = session
        .login5()
        .auth_token()
        .await
        .context("Failed to read Spotify session access token")?
        .access_token;
    let username = session.username();
    let session_client_id = session.client_id();
    let code = mint_dpop_auth_code(
        http,
        &session_client_id,
        &subject_token,
        client_id,
        jkt,
        challenge,
    )
    .await
    .context("Token exchange for Soloist pairing failed")?;
    Ok(MintedPairCode { username, code })
}

/// Attempts to pair a running Soloist listening on ZeroConf HTTP `port` using `session`.
pub async fn auto_pair(
    http: &reqwest::Client,
    session: &Session,
    zeroconf_port: u16,
    device_name: &str,
) -> Result<()> {
    tokio::time::timeout(PAIR_WITHIN, pair(http, session, zeroconf_port, device_name))
        .await
        .context("Pairing took too long")?
}

async fn pair(
    http: &reqwest::Client,
    session: &Session,
    zeroconf_port: u16,
    device_name: &str,
) -> Result<()> {
    // A proxy of this computer does not know what runs on it.
    let here = reqwest::Client::builder().no_proxy().build()?;
    let info = get_info(&here, zeroconf_port)
        .await
        .context("Could not query Soloist ZeroConf getInfo")?;
    let minted = mint_pairing_code_inner(
        http,
        session,
        &info.client_id,
        &info.jkt,
        &info.challenge,
    )
    .await?;
    add_user(
        &here,
        zeroconf_port,
        &minted.username,
        device_name,
        &info.auth_info_id,
        &minted.code,
    )
    .await
    .context("Soloist ZeroConf addUser rejected")?;
    Ok(())
}

/// Attempts to pair a running local Soloist listening on ZeroConf HTTP `port` by asking a remote
/// bside server to mint the single-use DPoP+PKCE authorization code.
pub async fn auto_pair_remote(
    zeroconf_port: u16,
    device_name: &str,
    remote: &dyn RemotePairingClient,
) -> std::result::Result<(), RemotePairError> {
    match tokio::time::timeout(PAIR_WITHIN, pair_remote(zeroconf_port, device_name, remote)).await {
        Ok(result) => result,
        Err(_) => Err(RemotePairError::Transient(anyhow::anyhow!(
            "Pairing took too long"
        ))),
    }
}

async fn pair_remote(
    zeroconf_port: u16,
    device_name: &str,
    remote: &dyn RemotePairingClient,
) -> std::result::Result<(), RemotePairError> {
    // A proxy of this computer does not know what runs on it.
    let here = reqwest::Client::builder()
        .no_proxy()
        .build()
        .map_err(|err| RemotePairError::Transient(err.into()))?;
    let info = get_info(&here, zeroconf_port)
        .await
        .context("Could not query Soloist ZeroConf getInfo")
        .map_err(RemotePairError::Transient)?;
    let minted = remote
        .mint_pair_code(&info.client_id, &info.jkt, &info.challenge)
        .await?;
    if minted.username.is_empty() || minted.code.is_empty() {
        return Err(RemotePairError::Transient(anyhow::anyhow!(
            "Remote server returned an incomplete pairing code"
        )));
    }
    add_user(
        &here,
        zeroconf_port,
        &minted.username,
        device_name,
        &info.auth_info_id,
        &minted.code,
    )
    .await
    .context("Soloist ZeroConf addUser rejected")
    .map_err(RemotePairError::Transient)?;
    Ok(())
}

/// Extracts the ZeroConf HTTP port from a Soloist `--verbose` log line, if present.
pub fn parse_zeroconf_port(line: &str) -> Option<u16> {
    let rest = line.split("ZeroConf service on port ").nth(1)?;
    rest.split_whitespace().next()?.parse().ok()
}

fn zc_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/zc")
}

async fn get_info(http: &reqwest::Client, port: u16) -> Result<ZeroConfInfo> {
    let bytes = http
        .get(zc_url(port))
        .query(&[("action", "getInfo")])
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    let v: Value = serde_json::from_slice(&bytes)?;
    let auth_info = v["authInfo"]
        .as_str()
        .context("Soloist getInfo returned no authInfo")?;
    let ai = STANDARD
        .decode(auth_info)
        .or_else(|_| URL_SAFE_NO_PAD.decode(auth_info))
        .context("Invalid base64 in Soloist authInfo")?;
    // AuthInfo { f1 auth_info_id, f2 client_id, f3 Info { f1 DpopBoundAuthCodeInfo { f1 jkt, f2 pkce_code_challenge } } }
    let auth_info_id = pb_str(&ai, 1).context("Missing auth_info_id in authInfo")?;
    let client_id = pb_str(&ai, 2).context("Missing client_id in authInfo")?;
    let info = pb_field(&ai, 3).context("Missing Info in authInfo")?;
    let dpop = pb_field(info, 1).context("Missing DpopBoundAuthCodeInfo in authInfo")?;
    let jkt = pb_str(dpop, 1).context("Missing jkt in authInfo")?;
    let challenge = pb_str(dpop, 2).context("Missing pkce_code_challenge in authInfo")?;
    Ok(ZeroConfInfo {
        auth_info_id,
        client_id,
        jkt,
        challenge,
    })
}

async fn mint_dpop_auth_code(
    http: &reqwest::Client,
    session_client_id: &str,
    subject_token: &str,
    client_id: &str,
    jkt: &str,
    challenge: &str,
) -> Result<String> {
    let dpop = DpopSigner::new()?;
    let form = [
        (
            "grant_type",
            "urn:ietf:params:oauth:grant-type:token-exchange",
        ),
        ("client_id", session_client_id),
        ("subject_token", subject_token),
        (
            "subject_token_type",
            "urn:ietf:params:oauth:token-type:access_token",
        ),
        (
            "requested_token_type",
            "urn:spotify:params:oauth:authorization_code",
        ),
        ("audience", client_id),
        ("resource", "urn:spotify:resources:connect"),
        ("scope", "streaming"),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256"),
        ("dpop_jkt", jkt),
    ];

    let res = http
        .post(TOKEN_URL)
        .header("DPoP", dpop.proof(None)?)
        .form(&form)
        .send()
        .await?;
    let (status, nonce, body) = read_token_response(res).await?;
    let body = if body.get("error").and_then(Value::as_str) == Some("use_dpop_nonce") {
        let nonce = nonce.context("Spotify asked for a DPoP nonce but sent none")?;
        let res = http
            .post(TOKEN_URL)
            .header("DPoP", dpop.proof(Some(&nonce))?)
            .form(&form)
            .send()
            .await?;
        let (retry_status, _, retry_body) = read_token_response(res).await?;
        if !retry_status.is_success() {
            return Err(Declined(retry_status).into());
        }
        retry_body
    } else if !status.is_success() {
        return Err(Declined(status).into());
    } else {
        body
    };

    body["access_token"]
        .as_str()
        .map(str::to_string)
        .context("No authorization code in token-exchange response")
}

async fn read_token_response(
    res: reqwest::Response,
) -> Result<(reqwest::StatusCode, Option<String>, Value)> {
    let status = res.status();
    let nonce = res
        .headers()
        .get("DPoP-Nonce")
        .and_then(|h| h.to_str().ok())
        .map(str::to_string);
    let bytes = res.bytes().await?;
    let body: Value = match serde_json::from_slice(&bytes) {
        Ok(body) => body,
        Err(_) if !status.is_success() => return Err(Declined(status).into()),
        Err(err) => return Err(err.into()),
    };
    Ok((status, nonce, body))
}

async fn add_user(
    http: &reqwest::Client,
    port: u16,
    username: &str,
    device_name: &str,
    auth_info_id: &str,
    code: &str,
) -> Result<()> {
    // AuthToken { f1 auth_info_id, f10 DpopBoundAuthCode { f1 value } }
    let mut blob = pb_string(1, auth_info_id);
    blob.extend(pb_len(10, &pb_string(1, code)));
    let login_id = format!("{:032x}", rand::random::<u128>());
    let device_id = format!(
        "{:032x}{:08x}",
        rand::random::<u128>(),
        rand::random::<u32>()
    );
    let form = [
        ("action", "addUser".to_string()),
        ("userName", username.to_string()),
        ("blob", STANDARD.encode(&blob)),
        ("tokenType", "auth_token".to_string()),
        ("loginId", login_id),
        ("deviceName", device_name.to_string()),
        ("deviceId", device_id),
        ("version", "2.12.0".to_string()),
    ];
    let bytes = http
        .post(zc_url(port))
        .form(&form)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    let v: Value = serde_json::from_slice(&bytes)?;
    if v["status"].as_i64() != Some(101) {
        bail!("Soloist addUser status: {:?}", v["status"].as_i64());
    }
    Ok(())
}

struct DpopSigner {
    key: SigningKey,
    jwk: Value,
}

impl DpopSigner {
    fn new() -> Result<Self> {
        let mut secret = [0u8; 32];
        rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut secret);
        let key = SigningKey::from_slice(&secret).context("Could not generate P-256 DPoP key")?;
        let point = key.verifying_key().to_encoded_point(false);
        let x = point.x().context("Missing EC public key x coordinate")?;
        let y = point.y().context("Missing EC public key y coordinate")?;
        let jwk = json!({
            "kty": "EC",
            "crv": "P-256",
            "x": URL_SAFE_NO_PAD.encode(x.as_slice()),
            "y": URL_SAFE_NO_PAD.encode(y.as_slice()),
        });
        Ok(Self { key, jwk })
    }

    fn proof(&self, nonce: Option<&str>) -> Result<String> {
        let header = json!({
            "typ": "dpop+jwt",
            "alg": "ES256",
            "jwk": self.jwk,
        });
        let jti_bytes: [u8; 16] = rand::random();
        let iat = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let mut payload = json!({
            "jti": URL_SAFE_NO_PAD.encode(jti_bytes),
            "htm": "POST",
            "htu": TOKEN_URL,
            "iat": iat,
        });
        if let Some(n) = nonce {
            payload["nonce"] = json!(n);
        }
        let signing_input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string().as_bytes()),
            URL_SAFE_NO_PAD.encode(payload.to_string().as_bytes()),
        );
        let sig: Signature = self.key.sign(signing_input.as_bytes());
        Ok(format!(
            "{signing_input}.{}",
            URL_SAFE_NO_PAD.encode(sig.to_bytes().as_slice())
        ))
    }
}

fn pb_varint(buf: &[u8]) -> Option<(u64, usize)> {
    let mut val = 0u64;
    let mut shift = 0u32;
    for (i, &b) in buf.iter().enumerate().take(10) {
        val |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            return Some((val, i + 1));
        }
        shift += 7;
    }
    None
}

fn pb_field(buf: &[u8], fnum: u8) -> Option<&[u8]> {
    let mut i = 0;
    while i < buf.len() {
        let (tag, tn) = pb_varint(&buf[i..])?;
        i += tn;
        let field = (tag >> 3) as u8;
        let wire = (tag & 7) as u8;
        match wire {
            2 => {
                let (len, ln) = pb_varint(&buf[i..])?;
                i += ln;
                let end = i.checked_add(len as usize)?;
                let val = buf.get(i..end)?;
                i = end;
                if field == fnum {
                    return Some(val);
                }
            }
            0 => i += pb_varint(&buf[i..])?.1,
            _ => return None,
        }
    }
    None
}

fn pb_str(buf: &[u8], fnum: u8) -> Option<String> {
    Some(String::from_utf8_lossy(pb_field(buf, fnum)?).into_owned())
}

fn pb_write_varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let byte = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(byte);
            break;
        }
        out.push(byte | 0x80);
    }
}

fn pb_len(fnum: u8, data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 8);
    pb_write_varint(&mut out, u64::from(fnum) << 3 | 2);
    pb_write_varint(&mut out, data.len() as u64);
    out.extend_from_slice(data);
    out
}

fn pb_string(fnum: u8, s: &str) -> Vec<u8> {
    pb_len(fnum, s.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_temporary_failures_but_not_authorization_or_rate_limits() {
        for code in [400, 401, 403, 429, 500, 503] {
            let error = anyhow::Error::new(Declined(reqwest::StatusCode::from_u16(code).unwrap()))
                .context("Token exchange failed");
            assert_eq!(rejection(&error).is_none(), code >= 500);
        }
        assert!(rejection(&anyhow::anyhow!("local listener not ready")).is_none());
    }

    #[test]
    fn dpop_proof_is_valid_three_part_jwt() {
        let signer = DpopSigner::new().unwrap();
        let jwt = signer.proof(Some("nonce-42")).unwrap();
        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);
        let header: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
        let payload: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(header["alg"], "ES256");
        assert_eq!(header["typ"], "dpop+jwt");
        assert_eq!(payload["nonce"], "nonce-42");
        assert_eq!(URL_SAFE_NO_PAD.decode(parts[2]).unwrap().len(), 64);
    }

    #[test]
    fn protobuf_round_trip_encodes_auth_token_blob() {
        let mut blob = pb_string(1, "id-1");
        blob.extend(pb_len(10, &pb_string(1, "code-xyz")));
        assert_eq!(pb_str(&blob, 1).as_deref(), Some("id-1"));
        let inner = pb_field(&blob, 10).unwrap();
        assert_eq!(pb_str(inner, 1).as_deref(), Some("code-xyz"));
    }

    #[test]
    fn parses_zeroconf_port_from_verbose_line() {
        assert_eq!(
            parse_zeroconf_port("[info] Started ZeroConf service on port 51234 (IPv4)"),
            Some(51234)
        );
        assert_eq!(parse_zeroconf_port("unrelated log"), None);
    }

    #[tokio::test]
    async fn auto_pair_remote_exchanges_zeroconf_info_and_posts_add_user() {
        use axum::extract::Query;
        use axum::routing::get;
        use axum::{Form, Json, Router};
        use std::collections::HashMap;
        use std::sync::{Arc, Mutex};

        let mut dpop = pb_string(1, "jkt-thumbprint-123");
        dpop.extend(pb_string(2, "pkce-challenge-456"));
        let info = pb_len(1, &dpop);
        let mut auth_info = pb_string(1, "auth-info-id-789");
        auth_info.extend(pb_string(2, "soloist-client-id"));
        auth_info.extend(pb_len(3, &info));
        let auth_info_b64 = STANDARD.encode(&auth_info);

        let recorded_add = Arc::new(Mutex::new(None::<HashMap<String, String>>));
        let recorded_add_clone = Arc::clone(&recorded_add);

        let app = Router::new().route(
            "/zc",
            get({
                let auth_info_b64 = auth_info_b64.clone();
                move |Query(params): Query<HashMap<String, String>>| {
                    let auth_info_b64 = auth_info_b64.clone();
                    async move {
                        assert_eq!(params.get("action").map(String::as_str), Some("getInfo"));
                        Json(json!({ "authInfo": auth_info_b64 }))
                    }
                }
            })
            .post(move |Form(form): Form<HashMap<String, String>>| {
                let recorded = Arc::clone(&recorded_add_clone);
                async move {
                    *recorded.lock().unwrap() = Some(form);
                    Json(json!({ "status": 101 }))
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        struct FakeRemote {
            seen: Mutex<Option<(String, String, String)>>,
            tx: tokio::sync::watch::Sender<u64>,
        }

        impl RemotePairingClient for FakeRemote {
            fn mint_pair_code<'a>(
                &'a self,
                client_id: &'a str,
                jkt: &'a str,
                challenge: &'a str,
            ) -> BoxFuture<'a, std::result::Result<MintedPairCode, RemotePairError>> {
                *self.seen.lock().unwrap() = Some((
                    client_id.to_string(),
                    jkt.to_string(),
                    challenge.to_string(),
                ));
                Box::pin(async {
                    Ok(MintedPairCode {
                        username: "alice".to_string(),
                        code: "minted-auth-code".to_string(),
                    })
                })
            }

            fn subscribe_session(&self) -> tokio::sync::watch::Receiver<u64> {
                self.tx.subscribe()
            }
        }

        let remote = FakeRemote {
            seen: Mutex::new(None),
            tx: tokio::sync::watch::channel(0).0,
        };

        auto_pair_remote(port, "bside (Laptop)", &remote)
            .await
            .expect("remote pairing should succeed");

        assert_eq!(
            remote.seen.lock().unwrap().clone(),
            Some((
                "soloist-client-id".to_string(),
                "jkt-thumbprint-123".to_string(),
                "pkce-challenge-456".to_string(),
            ))
        );

        let form = recorded_add.lock().unwrap().clone().expect("addUser sent");
        assert_eq!(form.get("action").map(String::as_str), Some("addUser"));
        assert_eq!(form.get("userName").map(String::as_str), Some("alice"));
        assert_eq!(
            form.get("deviceName").map(String::as_str),
            Some("bside (Laptop)")
        );
        let blob = STANDARD.decode(form.get("blob").unwrap()).unwrap();
        assert_eq!(pb_str(&blob, 1).as_deref(), Some("auth-info-id-789"));
        let inner = pb_field(&blob, 10).unwrap();
        assert_eq!(pb_str(inner, 1).as_deref(), Some("minted-auth-code"));

        server.abort();
    }
}
