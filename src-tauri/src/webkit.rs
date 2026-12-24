//! What WebKitGTK, which draws the dashboard on Linux, needs to be told.

use std::{env, path::Path};

use tauri::{AppHandle, Manager};
use webkit2gtk::{SettingsExt, WebViewExt};

const CARD_OFF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// Keeps WebKit off the graphics card where that is known to crash: with NVIDIA's own driver.
///
/// It is all or nothing. Without the card the processor draws every frame, and the blurred covers
/// bring the player down from 60 frames a second to 2. The variable also works the other way
/// around: `WEBKIT_DISABLE_DMABUF_RENDERER=0` turns the card on, whatever the driver.
///
/// WebKit reads the variable when the first window opens, so this has to come before that.
pub fn choose_renderer() {
    let nvidia = Path::new("/proc/driver/nvidia/version").exists();
    if card_must_stay_off(env::var_os(CARD_OFF).is_some(), nvidia) {
        env::set_var(CARD_OFF, "1");
    }
}

fn card_must_stay_off(chosen_by_user: bool, nvidia: bool) -> bool {
    nvidia && !chosen_by_user
}

/// Takes real fullscreen away from the page where asking for it ends the whole app. The player
/// then fills the window instead. The window has to exist.
pub fn avoid_fullscreen_crash(app: &AppHandle) {
    if !tauri::webview_version().is_ok_and(|version| fullscreen_crashes(&version)) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.with_webview(|webview| {
            if let Some(settings) = webview.inner().settings() {
                settings.set_enable_fullscreen(false);
            }
        });
    }
}

/// WebKitGTK 2.50.4 from Ubuntu 22.04, which is also the one inside the AppImage, aborts on every
/// `requestFullscreen()`. 2.52.6 and 2.54.4 do not. Older ones were not tried and count as
/// broken.
fn fullscreen_crashes(version: &str) -> bool {
    let mut parts = version
        .split('.')
        .map_while(|part| part.parse::<u32>().ok());
    match (parts.next(), parts.next()) {
        (Some(major), Some(minor)) => (major, minor) < (2, 52),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_nvidia_goes_without_the_graphics_card() {
        assert!(card_must_stay_off(false, true));
        assert!(!card_must_stay_off(false, false));
    }

    #[test]
    fn the_users_own_choice_stands() {
        assert!(!card_must_stay_off(true, true));
        assert!(!card_must_stay_off(true, false));
    }

    #[test]
    fn fullscreen_is_off_only_where_webkit_crashes() {
        for version in ["2.44.0", "2.50.4", "2.50.6"] {
            assert!(fullscreen_crashes(version), "{version}");
        }
        for version in ["2.52.0", "2.52.6", "2.54.4", "3.0.0", "", "unknown"] {
            assert!(!fullscreen_crashes(version), "{version}");
        }
    }

    #[test]
    fn the_version_of_this_webkit_can_be_read() {
        let version = tauri::webview_version().unwrap();
        let numbers = version.split('.').map(|part| part.parse::<u32>().unwrap());
        assert_eq!(numbers.count(), 3, "{version}");
    }
}
