//! `bside://` links, which open the app from a browser.
//!
//! There is one kind: `bside://jam?link=https://…/p/ABCD2345` invites to a Jam. Any website can
//! open it, so it only leads to the page that asks whether to join.

use tauri::{AppHandle, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
use url::Url;

use crate::show_main_window;

/// Follows links from now on, and the one that started the app. The window has to exist.
pub fn follow(app: &AppHandle, dashboard: Url) {
    let links = app.deep_link();
    let handle = app.clone();
    let open = move |urls: Vec<Url>| {
        if let Some(page) = urls.iter().find_map(|url| page_for(url, &dashboard)) {
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.navigate(page);
            }
        }
        show_main_window(&handle);
    };
    if let Ok(Some(urls)) = links.get_current() {
        open(urls);
    }
    links.on_open_url(move |event| open(event.urls()));

    #[cfg(target_os = "linux")]
    if registers_itself() {
        let app = app.clone();
        // It runs a few programs, and the window should not wait for them.
        std::thread::spawn(move || {
            if let Err(err) = app.deep_link().register_all() {
                eprintln!("[warn] bside:// links will not open this app: {err}");
            }
        });
    }
}

/// The page of the dashboard that a link leads to.
fn page_for(link: &Url, dashboard: &Url) -> Option<Url> {
    if link.scheme() != "bside" || link.host_str() != Some("jam") {
        return None;
    }
    let (_, invitation) = link.query_pairs().find(|(name, _)| name == "link")?;
    let mut page = dashboard.join("/jam").ok()?;
    page.query_pairs_mut().append_pair("link", &invitation);
    Some(page)
}

/// Installers tell the system about the links. An AppImage and the plain archive have none, and
/// they may be somewhere else after every update.
#[cfg(target_os = "linux")]
fn registers_itself() -> bool {
    let Ok(exe) = tauri::utils::platform::current_exe() else {
        return false;
    };
    // The plugin registers the file in `APPIMAGE`, which can be the terminal bside was started in.
    let is_what_it_seems =
        std::env::var_os("APPIMAGE").is_none() || crate::update::own_appimage(&exe).is_some();
    !tauri::is_dev() && !exe.starts_with("/usr/bin") && is_what_it_seems
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(link: &str) -> Option<String> {
        let dashboard = Url::parse("http://127.0.0.1:4321").unwrap();
        page_for(&Url::parse(link).unwrap(), &dashboard).map(String::from)
    }

    #[test]
    fn an_invitation_opens_the_jam_page() {
        let expected = "http://127.0.0.1:4321/jam?link=https%3A%2F%2Frelay.example%2Fp%2FABCD2345";
        for link in [
            "bside://jam?link=https%3A%2F%2Frelay.example%2Fp%2FABCD2345",
            "bside://jam/?link=https://relay.example/p/ABCD2345",
        ] {
            assert_eq!(page(link).as_deref(), Some(expected), "{link}");
        }
    }

    #[test]
    fn a_link_stays_inside_the_jam_page() {
        let page = page("bside://jam?link=x%26tab%3D1%23top&next=//evil.example").unwrap();
        assert_eq!(page, "http://127.0.0.1:4321/jam?link=x%26tab%3D1%23top");
    }

    #[test]
    fn other_links_open_no_page() {
        for link in ["bside://", "bside://jam", "bside://settings?link=x", "https://jam?link=x"] {
            assert_eq!(page(link), None, "{link}");
        }
    }
}
