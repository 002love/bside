//! A second view of the same server. Only the dashboard can open it, and only the
//! mini window can move itself or put the dashboard away.
use std::sync::{Mutex, PoisonError};

use super::{bring_to_front, show_main_window, AppState};
use bside::db::Database;
use tauri::{
    window::Color, AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use url::Url;

#[derive(Default)]
pub struct MiniWindow {
    preset: Mutex<Option<String>>,
}

fn check_origin(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|e| e.to_string())?;
    if window.state::<AppState>().dashboard.origin() != url.origin() {
        return Err("Not the bside server".into());
    }
    Ok(())
}

/// The page with only the player. An older server on another computer does not know it and answers
/// with the dashboard, which shows the same in this window.
fn page(dashboard: &Url) -> Url {
    let mut page = dashboard.clone();
    page.set_path("/mini");
    page
}

pub fn toggle(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("mini") {
        let _ = window.close();
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = open(&app) {
            eprintln!("[warn] Could not open the mini player: {e}");
            show_main_window(&app);
        }
    });
}

#[tauri::command]
pub async fn open_mini(window: WebviewWindow) -> Result<(), String> {
    check_origin(&window)?;
    open(window.app_handle()).map_err(|e| e.to_string())
}

// Tao applies resizable(false) after GTK's first configure event. Tiling compositors
// need the fixed size before mapping, and the limits must follow each layout change.
#[cfg(target_os = "linux")]
fn fixed_size(size: LogicalSize<u32>) -> tauri::WindowSizeConstraints {
    let width = Some(tauri::LogicalUnit(size.width).into());
    let height = Some(tauri::LogicalUnit(size.height).into());
    tauri::WindowSizeConstraints {
        min_width: width,
        max_width: width,
        min_height: height,
        max_height: height,
    }
}

fn open(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    let _guard = state.opening.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(window) = app.get_webview_window("mini") {
        if window.is_visible()? {
            bring_to_front(&window, None);
        }
        return Ok(());
    }

    *app.state::<MiniWindow>()
        .preset
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = None;
    let url = page(&state.dashboard);
    let initial = LogicalSize::new(400_u32, 144_u32);
    let mut builder = WebviewWindowBuilder::new(app, "mini", WebviewUrl::External(url.clone()))
        .title("bside — Mini player")
        .visible(false)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .inner_size(initial.width.into(), initial.height.into())
        .background_color(Color(9, 9, 11, 255))
        .initialization_script("window.__bsideWindow = 'mini';")
        .initialization_script(include_str!("context-menu.js"))
        .on_navigation(move |dest| dest.origin() == url.origin())
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    #[cfg(target_os = "linux")]
    {
        builder = builder.inner_size_constraints(fixed_size(initial));
    }
    if super::webkit::is_software_renderer() {
        builder = builder.initialization_script("document.addEventListener('DOMContentLoaded', () => document.documentElement.dataset.softwareRenderer = '1', {once:true})");
    }
    #[cfg(target_os = "linux")]
    if super::hotkeys::is_wayland_session() {
        builder = builder.initialization_script("window.__bsideWayland = true;");
    }
    let window = builder.build()?;
    #[cfg(target_os = "linux")]
    super::frames::follow_the_screen(&window);

    // An older connected server or the lock screen may not have a mini view.
    // Leave the main window usable instead of stranding the user in a hidden one.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
        if matches!(window.is_visible(), Ok(false)) {
            let _ = window.close();
        }
    });
    Ok(())
}

pub fn remember(window: &WebviewWindow) {
    let Some(name) = window
        .state::<MiniWindow>()
        .preset
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
    else {
        return;
    };
    if let Ok(pos) = window.outer_position() {
        let _ = Database::open_existing(&window.state::<AppState>().db_path)
            .and_then(|db| db.set_setting_json(&format!("mini_position_{name}"), &(pos.x, pos.y)));
    }
}

fn inside(value: i32, start: i32, length: u32, size: u32) -> i32 {
    value.clamp(
        start,
        start.saturating_add_unsigned(length.saturating_sub(size)),
    )
}

