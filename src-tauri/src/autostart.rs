//! Starting with the computer: without a window, as an icon in the tray.

use std::sync::Arc;

use bside::web::{Autostart, LoginItems};
use tauri::{menu::CheckMenuItem, plugin::TauriPlugin, AppHandle, Wry};
use tauri_plugin_autostart::ManagerExt;

use crate::update;

/// The system starts the app with this. Anyone else who starts it wants to see it.
const BACKGROUND: &str = "--background";

pub fn plugin() -> TauriPlugin<Wry> {
    tauri_plugin_autostart::Builder::new()
        .args(arguments())
        .build()
}

fn arguments() -> Vec<&'static str> {
    // It could not start any other way here. The AppImage only looks at the first argument.
    let unpack = update::is_unpacked_appimage().then_some("--appimage-extract-and-run");
    unpack.into_iter().chain([BACKGROUND]).collect()
}

pub fn is_quiet_start(mut arguments: impl Iterator<Item = String>) -> bool {
    arguments.any(|argument| argument == BACKGROUND)
}

/// `None` for a copy that will not be there the next time.
pub fn login_items(app: &AppHandle) -> Option<Box<dyn LoginItems>> {
    if tauri::is_dev() || !update::keeps_its_place() {
        return None;
    }
    Some(Box::new(SystemLoginItems(app.clone())))
}

struct SystemLoginItems(AppHandle);

impl LoginItems for SystemLoginItems {
    fn has_app(&self) -> anyhow::Result<bool> {
        Ok(self.0.autolaunch().is_enabled()?)
    }

    fn add_app(&self) -> anyhow::Result<()> {
        Ok(self.0.autolaunch().enable()?)
    }

    fn remove_app(&self) -> anyhow::Result<()> {
        Ok(self.0.autolaunch().disable()?)
    }

    fn command(&self) -> String {
        let program = tauri::process::current_binary(&tauri::Manager::env(&self.0));
        let program = program.unwrap_or_default();
        format!("{} {}", program.display(), arguments().join(" "))
    }
}

/// Changes what is on now to the opposite. The system can take a moment, so nobody waits for it.
pub fn toggle(autostart: Arc<Autostart>) {
    tauri::async_runtime::spawn_blocking(move || {
        let on = autostart.is_on().unwrap_or(false);
        if let Err(err) = autostart.set(!on) {
            eprintln!("[error] Could not change whether bside starts with the computer: {err:#}");
        }
    });
}

/// Keeps the check mark in the tray menu right, wherever the change comes from.
pub fn follow(app: &AppHandle, autostart: Arc<Autostart>, item: CheckMenuItem<Wry>) {
    let app = app.clone();
    let mut changes = autostart.subscribe();
    tauri::async_runtime::spawn(async move {
        let mut was_on = false;
        loop {
            let asked = Arc::clone(&autostart);
            let on = tauri::async_runtime::spawn_blocking(move || asked.is_on());
            let on = matches!(on.await, Ok(Ok(true)));
            let _ = item.set_checked(on);
            if on != was_on {
                reopen_after_login(&app, !on);
                was_on = on;
            }
            if changes.changed().await.is_err() {
                return;
            }
        }
    });
}

/// macOS opens the apps again that were running when the person logged out. That would be a second
/// start, and one with a window. Has to be called in turns, because macOS counts.
#[cfg(target_os = "macos")]
fn reopen_after_login(app: &AppHandle, reopen: bool) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;

    let _ = app.run_on_main_thread(move || {
        let Some(main_thread) = MainThreadMarker::new() else {
            return;
        };
        let app = NSApplication::sharedApplication(main_thread);
        if reopen {
            app.enableRelaunchOnLogin();
        } else {
            app.disableRelaunchOnLogin();
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn reopen_after_login(_app: &AppHandle, _reopen: bool) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_system_starts_it_without_a_window() {
        let quiet = |arguments: &[&str]| {
            is_quiet_start(arguments.iter().map(|argument| argument.to_string()))
        };
        let mut by_the_system = vec!["/usr/bin/bside-desktop"];
        by_the_system.extend(arguments());
        assert!(quiet(&by_the_system));
        assert!(!quiet(&["/usr/bin/bside-desktop"]));
        assert!(!quiet(&["bside-desktop", "bside://jam?link=--background"]));
    }
}
