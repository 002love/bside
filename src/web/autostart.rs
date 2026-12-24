//! Starting the desktop app together with the computer.
//!
//! What friends play can only be recorded while it happens, so a bside that nobody opened after a
//! restart loses it for good. That is why the app turns this on once by itself. From then on it is
//! up to the person, here or in the settings of the system.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, watch};

use super::LiveHub;
use crate::db::Database;
use crate::notify::{Notification, NotificationHub, NotificationKind};

/// `app_settings` key holding [`Stored`].
const SETTINGS_KEY: &str = "autostart";

/// What the system starts when someone logs in to the computer. Only the desktop shell can get at
/// it, and it can take a moment.
pub trait LoginItems: Send + Sync {
    fn has_app(&self) -> Result<bool>;
    /// Also replaces an entry that is there already.
    fn add_app(&self) -> Result<()>;
    fn remove_app(&self) -> Result<()>;
    /// What an entry made now would run.
    fn command(&self) -> String;
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Stored {
    /// The person chose, or bside turned it on already.
    decided: bool,
    /// What the entry runs, as far as this bside made it.
    command: Option<String>,
}

pub struct Autostart {
    db_path: PathBuf,
    items: Box<dyn LoginItems>,
    changing: Mutex<()>,
    changed: watch::Sender<()>,
}

impl Autostart {
    pub fn new(db_path: PathBuf, items: Box<dyn LoginItems>) -> Self {
        Self {
            db_path,
            items,
            changing: Mutex::new(()),
            changed: watch::Sender::new(()),
        }
    }

    /// The system knows, and things can change there too, so it is asked every time.
    pub fn is_on(&self) -> Result<bool> {
        self.items.has_app()
    }

    /// Hears about every attempt to change it, also about one that failed.
    pub fn subscribe(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }

    /// What the person chose.
    pub fn set(&self, on: bool) -> Result<()> {
        let _changing = self.changing.lock().unwrap_or_else(PoisonError::into_inner);
        self.change(on)
    }

    /// Makes an entry from an earlier version, or from before the app was moved, run what it
    /// should run today.
    pub fn refresh(&self) -> Result<()> {
        let _changing = self.changing.lock().unwrap_or_else(PoisonError::into_inner);
        let stored = self.stored()?;
        let command = Some(self.items.command());
        if stored.command == command || !self.is_on()? {
            return Ok(());
        }
        self.items.add_app()?;
        self.store(&Stored { command, ..stored })
    }

    /// Turns it on unless that was decided before. `another_logger` tells whether something else
    /// on this computer records for the same person: then this stays open. Returns whether it was
    /// turned on now.
    pub fn turn_on_once(&self, another_logger: impl FnOnce() -> bool) -> Result<bool> {
        let _changing = self.changing.lock().unwrap_or_else(PoisonError::into_inner);
        let stored = self.stored()?;
        if stored.decided {
            return Ok(false);
        }
        if self.is_on()? {
            self.store(&Stored {
                decided: true,
                ..stored
            })?;
            return Ok(false);
        }
        if another_logger() {
            return Ok(false);
        }
        self.change(true)?;
        Ok(true)
    }

    fn change(&self, on: bool) -> Result<()> {
        let changed = if on {
            self.items.add_app()
        } else {
            self.items.remove_app()
        };
        let stored = changed.and_then(|()| {
            self.store(&Stored {
                decided: true,
                command: on.then(|| self.items.command()),
            })
        });
        self.changed.send_replace(());
        stored
    }

    fn stored(&self) -> Result<Stored> {
        let stored = Database::open(&self.db_path)?.get_setting_json(SETTINGS_KEY);
        Ok(stored
            .context("Failed to read whether bside starts with the computer")?
            .unwrap_or_default())
    }

    fn store(&self, stored: &Stored) -> Result<()> {
        Database::open(&self.db_path)?
            .set_setting_json(SETTINGS_KEY, stored)
            .context("Failed to save whether bside starts with the computer")
    }
}

/// Waits until bside gets something from Spotify, which is when there is something to record, and
/// turns it on then. `signed_in_before` is someone who has used bside without this until now:
/// they are told, everyone else reads it on the first screens.
pub(super) async fn turn_on_when_connected(
    autostart: Arc<Autostart>,
    live: Arc<LiveHub>,
    signed_in_before: bool,
    another_logger: fn() -> bool,
) {
    let mut snapshots = live.subscribe();
    while !live.snapshot().await.connected {
        if let Err(broadcast::error::RecvError::Closed) = snapshots.recv().await {
            return;
        }
    }
    let turned_on = tokio::task::spawn_blocking(move || autostart.turn_on_once(another_logger));
    match turned_on.await {
        Ok(Ok(true)) if signed_in_before => tell(&live.notifications()),
        Ok(Ok(_)) => {}
        Ok(Err(err)) => eprintln!("[warn] bside will not start with the computer: {err:#}"),
        Err(err) => eprintln!("[warn] bside will not start with the computer: {err}"),
    }
}

fn tell(notifications: &NotificationHub) {
    notifications.pass_on(Notification {
        kind: NotificationKind::Autostart,
        title: "bside now starts with your computer".to_string(),
        body: "It records in the background. You can turn that off in Settings.".to_string(),
        user_uri: None,
        track_uri: None,
    });
}

/// Login items for tests, which leave the computer alone.
#[cfg(test)]
pub(super) mod fake {
    use super::*;
    use std::sync::MutexGuard;