#[tauri::command]
pub async fn mini_layout(
    window: WebviewWindow,
    preset: String,
    width: u32,
    height: u32,
    pinned: bool,
    keep_main: bool,
) -> Result<(), String> {
    check_origin(&window)?;
    if !matches!(
        preset.as_str(),
        "sleeve" | "vinyl" | "compact" | "cover" | "lyrics"
    ) || !(240..=800).contains(&width)
        || !(64..=560).contains(&height)
    {
        return Err("Invalid mini player layout".into());
    }
    layout(&window, preset, width, height, pinned, keep_main).map_err(|e| e.to_string())
}

fn layout(
    window: &WebviewWindow,
    preset: String,
    width: u32,
    height: u32,
    pinned: bool,
    keep_main: bool,
) -> tauri::Result<()> {
    let app = window.app_handle();
    let state = app.state::<MiniWindow>();
    let previous = state
        .preset
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let changed = previous.as_ref() != Some(&preset);
    let saved: Option<(i32, i32)> = if changed {
        let db_path = &app.state::<AppState>().db_path;
        let prev_pos = previous
            .as_deref()
            .and_then(|name| window.outer_position().ok().map(|p| (name, (p.x, p.y))));
        if let Some((prev_name, pos)) = prev_pos {
            // Save previous preset position and read the new one on a single connection.
            Database::open_existing(db_path)
                .ok()
                .and_then(|db| {
                    let _ = db.set_setting_json(&format!("mini_position_{prev_name}"), &pos);
                    db.get_setting_json(&format!("mini_position_{preset}"))
                        .ok()
                        .flatten()
                })
        } else {
            Database::open_read_only(db_path)
                .and_then(|db| db.get_setting_json(&format!("mini_position_{preset}")))
                .ok()
                .flatten()
        }
    } else {
        None
    };
    let size = LogicalSize::new(width, height);
    #[cfg(target_os = "linux")]
    window.set_size_constraints(fixed_size(size))?;
    window.set_size(size)?;
    let (x, y) = saved.unwrap_or_else(|| {
        let p = window.outer_position().unwrap_or_default();
        (p.x, p.y)
    });
    let target = app
        .monitor_from_point(x.into(), y.into())
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(screen) = target {
        let bounds = screen.work_area();
        let size = size.to_physical::<u32>(screen.scale_factor());
        let pos = PhysicalPosition::new(
            inside(x, bounds.position.x, bounds.size.width, size.width),
            inside(y, bounds.position.y, bounds.size.height, size.height),
        );
        let _ = window.set_position(pos);
    }
    #[cfg(target_os = "linux")]
    let controls_level = !super::hotkeys::is_wayland_session();
    #[cfg(not(target_os = "linux"))]
    let controls_level = true;
    if controls_level {
        window.set_always_on_top(pinned)?;
        #[cfg(not(target_os = "macos"))]
        let _ = window.set_skip_taskbar(keep_main);
    }
    *state.preset.lock().unwrap_or_else(PoisonError::into_inner) = Some(preset);
    if !window.is_visible()? {
        bring_to_front(window, None);
        if !keep_main {
            if let Some(main) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                super::fullscreen::hide(&main.as_ref().window());
                #[cfg(not(target_os = "macos"))]
                let _ = main.hide();
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn mini_action(window: WebviewWindow, action: String) -> Result<(), String> {
    check_origin(&window)?;
    match action.as_str() {
        "drag" => window.start_dragging(),
        "close" => window.close(),
        "main" => {
            show_main_window(window.app_handle());
            window.close()
        }
        _ => return Err("Unknown mini player action".into()),
    }
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_is_on_the_same_server_as_the_dashboard() {
        let dashboard = Url::parse("http://127.0.0.1:4321").unwrap();
        let mini = page(&dashboard);
        assert_eq!(mini.as_str(), "http://127.0.0.1:4321/mini");
        // What the window may open and what may call the app both go by this.
        assert_eq!(mini.origin(), dashboard.origin());
        // Nothing that the address says besides gets lost.
        let named = Url::parse("http://127.0.0.1:4321/jam?as=robin").unwrap();
        assert_eq!(page(&named).as_str(), "http://127.0.0.1:4321/mini?as=robin");
    }

    #[test]
    fn keeps_the_whole_player_on_screen_including_negative_monitor_origins() {
        assert_eq!(inside(-1500, -1920, 1920, 400), -1500);
        assert_eq!(inside(3000, -1920, 1920, 400), -400);
        assert_eq!(inside(-1000, 30, 720, 144), 30);
        assert_eq!(inside(200, 40, 300, 400), 40);
    }
}
