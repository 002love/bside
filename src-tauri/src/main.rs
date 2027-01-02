#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, PoisonError,
};

use bside::db::Database;
use bside::web::{
    start_desktop_server_with_db, Autostart, EmbeddedServerHandle, Hotkeys, ServerChoice, UiConfig,
};
#[cfg(target_os = "macos")]
use tauri::webview::PageLoadEvent;
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    window::Color,
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::broadcast::error::RecvError;
use url::Url;

#[cfg(target_os = "linux")]
mod arch;
mod autostart;
mod frames;
#[cfg(target_os = "macos")]
mod fullscreen;
mod hotkeys;
mod links;
mod media;
mod mini;
mod update;
mod webkit;

struct AppState {
    server: Arc<Mutex<Option<EmbeddedServerHandle>>>,
    media: Arc<Mutex<Option<media::MediaSessionHandle>>>,
    quitting: AtomicBool,
    has_tray: AtomicBool,
    db_path: PathBuf,
    /// Where the window finds the server.
    dashboard: Url,
    /// Held while the window is made, so that two clicks do not make two.
    opening: Mutex<()>,
}

impl AppState {
    fn is_serving(&self) -> bool {
        self.server.lock().is_ok_and(|server| server.is_some())
    }
}

fn is_external_http_url(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    !matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
}

/// Only local loopback dashboard URLs, WebView bootstrap `about:blank`, and loopback `blob:`
/// download URLs (used for CSV/playlist exports) may load inside the app WebView. Rejecting
/// `file://`, `data:`, `javascript:`, and non-loopback `blob:` URLs ensures missed drag-and-drop
/// file drops can never navigate the window away from bside or execute dropped local HTML.
fn is_loopback_http_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
}

fn is_allowed_app_url(url: &Url) -> bool {
    if url.as_str() == "about:blank" || is_loopback_http_url(url) {
        return true;
    }
    if url.scheme() == "blob" {
        return Url::parse(url.path()).is_ok_and(|inner| is_loopback_http_url(&inner));
    }
    false
}

fn show_main_window(app: &AppHandle) {
    open_window(app, None);
}

/// Brings the window to the front, on `page` if there is one. An app that started with the
/// computer has no window until now.
fn open_window(app: &AppHandle, page: Option<Url>) {
    if let Some(window) = app.get_webview_window("main") {
        return bring_to_front(&window, page);
    }
    let app = app.clone();
    // Windows needs the main thread to be free while a window is made.
    std::thread::spawn(move || {
        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        let _opening = state.opening.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(window) = app.get_webview_window("main") {
            return bring_to_front(&window, page);
        }
        #[cfg(target_os = "macos")]
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
        match create_window(&app, page.unwrap_or_else(|| state.dashboard.clone())) {
            Ok(window) => bring_to_front(&window, None),
            Err(err) => eprintln!("[error] Could not open the window: {err}"),
        }
    });
}

fn bring_to_front(window: &WebviewWindow, page: Option<Url>) {
    if let Some(page) = page {
        let _ = window.navigate(page);
    }
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

fn create_window(app: &AppHandle, page: Url) -> tauri::Result<WebviewWindow> {
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(page))
        .title("bside")
        .inner_size(1280.0, 840.0)
        .min_inner_size(920.0, 620.0)
        .background_color(Color(9, 9, 11, 255))
        .disable_drag_drop_handler()
        .initialization_script("window.__bsideWindow = 'main';")
        .initialization_script(include_str!("context-menu.js"))
        .initialization_script(include_str!("autoscroll.js"))
        .on_navigation(|nav_url| {
            if is_external_http_url(nav_url) {
                let _ = open::that(nav_url.as_str());
                false
            } else {
                is_allowed_app_url(nav_url)
            }
        })
        .on_new_window(|new_url, _features| {
            if is_external_http_url(&new_url) {
                let _ = open::that(new_url.as_str());
                NewWindowResponse::Deny
            } else if is_allowed_app_url(&new_url) {
                NewWindowResponse::Allow
            } else {
                NewWindowResponse::Deny
            }
        });
    if webkit::is_software_renderer() {
        builder = builder.initialization_script(
            "if (document.documentElement) { document.documentElement.dataset.softwareRenderer = '1'; } else { document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.softwareRenderer = '1'; }, { once: true }); }",
        );
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .initialization_script(fullscreen::PAGE_SCRIPT)
            .on_page_load(|window, load| {
                if load.event() == PageLoadEvent::Started {
                    fullscreen::page_is_new(&window);
                }
            });
    }
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    if let Err(err) = fullscreen::follow(&window) {
        eprintln!("[warn] The player may stay open when the window leaves fullscreen: {err}");
    }
    #[cfg(target_os = "linux")]
    {
        webkit::avoid_fullscreen_crash(app);
        frames::follow_the_screen(&window);
    }
    Ok(window)
}