    #[derive(Clone, Default)]
    pub(in crate::web) struct FakeItems(Arc<Mutex<Items>>);

    #[derive(Default)]
    pub(in crate::web) struct Items {
        /// What the entry runs, if there is one.
        pub entry: Option<String>,
        pub command: String,
        pub broken: bool,
    }

    impl FakeItems {
        pub fn get(&self) -> MutexGuard<'_, Items> {
            self.0.lock().unwrap()
        }

        fn write(&self, entry: Option<String>) -> Result<()> {
            anyhow::ensure!(!self.get().broken, "The system says no");
            self.get().entry = entry;
            Ok(())
        }
    }

    impl LoginItems for FakeItems {
        fn has_app(&self) -> Result<bool> {
            Ok(self.get().entry.is_some())
        }

        fn add_app(&self) -> Result<()> {
            self.write(Some(self.command()))
        }

        fn remove_app(&self) -> Result<()> {
            self.write(None)
        }

        fn command(&self) -> String {
            self.get().command.clone()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeItems;
    use super::*;
    use crate::web::tests::make_temp_db_path;
    use std::time::Duration;

    const NOBODY: fn() -> bool = || false;

    fn autostart(label: &str) -> (Autostart, FakeItems) {
        let items = FakeItems::default();
        items.get().command = "bside --background".to_string();
        let db_path = make_temp_db_path(label);
        (Autostart::new(db_path, Box::new(items.clone())), items)
    }

    fn entry(items: &FakeItems) -> Option<String> {
        items.get().entry.clone()
    }

    #[test]
    fn it_turns_on_by_itself_only_once() {
        let (autostart, items) = autostart("autostart-once");
        assert!(autostart.turn_on_once(NOBODY).unwrap());
        assert!(autostart.is_on().unwrap());

        // In the settings of the system, where bside hears nothing about it.
        items.get().entry = None;
        assert!(!autostart.turn_on_once(NOBODY).unwrap());
        assert!(!autostart.is_on().unwrap());
    }

    #[test]
    fn it_stays_off_for_someone_who_turned_it_off() {
        let (autostart, items) = autostart("autostart-off");
        autostart.set(false).unwrap();
        assert!(!autostart.turn_on_once(NOBODY).unwrap());
        assert_eq!(entry(&items), None);
    }

    #[test]
    fn it_waits_while_something_else_records() {
        let (autostart, _items) = autostart("autostart-service");
        assert!(!autostart.turn_on_once(|| true).unwrap());
        assert!(!autostart.is_on().unwrap());
        // The service was uninstalled since.
        assert!(autostart.turn_on_once(NOBODY).unwrap());
        assert!(autostart.is_on().unwrap());
    }

    #[test]
    fn someone_who_had_it_on_hears_nothing_new() {
        let (autostart, items) = autostart("autostart-had-it");
        items.get().entry = Some("bside".to_string());
        assert!(!autostart.turn_on_once(NOBODY).unwrap());

        // It is theirs to turn off now.
        items.get().entry = None;
        assert!(!autostart.turn_on_once(NOBODY).unwrap());
    }

    #[test]
    fn an_old_entry_is_brought_up_to_date() {
        let (autostart, items) = autostart("autostart-refresh");
        items.get().entry = Some("bside".to_string());
        autostart.refresh().unwrap();
        assert_eq!(entry(&items).as_deref(), Some("bside --background"));

        // Nothing new to write, so the entry is left alone.
        items.get().broken = true;
        autostart.refresh().unwrap();
        items.get().broken = false;

        items.get().command = "moved/bside --background".to_string();
        autostart.refresh().unwrap();
        assert_eq!(entry(&items).as_deref(), Some("moved/bside --background"));
    }

    #[test]
    fn bringing_it_up_to_date_never_turns_it_on() {
        let (autostart, items) = autostart("autostart-refresh-off");
        autostart.refresh().unwrap();
        assert_eq!(entry(&items), None);
        // And it does not count as a decision.
        assert!(autostart.turn_on_once(NOBODY).unwrap());
    }

    #[test]
    fn a_failure_is_not_a_decision_and_the_tray_hears_of_it() {
        let (autostart, items) = autostart("autostart-broken");
        let changes = autostart.subscribe();
        items.get().broken = true;
        assert!(autostart.turn_on_once(NOBODY).is_err());
        assert!(changes.has_changed().unwrap());

        items.get().broken = false;
        assert!(autostart.turn_on_once(NOBODY).unwrap());
    }

    #[tokio::test]
    async fn people_who_know_bside_without_it_are_told() {
        for signed_in_before in [true, false] {
            let (autostart, items) = autostart(&format!("autostart-told-{signed_in_before}"));
            let autostart = Arc::new(autostart);
            let live = Arc::new(LiveHub::new(15, false));
            let mut told = live.notifications().subscribe();
            let waiting = tokio::spawn(turn_on_when_connected(
                Arc::clone(&autostart),
                Arc::clone(&live),
                signed_in_before,
                NOBODY,
            ));
            tokio::time::sleep(Duration::from_millis(50)).await;
            assert_eq!(entry(&items), None, "nobody is signed in yet");

            let mut snapshot = live.snapshot().await;
            snapshot.connected = true;
            live.publish(snapshot).await;
            waiting.await.unwrap();
            assert!(autostart.is_on().unwrap());
            assert_eq!(told.try_recv().is_ok(), signed_in_before);
        }
    }
}
