//! Only the selected daily total is included in the activity.
use std::time::Duration;

use chrono::{Local, NaiveDate};
use serde::{Deserialize, Serialize};
use tokio::time::{Instant, timeout};

use super::AppState;
use crate::db::ListenActivity;
use crate::web::api::query::run_db_read;
use crate::web::embed::resolve_own_user_uri;
use crate::web::remote::Proxy;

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
        let plays: i64 = artists.iter().map(|a| a.totals.plays).sum();
        let listened_ms: i64 = artists.iter().map(|a| a.totals.listened_ms).sum();
        self.label_counts(plays, listened_ms, artists.len() as i64)
    }

    pub fn label_counts(self, plays: i64, listened_ms: i64, artists: i64) -> Option<String> {
        let (count, unit) = match self {
            Self::Off => return None,
            Self::Plays => (plays, "play"),
            Self::Minutes => (listened_ms / 60_000, "minute"),
            Self::Artists => (artists, "artist"),
        };
        let plural = if count == 1 { "" } else { "s" };
        Some(format!("{count} {unit}{plural} today"))
    }
}

#[derive(Deserialize)]
struct RemoteOverview {
    stats: RemoteTotals,
}

#[derive(Clone, Copy, Deserialize)]
struct RemoteTotals {
    total_plays: i64,
    total_listened_ms: i64,
    unique_artists: i64,
}

#[derive(Default)]
pub(super) struct RemoteToday {
    owner: Option<String>,
    date: Option<NaiveDate>,
    checked: Option<Instant>,
    totals: Option<RemoteTotals>,
}

impl RemoteToday {
    pub fn until_refresh(&self) -> Duration {
        REFRESH.saturating_sub(self.checked.map_or(Duration::ZERO, |t| t.elapsed()))
    }

    pub async fn label(
        &mut self,
        proxy: &Proxy,
        owner: Option<&str>,
        stat: DailyStat,
    ) -> Option<String> {
        let owner = owner
            .filter(|s| s.starts_with("spotify:user:"))
            .map(str::to_string);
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
            let query = format!("days=1&include_friends=false&friend={uri}");
            let fetch = async {
                let answer = proxy.get_with_query("/api/overview", Some(&query)).await.ok()?;
                if !answer.status().is_success() {
                    return None;
                }
                let bytes = answer.bytes().await.ok()?;
                serde_json::from_slice::<RemoteOverview>(&bytes)
                    .ok()
                    .map(|o| o.stats)
            };
            self.totals = timeout(Duration::from_secs(2), fetch).await.ok()?;
        }
        let totals = self.totals?;
        stat.label_counts(
            totals.total_plays,
            totals.total_listened_ms,
            totals.unique_artists,
        )
    }
}
