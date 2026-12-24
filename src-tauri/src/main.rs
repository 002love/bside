#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

use bside::web::{start_desktop_server, EmbeddedServerHandle, ServerChoice, UiConfig};
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    window::Color,
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::broadcast::error::RecvError;
use url::Url;

mod links;
mod update;

struct AppState {
    server: Arc<Mutex<Option<EmbeddedServerHandle>>>,
    quitting: AtomicBool,
    has_tray: AtomicBool,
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

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

async fn stop_server(app: &AppHandle) {
    let state = app.state::<AppState>();
    let handle = state.server.lock().ok().and_then(|mut guard| guard.take());
    if let Some(handle) = handle {
        handle.shutdown().await;
    }
}

fn shutdown_server(app: &AppHandle) {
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
        app.state::<AppState>()
            .quitting
            .store(true, Ordering::SeqCst);
        app.request_restart();
    });
}

fn setup_tray(app: &tauri::App, choice: Option<Arc<ServerChoice>>) -> tauri::Result<()> {
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let open_item = MenuItem::with_id(app, "open", "Open bside", true, None::<&str>)?;
    let autostart_item = CheckMenuItem::with_id(
        app,
        "autostart",
        "Launch at Login",
        true,
        autostart_enabled,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit bside", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&open_item, &autostart_item, &separator, &quit_item])?;
    // The settings have this too, but they come from the server.
    if choice.as_ref().is_some_and(|choice| choice.address().is_some()) {
        let title = "Use bside on This Computer";
        menu.insert(
            &MenuItem::with_id(app, "disconnect", title, true, None::<&str>)?,
            2,
        )?;
    }
    let autostart_item_for_menu = autostart_item.clone();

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
            "autostart" => {
                let autolaunch = app.autolaunch();
                let currently_enabled = autolaunch.is_enabled().unwrap_or(false);
                let _ = if currently_enabled {
                    autolaunch.disable()
                } else {
                    autolaunch.enable()
                };
                let updated = autolaunch.is_enabled().unwrap_or(!currently_enabled);
                let _ = autostart_item_for_menu.set_checked(updated);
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
        // Avoid WebKitGTK DMA-BUF / EGL crashes on Arch Linux, Wayland, and NVIDIA/Mesa setups
        // unless the user explicitly configured this variable.
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
        // An AppImage unpacks itself first where FUSE is missing. After an update the new one is
        // started without the option that said so.
        if std::env::var_os("APPDIR")
            .is_some_and(|dir| dir.to_string_lossy().contains("/appimage_extracted_"))
        {
            std::env::set_var("APPIMAGE_EXTRACT_AND_RUN", "1");
        }
    }

    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_single_instance::Builder::new()
                .callback(|app, _args, _cwd| {
                    show_main_window(app);
                })
                // On Linux the plugin registers a D-Bus well-known name derived from the bundle
                // identifier. `io.github.002love.bside` contains an element starting with a digit,
                // which D-Bus rejects ("Invalid well-known name") and aborts startup. Use a valid
                // name instead; elements may start with an underscore but never a digit.
                .dbus_id("io.github._002love.bside")
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if !state.quitting.load(Ordering::SeqCst)
                    && state.has_tray.load(Ordering::SeqCst)
                {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let config = UiConfig {
                distribution: update::distribution(),
                ..UiConfig::desktop_default()
            };
            let server = tauri::async_runtime::block_on(start_desktop_server(config))
                .map_err(|err| std::io::Error::other(err.to_string()))?;
            let url = Url::parse(&format!("http://127.0.0.1:{}", server.addr.port()))?;
            spawn_notification_forwarder(app.handle().clone(), server.notifications.subscribe());
            let updates = Arc::clone(&server.updates);
            let choice = server.server_choice.clone();

            app.manage(AppState {
                server: Arc::new(Mutex::new(Some(server))),
                quitting: AtomicBool::new(false),
                has_tray: AtomicBool::new(false),
            });
            update::spawn_installer(app.handle().clone(), updates);
            if let Some(choice) = choice.clone() {
                restart_when_chosen(app.handle().clone(), choice);
            }

            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.clone()))
                .title("bside")
                .inner_size(1280.0, 840.0)
                .min_inner_size(920.0, 620.0)
                .background_color(Color(9, 9, 11, 255))
                .on_navigation(|nav_url| {
                    if is_external_http_url(nav_url) {
                        let _ = open::that(nav_url.as_str());
                        false
                    } else {
                        true
                    }
                })
                .on_new_window(|new_url, _features| {
                    if is_external_http_url(&new_url) {
                        let _ = open::that(new_url.as_str());
                        NewWindowResponse::Deny
                    } else {
                        NewWindowResponse::Allow
                    }
                })
                .build()?;
            links::follow(app.handle(), url);

            match setup_tray(app, choice) {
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
}
