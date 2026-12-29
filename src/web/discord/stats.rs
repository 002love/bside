//! Optional daily totals stay local. Linking to a published card is a separate choice.
use std::time::Duration;

use chrono::{Local, NaiveDate};
use serde::{Deserialize, Serialize};
use tokio::time::{Instant, timeout};
use url::Url;

use super::{AppState, EmbedHub};
use crate::db::ListenActivity;
use crate::web::api::query::run_db_read;
use crate::web::embed::resolve_own_user_uri;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum DailyStat {
    #[default]
    Off,
    Plays,
    Minutes,
    Artists,
}

#[derive(Default)]
pub(super) struct Today {
    owner: Option<String>,
    date: Option<NaiveDate>,
    checked: Option<Instant>,
    totals: Option<ListenActivity>,
}

const REFRESH: Duration = Duration::from_secs(60);

impl Today {
    pub fn until_refresh(&self) -> Duration {
        REFRESH.saturating_sub(self.checked.map_or(Duration::ZERO, |t| t.elapsed()))
    }

    pub async fn label(&mut self, app: &AppState, stat: DailyStat) -> Option<String> {
        let owner = resolve_own_user_uri(app)
            .await
            .filter(|s| s.starts_with("spotify:user:"));
        let date = Local::now().date_naive();
        if self.checked.is_none()
            || self.owner != owner
            || self.date != Some(date)
            || self.until_refresh().is_zero()
        {
            self.owner = owner.clone();
            self.date = Some(date);
            self.checked = Some(Instant::now());
            self.totals = None;
            let uri = owner?;
            // Never fall back to unfiltered history or hold up a pause on a busy reader.
            let read = run_db_read(app.readers.clone(), move |db| {
                db.query_listen_activity(Some(&uri), 1, 1)
            });
            self.totals = timeout(Duration::from_millis(250), read).await.ok()?.ok();
        }
        stat.label(self.totals.as_ref()?)
    }
}

impl DailyStat {
    pub fn label(self, today: &ListenActivity) -> Option<String> {
        let artists = &today.artists;
        let (count, unit) = match self {
            Self::Off => return None,
            Self::Plays => (artists.iter().map(|a| a.totals.plays).sum(), "play"),
            Self::Minutes => (
                artists.iter().map(|a| a.totals.listened_ms).sum::<i64>() / 60_000,
                "minute",
            ),
            Self::Artists => (artists.len() as i64, "artist"),
        };
        let plural = if count == 1 { "" } else { "s" };
        Some(format!("{count} {unit}{plural} today"))
    }
}

/// Use the same card as Settings → Cards. Never publish a dashboard address as a fallback.
pub(super) fn stats_url(hub: &EmbedHub) -> Option<String> {
    let settings = hub.settings();
    if !settings.show_stats {
        return None;
    }
    let base = if settings.relay_enabled {
        let relay = hub.wanted_relay()?;
        let status = hub.relay().status();
        let base = status.card_base_url?;
        if status.last_update_ms.is_none() || !base.starts_with(&format!("{relay}/cards/")) {
            return None;
        }
        base
    } else if settings.enabled {
        format!("{}/embed", settings.public_base_url?)
    } else {
        return None;
    };
    let url = Url::parse(&format!(
        "{base}/stats.svg?days={}",
        settings.default_stats_days
    ))
    .ok()?;
    // Reject IP literals, single-label names and common private suffixes without a DNS lookup.
    let domain = url.domain()?.trim_end_matches('.');
    let suffix = domain.rsplit_once('.')?.1;
    if url.scheme() != "https"
        || url.as_str().len() > 512
        || domain.ends_with(".ts.net")
        || matches!(
            suffix,
            "local"
                | "localhost"
                | "lan"
                | "home"
                | "internal"
                | "localdomain"
                | "intranet"
                | "corp"
                | "box"
                | "arpa"
                | "test"
        )
    {
        return None;
    }
    Some(url.into())
}