/// `app_settings` key that says that the next start is really a restart.
const OPEN_WINDOW_KEY: &str = "open_window_after_restart";

/// A restart gets the same arguments as the start, so an app that once started with the computer
/// would come back without the window that was open.
fn open_window_after_restart(app: &AppHandle) {
    if app.get_webview_window("main").is_none() {
        return;
    }
    let saved = Database::open(&app.state::<AppState>().db_path)
        .and_then(|db| db.set_setting_json(OPEN_WINDOW_KEY, &true));
    if let Err(err) = saved {
        eprintln!("[warn] The window may not open again by itself: {err:#}");
    }
}

/// Whether the app had a window when it restarted itself. Counts for one start.
fn had_window_before_restart(db: &Database) -> bool {
    let take = || -> anyhow::Result<bool> {
        let had_window = db.get_setting_json(OPEN_WINDOW_KEY)?.unwrap_or(false);
        if had_window {
            db.set_setting_json(OPEN_WINDOW_KEY, &false)?;
        }
        Ok(had_window)
    };
    take().unwrap_or(false)
}

fn restart(app: &AppHandle) {
    open_window_after_restart(app);
    app.state::<AppState>()
        .quitting
        .store(true, Ordering::SeqCst);
    app.request_restart();
}

async fn stop_server(app: &AppHandle) {
    let state = app.state::<AppState>();
    let media_handle = state.media.lock().ok().and_then(|mut guard| guard.take());
    if let Some(media_handle) = media_handle {
        media_handle.shutdown().await;
    }
    let handle = state.server.lock().ok().and_then(|mut guard| guard.take());
    if let Some(handle) = handle {
        handle.shutdown().await;
    }
}

fn shutdown_server(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("mini") {
        mini::remember(&window);
    }
    media::clear_for_exit();
    tauri::async_runtime::block_on(stop_server(app));
}

/// Shows every notification the embedded server emits as a native desktop toast.
fn spawn_notification_forwarder(
    app: AppHandle,
    mut rx: tokio::sync::broadcast::Receiver<bside::notify::Notification>,
) {
    tauri::async_runtime::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(notification) => {
                    if let Err(err) = app
                        .notification()
                        .builder()
                        .title(&notification.title)
                        .body(&notification.body)
                        .show()
                    {
                        eprintln!("[warn] Failed to show notification: {err}");
                    }
                }
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => break,
            }
        }
    });
}

/// macOS draws this one from its alpha channel alone, in the color that fits the menu bar.
const TRAY_TEMPLATE: &[u8] = include_bytes!("../icons/tray.png");
/// Windows and Linux show the pixels as they are, on a panel that can be dark or light.
const TRAY_COLOR: &[u8] = include_bytes!("../icons/tray-color.png");

/// Starts the app again once the person has chosen another bside to show: the one on a server, or
/// the one of this computer.
fn restart_when_chosen(app: AppHandle, choice: Arc<ServerChoice>) {
    tauri::async_runtime::spawn(async move {
        choice.changed().await;
        stop_server(&app).await;
        restart(&app);
    });
}

