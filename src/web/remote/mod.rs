//! The desktop app can show the bside of a server instead of running one of its own, so that
//! everything is recorded and stored in one place.
//!
//! The window then still talks to a small web server on this computer, which passes everything on
//! to the other bside ([`proxy`]). That keeps for the app what only it can do: hold the session,
//! show notifications ([`notices`]), update itself, and say so when the server is gone.

mod connect;
mod notices;
mod proxy;
#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, watch};
use url::Url;

use crate::db::Database;

pub(super) use connect::{ConnectError, find_server};
pub(super) use notices::pass_on_notices;
pub(super) use proxy::{Proxy, build_proxy_router};

/// `app_settings` key holding [`Stored`].
const SETTINGS_KEY: &str = "connected_server";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Stored {
    /// Scheme, host and port, without a slash at the end.
    address: String,
    /// `name=value` of the cookie the server let the app in with, if it has a password.
    #[serde(default)]
    session: Option<String>,
}

/// Which bside the desktop app shows. A new choice counts from the next start, so the app starts
/// again when it [`changed`](Self::changed).
pub struct ServerChoice {
    db_path: PathBuf,
    /// Where the app itself answers, which is never the address of a server.
    own_port: u16,
    stored: Mutex<Option<Stored>>,
    changed: Notify,
    session_changes: watch::Sender<u64>,
}

impl ServerChoice {
    pub fn load(db_path: PathBuf, own_port: u16) -> Result<Self> {
        let db = Database::open(&db_path)?;
        Self::load_from_db(&db, db_path, own_port)
    }

    pub fn load_from_db(db: &Database, db_path: PathBuf, own_port: u16) -> Result<Self> {
        let stored = db
            .get_setting_json::<Option<Stored>>(SETTINGS_KEY)
            .context("Failed to read which server the app is connected to")?
            .flatten()
            .filter(|stored| connect::parse(&stored.address).is_some());
        Ok(Self {
            db_path,
            own_port,
            stored: Mutex::new(stored),
            changed: Notify::new(),
            session_changes: watch::channel(0).0,
        })
    }

    /// The address of the server the app is connected to, or `None` while it runs bside itself.
    pub fn address(&self) -> Option<String> {
        self.stored().as_ref().map(|stored| stored.address.clone())
    }

    /// [`address`](Self::address), ready to send requests to.
    pub(super) fn server(&self) -> Option<Url> {
        connect::parse(&self.address()?)
    }

    pub(super) fn own_port(&self) -> u16 {
        self.own_port
    }

    /// Resolves once the person has chosen another bside. For the desktop app.
    pub async fn changed(&self) {
        self.changed.notified().await;
    }

    pub(super) async fn connect(&self, address: String) -> Result<()> {
        self.choose(Some(Stored {
            address,
            session: None,
        }))
        .await
    }

    /// Goes back to the bside on this computer.
    pub async fn disconnect(&self) -> Result<()> {
        self.choose(None).await
    }

    async fn choose(&self, next: Option<Stored>) -> Result<()> {
        self.save(next.clone()).await?;
        *self.stored() = next;
        self.changed.notify_one();
        Ok(())
    }

    fn session(&self) -> Option<String> {
        self.stored().as_ref()?.session.clone()
    }

    /// Keeps what the server gave out or took back when the person entered or changed the password.
    async fn remember_session(&self, session: Option<String>) -> Result<()> {
        let next = {
            let mut stored = self.stored();
            let Some(stored) = stored.as_mut().filter(|stored| stored.session != session) else {
                return Ok(());
            };
            stored.session = session;
            stored.clone()
        };
        self.session_changes
            .send_modify(|rev| *rev = rev.wrapping_add(1));
        self.save(Some(next)).await
    }

    pub(super) fn subscribe_session(&self) -> watch::Receiver<u64> {
        self.session_changes.subscribe()
    }

    async fn save(&self, stored: Option<Stored>) -> Result<()> {
        let db_path = self.db_path.clone();
        tokio::task::spawn_blocking(move || {
            Database::open(&db_path)?.set_setting_json(SETTINGS_KEY, &stored)
        })
        .await?
        .context("Failed to save which server the app is connected to")
    }

    fn stored(&self) -> MutexGuard<'_, Option<Stored>> {
        self.stored.lock().unwrap_or_else(|err| err.into_inner())
    }
}
