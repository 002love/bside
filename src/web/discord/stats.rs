//! Only the selected daily total is included in the activity.
use std::time::Duration;

use chrono::{Local, NaiveDate};
use serde::{Deserialize, Serialize};
use tokio::time::{Instant, timeout};

use super::AppState;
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