fn setup_tray(
    app: &tauri::App,
    choice: Option<Arc<ServerChoice>>,
    autostart: Option<Arc<Autostart>>,
) -> tauri::Result<()> {
    let item = |id, title| MenuItem::with_id(app, id, title, true, None::<&str>);
    let menu = Menu::with_items(
        app,
        &[&item("open", "Open bside")?, &item("mini", "Mini player")?],
    )?;
    if let Some(autostart) = &autostart {
        let title = "Launch at Login";
        let item = CheckMenuItem::with_id(app, "autostart", title, true, false, None::<&str>)?;
        menu.append(&item)?;
        autostart::follow(app.handle(), Arc::clone(autostart), item);
    }
    // The settings have this too, but they come from the server.
    if choice.as_ref().is_some_and(|choice| choice.address().is_some()) {
        menu.append(&item("disconnect", "Use bside on This Computer")?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item("quit", "Quit bside")?)?;

    let tray = TrayIconBuilder::with_id("bside-tray");
    let tray = if cfg!(target_os = "macos") {
        tray.icon_templated(Image::from_bytes(TRAY_TEMPLATE)?)
    } else {
        tray.icon(Image::from_bytes(TRAY_COLOR)?)
    };

    tray.tooltip("bside")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => show_main_window(app),
            "mini" => mini::toggle(app),
            "autostart" => {
                if let Some(autostart) = &autostart {
                    autostart::toggle(Arc::clone(autostart));
                }
            }
            "disconnect" => {
                let Some(choice) = choice.clone() else { return };
                tauri::async_runtime::spawn(async move {
                    if let Err(err) = choice.disconnect().await {
                        eprintln!("[error] Could not disconnect from the server: {err:#}");
                    }
                });
            }
            "quit" => {
                let state = app.state::<AppState>();
                state.quitting.store(true, Ordering::SeqCst);
                shutdown_server(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

fn main() {
    #[cfg(target_os = "linux")]
    {
        webkit::choose_renderer();
        // After an update the new one is started without the option that said so.
        if update::is_unpacked_appimage() {
            std::env::set_var("APPIMAGE_EXTRACT_AND_RUN", "1");
        }
    }

    let builder = tauri::Builder::default();
    let hotkey_dispatch = Arc::new(hotkeys::HotkeyDispatch::new());
    let builder = builder
        .manage(Arc::clone(&hotkey_dispatch))
        .manage(mini::MiniWindow::default());
    #[cfg(not(target_os = "macos"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        mini::open_mini,
        mini::mini_layout,
        mini::mini_action
    ]);
    #[cfg(target_os = "macos")]
    let builder = builder
        .manage(fullscreen::PageFullscreen::default())
        .invoke_handler(tauri::generate_handler![
            fullscreen::page_fullscreen,
            mini::open_mini,
            mini::mini_layout,
            mini::mini_action
        ]);
    let app = builder
        .plugin(
            tauri_plugin_single_instance::Builder::new()
                .callback(|app, args, _cwd| {
                    if !autostart::is_quiet_start(args.into_iter()) {
                        show_main_window(app);
                    }
                })
                // On Linux the plugin registers a D-Bus well-known name derived from the bundle
                // identifier. `io.github.002love.bside` contains an element starting with a digit,
                // which D-Bus rejects ("Invalid well-known name") and aborts startup. Use a valid
                // name instead; elements may start with an underscore but never a digit.
                .dbus_id("io.github._002love.bside")
                .build(),
        )
        .plugin(autostart::plugin())
        .plugin(hotkeys::plugin())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if window.label() == "mini" {
                    if let Some(mini) = window.get_webview_window("mini") {
                        mini::remember(&mini);
                    }
                    if !state.quitting.load(Ordering::SeqCst)
                        && !window
                            .get_webview_window("main")
                            .is_some_and(|w| w.is_visible().unwrap_or(false))
                    {
                        show_main_window(window.app_handle());
                    }
                    return;
                }
                if !state.quitting.load(Ordering::SeqCst)
                    && state.has_tray.load(Ordering::SeqCst)
                {
                    api.prevent_close();
                    #[cfg(target_os = "macos")]
                    fullscreen::hide(window);
                    #[cfg(not(target_os = "macos"))]
                    let _ = window.hide();
                }
            }
        })
        .setup(move |app| {
            let config = UiConfig::desktop_default();
            let db_path = config.db_path.clone();
            let startup_db = Database::open(&db_path)
                .map_err(|err| std::io::Error::other(err.to_string()))?;
            let autostart = autostart::login_items(app.handle())
                .map(|items| Arc::new(Autostart::new(db_path.clone(), items)));
            let hotkeys = Arc::new(Hotkeys::load_from_db(
                &startup_db,
                db_path.clone(),
                hotkeys::backend(app.handle().clone(), Arc::clone(&hotkey_dispatch)),
            ));
            let had_window = had_window_before_restart(&startup_db);
            let config = UiConfig {
                distribution: update::distribution(),
                autostart: autostart.clone(),
                hotkeys: Some(hotkeys),
                ..config
            };
            let server =
                tauri::async_runtime::block_on(start_desktop_server_with_db(config, startup_db))
                    .map_err(|err| std::io::Error::other(err.to_string()))?;
            let url = Url::parse(&format!("http://127.0.0.1:{}", server.addr.port()))?;
            spawn_notification_forwarder(app.handle().clone(), server.notifications.subscribe());
            let media_session = server.soloist.clone().map(|soloist| {
                media::spawn(
                    app.handle().clone(),
                    soloist,
                    Arc::clone(&server.pictures),
                )
            });
            let updates = Arc::clone(&server.updates);
            let choice = server.server_choice.clone();

            app.manage(AppState {
                server: Arc::new(Mutex::new(Some(server))),
                media: Arc::new(Mutex::new(media_session)),
                quitting: AtomicBool::new(false),
                has_tray: AtomicBool::new(false),
                db_path: db_path.clone(),
                dashboard: url.clone(),
                opening: Mutex::new(()),
            });
            update::spawn_installer(app.handle().clone(), updates);
            if let Some(choice) = choice.clone() {
                restart_when_chosen(app.handle().clone(), choice);
            }

            if autostart::is_quiet_start(std::env::args()) && !had_window {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            } else {
                create_window(app.handle(), url.clone())?;
            }
            links::follow(app.handle(), url);

            match setup_tray(app, choice, autostart) {
                Ok(()) => {
                    app.state::<AppState>()
                        .has_tray
                        .store(true, Ordering::SeqCst);
                }
                Err(err) => {
                    // On Linux desktops without libayatana-appindicator / StatusNotifierWatcher
                    // (common on Arch, Hyprland, Sway, GNOME), continue without a tray icon
                    // instead of aborting startup.
                    eprintln!(
                        "[warn] System tray unavailable ({err}); continuing without tray icon"
                    );
                }
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building bside desktop application");

    app.run(|app_handle, event| match event {
        RunEvent::Exit => {
            shutdown_server(app_handle);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } if !has_visible_windows => {
            show_main_window(app_handle);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The share of the picture that stands out from a gray panel, by the 3:1 contrast that WCAG
    /// asks of icons.
    fn visible_share(icon: &[u8], panel: u8) -> f64 {
        fn light(channel: f64) -> f64 {
            let c = channel / 255.0;
            if c <= 0.04045 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            }
        }
        let panel = f64::from(panel);
        let icon = Image::from_bytes(icon).unwrap();
        let (pixels, _) = icon.rgba().as_chunks::<4>();
        let visible = pixels.iter().filter(|pixel| {
            let alpha = f64::from(pixel[3]) / 255.0;
            let shown = |i: usize| light(f64::from(pixel[i]) * alpha + panel * (1.0 - alpha));
            let icon = 0.2126 * shown(0) + 0.7152 * shown(1) + 0.0722 * shown(2);
            let (a, b) = (icon + 0.05, light(panel) + 0.05);
            a.max(b) / a.min(b) >= 3.0
        });
        visible.count() as f64 / pixels.len() as f64
    }

    #[test]
    fn the_tray_icon_stands_out_on_dark_and_light_panels() {
        for panel in [0, 28, 60, 243, 255] {
            let share = visible_share(TRAY_COLOR, panel);
            assert!(
                share > 0.25,
                "{share:.2} visible on a panel of gray {panel}"
            );
        }
    }

    #[test]
    fn webview_navigation_rejects_file_and_non_loopback_urls() {
        assert!(is_allowed_app_url(&Url::parse("http://127.0.0.1:8787/settings").unwrap()));
        assert!(is_allowed_app_url(&Url::parse("http://localhost:8787/").unwrap()));
        assert!(is_allowed_app_url(&Url::parse("about:blank").unwrap()));
        assert!(is_allowed_app_url(
            &Url::parse("blob:http://127.0.0.1:8787/550e8400-e29b-41d4-a716-446655440000").unwrap()
        ));
        assert!(is_allowed_app_url(
            &Url::parse("blob:http://localhost:8787/550e8400-e29b-41d4-a716-446655440000").unwrap()
        ));

        assert!(!is_allowed_app_url(&Url::parse("file:///Users/test/export.zip").unwrap()));
        assert!(!is_allowed_app_url(&Url::parse("file:///tmp/dropped.html").unwrap()));
        assert!(!is_allowed_app_url(&Url::parse("data:text/html,<h1>x</h1>").unwrap()));
        assert!(!is_allowed_app_url(&Url::parse("https://example.com").unwrap()));
        assert!(!is_allowed_app_url(
            &Url::parse("blob:https://example.com/550e8400-e29b-41d4-a716-446655440000").unwrap()
        ));
        assert!(!is_allowed_app_url(
            &Url::parse("blob:null/550e8400-e29b-41d4-a716-446655440000").unwrap()
        ));
    }
}
