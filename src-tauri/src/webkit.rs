//! What WebKitGTK, which draws the dashboard on Linux, needs to be told.
//!
//! Pure parsing and decision helpers live outside `#[cfg(target_os = "linux")]` so the full test
//! suite compiles and runs on macOS and Windows as well as Linux.

#[cfg(target_os = "linux")]
use std::env;
use std::{fs, path::Path};

#[cfg(target_os = "linux")]
use tauri::{AppHandle, Manager};
#[cfg(target_os = "linux")]
use webkit2gtk::{SettingsExt, WebViewExt};

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const DMABUF_OFF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const COMPOSITING_OFF: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const NVIDIA_VENDOR_ID: &str = "0x10de";

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RendererEnv {
    user_set_dmabuf: bool,
    user_set_compositing: bool,
    nvidia_offload_requested: bool,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DrmCard {
    is_nvidia: bool,
    boot_vga: bool,
    has_connected_display: bool,
}

/// Keeps WebKit off the graphics card where that is known to crash: when NVIDIA's proprietary
/// driver is actively rendering the session.
///
/// It is all or nothing. Without the card the processor draws every frame, and the blurred covers
/// bring the player down from 60 frames a second to 2. Explicit user choices always win: setting
/// `WEBKIT_DISABLE_DMABUF_RENDERER` (e.g. `=0` to force GPU acceleration, or `=1` to force
/// software rendering) or `WEBKIT_DISABLE_COMPOSITING_MODE` is left untouched.
///
/// Heuristic (deliberately conservative so known-crashing NVIDIA setups stay protected):
/// - If `/proc/driver/nvidia/version` does not exist (Intel/AMD/Nouveau), DMA-BUF stays enabled.
/// - Even on newer NVIDIA 555–570+ drivers with explicit sync, WebKitGTK 2.46+ still exhibits
///   DMA-BUF blank windows and Wayland protocol Error 71 crashes when NVIDIA is the active GPU,
///   so we do **not** exempt newer NVIDIA driver versions when NVIDIA is active.
/// - On hybrid Intel/AMD + NVIDIA laptops (Optimus / PRIME Render Offload), `/proc/driver/nvidia/version`
///   exists merely because the kernel module is loaded, even though the desktop renders on the
///   iGPU. When `/sys/class/drm` shows a non-NVIDIA `boot_vga=1` GPU alongside an NVIDIA DRM card
///   with `boot_vga=0` and zero connected displays — and no PRIME/NVIDIA offload environment
///   variables are active — DMA-BUF stays enabled so the iGPU renders at 60 FPS.
/// - In all other cases where the proprietary NVIDIA module is loaded (pure NVIDIA desktop,
///   NVIDIA driving an external monitor, `nvidia-drm.modeset=0`, unreadable sysfs, or explicit
///   `prime-run` offload), `WEBKIT_DISABLE_DMABUF_RENDERER=1` is set.
///
/// WebKit reads the variable when the first window opens, so this has to come before that.
#[cfg(target_os = "linux")]
pub fn choose_renderer() {
    let nvidia_module_loaded = Path::new("/proc/driver/nvidia/version").exists();
    let renderer_env = RendererEnv {
        user_set_dmabuf: env::var_os(DMABUF_OFF).is_some(),
        user_set_compositing: env::var_os(COMPOSITING_OFF).is_some(),
        nvidia_offload_requested: is_nvidia_offload_env(
            env::var("__NV_PRIME_RENDER_OFFLOAD").ok().as_deref(),
            env::var("__GLX_VENDOR_LIBRARY_NAME").ok().as_deref(),
            env::var("GBM_BACKEND").ok().as_deref(),
            env::var("__VK_LAYER_NV_optimus").ok().as_deref(),
            env::var("DRI_PRIME").ok().as_deref(),
        ),
    };
    let drm_cards = if nvidia_module_loaded
        && !renderer_env.user_set_dmabuf
        && !renderer_env.user_set_compositing
        && !renderer_env.nvidia_offload_requested
    {
        inspect_drm_cards(Path::new("/sys/class/drm"))
    } else {
        Vec::new()
    };
    if should_disable_dmabuf(renderer_env, nvidia_module_loaded, &drm_cards) {
        env::set_var(DMABUF_OFF, "1");
    }
}

/// Whether WebKitGTK is currently running in CPU software rendering mode.
///
/// Returns `true` on Linux when `WEBKIT_DISABLE_DMABUF_RENDERER == "1"` or
/// `WEBKIT_DISABLE_COMPOSITING_MODE == "1"` (either set by [`choose_renderer`] or by the user).
/// Always returns `false` on non-Linux platforms.
pub fn is_software_renderer() -> bool {
    #[cfg(target_os = "linux")]
    {
        let dmabuf = env::var(DMABUF_OFF).ok();
        let compositing = env::var(COMPOSITING_OFF).ok();
        is_software_renderer_from_env(dmabuf.as_deref(), compositing.as_deref())
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_software_renderer_from_env(
    disable_dmabuf: Option<&str>,
    disable_compositing: Option<&str>,
) -> bool {
    disable_dmabuf == Some("1") || disable_compositing == Some("1")
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_truthy_env(value: Option<&str>) -> bool {
    let Some(raw) = value else {
        return false;
    };
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed != "0"
        && !trimmed.eq_ignore_ascii_case("false")
        && !trimmed.eq_ignore_ascii_case("no")
        && !trimmed.eq_ignore_ascii_case("off")
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_nvidia_offload_env(
    prime_offload: Option<&str>,
    glx_vendor: Option<&str>,
    gbm_backend: Option<&str>,
    vk_layer_optimus: Option<&str>,
    dri_prime: Option<&str>,
) -> bool {
    is_truthy_env(prime_offload)
        || glx_vendor.is_some_and(|v| v.trim().eq_ignore_ascii_case("nvidia"))
        || gbm_backend.is_some_and(|v| v.trim().eq_ignore_ascii_case("nvidia-drm"))
        || vk_layer_optimus.is_some_and(|v| v.trim().eq_ignore_ascii_case("NVIDIA_only"))
        || is_truthy_env(dri_prime)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn should_disable_dmabuf(
    env: RendererEnv,
    nvidia_module_loaded: bool,
    drm_cards: &[DrmCard],
) -> bool {
    if env.user_set_dmabuf || env.user_set_compositing {
        return false;
    }
    if !nvidia_module_loaded {
        return false;
    }
    if env.nvidia_offload_requested {
        return true;
    }

    let has_non_nvidia_boot_gpu = drm_cards
        .iter()
        .any(|card| !card.is_nvidia && card.boot_vga);
    let has_nvidia_drm_card = drm_cards.iter().any(|card| card.is_nvidia);
    let nvidia_drives_display_or_boot = drm_cards
        .iter()
        .any(|card| card.is_nvidia && (card.boot_vga || card.has_connected_display));

    if has_non_nvidia_boot_gpu && has_nvidia_drm_card && !nvidia_drives_display_or_boot {
        return false;
    }

    true
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_drm_card_name(name: &str) -> bool {
    name.strip_prefix("card")
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_nvidia_card(device_dir: &Path) -> bool {
    if let Ok(driver_path) = fs::read_link(device_dir.join("driver")) {
        if let Some(driver_name) = driver_path.file_name().and_then(|n| n.to_str()) {
            return matches!(driver_name, "nvidia" | "nvidia-drm" | "nvidia_drm");
        }
    }
    fs::read_to_string(device_dir.join("vendor"))
        .map(|vendor| vendor.trim().eq_ignore_ascii_case(NVIDIA_VENDOR_ID))
        .unwrap_or(false)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn read_boot_vga(device_dir: &Path) -> bool {
    fs::read_to_string(device_dir.join("boot_vga"))
        .map(|val| val.trim() == "1")
        .unwrap_or(false)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_connector_connected(status_path: &Path) -> bool {
    fs::read_to_string(status_path)
        .map(|status| status.trim().eq_ignore_ascii_case("connected"))
        .unwrap_or(false)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn inspect_drm_cards(drm_dir: &Path) -> Vec<DrmCard> {
    let Ok(entries) = fs::read_dir(drm_dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect();
    names.sort();

    names
        .iter()
        .filter(|name| is_drm_card_name(name))
        .map(|card_name| {
            let device_dir = drm_dir.join(card_name).join("device");
            let connector_prefix = format!("{card_name}-");
            let has_connected_display = names.iter().any(|entry| {
                entry.starts_with(&connector_prefix)
                    && is_connector_connected(&drm_dir.join(entry).join("status"))
            });
            DrmCard {
                is_nvidia: is_nvidia_card(&device_dir),
                boot_vga: read_boot_vga(&device_dir),
                has_connected_display,
            }
        })
        .collect()
}

/// Takes real fullscreen away from the page where asking for it ends the whole app. The player
/// then fills the window instead. The window has to exist.
#[cfg(target_os = "linux")]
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
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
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
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    const DEFAULT_ENV: RendererEnv = RendererEnv {
        user_set_dmabuf: false,
        user_set_compositing: false,
        nvidia_offload_requested: false,
    };

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let id = COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "bside-webkit-test-{}-{}-{id}",
                std::process::id(),
                label
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_fake_card(
        drm_dir: &Path,
        card: &str,
        vendor: &str,
        driver: Option<&str>,
        boot_vga: Option<&str>,
        connectors: &[(&str, &str)],
    ) {
        let device_dir = drm_dir.join(card).join("device");
        fs::create_dir_all(&device_dir).unwrap();
        fs::write(device_dir.join("vendor"), format!("{vendor}\n")).unwrap();
        if let Some(vga) = boot_vga {
            fs::write(device_dir.join("boot_vga"), format!("{vga}\n")).unwrap();
        }
        #[cfg(unix)]
        if let Some(driver_name) = driver {
            let fake_target = PathBuf::from("../../../../bus/pci/drivers").join(driver_name);
            std::os::unix::fs::symlink(fake_target, device_dir.join("driver")).unwrap();
        }
        #[cfg(not(unix))]
        let _ = driver;

        for (connector, status) in connectors {
            let conn_dir = drm_dir.join(format!("{card}-{connector}"));
            fs::create_dir_all(&conn_dir).unwrap();
            fs::write(conn_dir.join("status"), format!("{status}\n")).unwrap();
        }
    }

    #[test]
    fn non_nvidia_keeps_dmabuf_enabled() {
        let intel = [DrmCard {
            is_nvidia: false,
            boot_vga: true,
            has_connected_display: true,
        }];
        assert!(!should_disable_dmabuf(DEFAULT_ENV, false, &intel));
        assert!(!should_disable_dmabuf(DEFAULT_ENV, false, &[]));
    }

    #[test]
    fn pure_nvidia_desktop_disables_dmabuf() {
        let nvidia = [DrmCard {
            is_nvidia: true,
            boot_vga: true,
            has_connected_display: true,
        }];
        assert!(should_disable_dmabuf(DEFAULT_ENV, true, &nvidia));
        // Unreadable / empty sysfs with NVIDIA kernel module stays conservative.
        assert!(should_disable_dmabuf(DEFAULT_ENV, true, &[]));
    }

    #[test]
    fn hybrid_laptop_with_idle_nvidia_keeps_dmabuf_enabled() {
        // Intel/AMD iGPU is primary boot_vga, NVIDIA dGPU has no connected displays.
        let hybrid = [
            DrmCard {
                is_nvidia: false,
                boot_vga: true,
                has_connected_display: true,
            },
            DrmCard {
                is_nvidia: true,
                boot_vga: false,
                has_connected_display: false,
            },
        ];
        assert!(!should_disable_dmabuf(DEFAULT_ENV, true, &hybrid));

        // Card ordering can shuffle across boots (NVIDIA as card0, iGPU as card1).
        let shuffled = [hybrid[1], hybrid[0]];
        assert!(!should_disable_dmabuf(DEFAULT_ENV, true, &shuffled));
    }

    #[test]
    fn hybrid_laptop_with_nvidia_offload_disables_dmabuf() {
        let hybrid = [
            DrmCard {
                is_nvidia: false,
                boot_vga: true,
                has_connected_display: true,
            },
            DrmCard {
                is_nvidia: true,
                boot_vga: false,
                has_connected_display: false,
            },
        ];
        let offload_env = RendererEnv {
            nvidia_offload_requested: true,
            ..DEFAULT_ENV
        };
        assert!(should_disable_dmabuf(offload_env, true, &hybrid));
    }

    #[test]
    fn hybrid_or_desktop_with_display_on_nvidia_disables_dmabuf() {
        // External monitor plugged into NVIDIA HDMI/DP port while iGPU is still boot_vga.
        let external_on_nvidia = [
            DrmCard {
                is_nvidia: false,
                boot_vga: true,
                has_connected_display: true,
            },
            DrmCard {
                is_nvidia: true,
                boot_vga: false,
                has_connected_display: true,
            },
        ];
        assert!(should_disable_dmabuf(DEFAULT_ENV, true, &external_on_nvidia));

        // NVIDIA set as boot_vga alongside an unused iGPU.
        let nvidia_boot = [
            DrmCard {
                is_nvidia: false,
                boot_vga: false,
                has_connected_display: false,
            },
            DrmCard {
                is_nvidia: true,
                boot_vga: true,
                has_connected_display: false,
            },
        ];
        assert!(should_disable_dmabuf(DEFAULT_ENV, true, &nvidia_boot));

        // nvidia-drm.modeset=0: NVIDIA module loaded but invisible in /sys/class/drm.
        let igpu_only_visible = [DrmCard {
            is_nvidia: false,
            boot_vga: true,
            has_connected_display: true,
        }];
        assert!(should_disable_dmabuf(DEFAULT_ENV, true, &igpu_only_visible));
    }

    #[test]
    fn explicit_user_overrides_always_stand() {
        let nvidia = [DrmCard {
            is_nvidia: true,
            boot_vga: true,
            has_connected_display: true,
        }];
        let dmabuf_override = RendererEnv {
            user_set_dmabuf: true,
            ..DEFAULT_ENV
        };
        let compositing_override = RendererEnv {
            user_set_compositing: true,
            ..DEFAULT_ENV
        };
        let both_with_offload = RendererEnv {
            user_set_dmabuf: true,
            user_set_compositing: true,
            nvidia_offload_requested: true,
        };
        assert!(!should_disable_dmabuf(dmabuf_override, true, &nvidia));
        assert!(!should_disable_dmabuf(compositing_override, true, &nvidia));
        assert!(!should_disable_dmabuf(both_with_offload, true, &nvidia));
    }

    #[test]
    fn nvidia_offload_env_detection() {
        assert!(!is_nvidia_offload_env(None, None, None, None, None));
        assert!(!is_nvidia_offload_env(
            Some("0"),
            Some("mesa"),
            Some("dri"),
            Some("non_NVIDIA_only"),
            Some("0")
        ));
        assert!(!is_nvidia_offload_env(
            Some("false"),
            Some(""),
            Some(""),
            None,
            Some("")
        ));

        assert!(is_nvidia_offload_env(Some("1"), None, None, None, None));
        assert!(is_nvidia_offload_env(Some("true"), None, None, None, None));
        assert!(is_nvidia_offload_env(None, Some("nvidia"), None, None, None));
        assert!(is_nvidia_offload_env(
            None,
            None,
            Some("nvidia-drm"),
            None,
            None
        ));
        assert!(is_nvidia_offload_env(
            None,
            None,
            None,
            Some("NVIDIA_only"),
            None
        ));
        assert!(is_nvidia_offload_env(None, None, None, None, Some("1")));
        assert!(is_nvidia_offload_env(
            None,
            None,
            None,
            None,
            Some("pci-0000_01_00_0")
        ));
    }

    #[test]
    fn software_renderer_env_flag_parsing() {
        assert!(!is_software_renderer_from_env(None, None));
        assert!(!is_software_renderer_from_env(Some("0"), None));
        assert!(!is_software_renderer_from_env(None, Some("0")));
        assert!(!is_software_renderer_from_env(Some("0"), Some("0")));
        assert!(!is_software_renderer_from_env(Some(""), Some("")));

        assert!(is_software_renderer_from_env(Some("1"), None));
        assert!(is_software_renderer_from_env(None, Some("1")));
        assert!(is_software_renderer_from_env(Some("1"), Some("0")));
        assert!(is_software_renderer_from_env(Some("0"), Some("1")));
        assert!(is_software_renderer_from_env(Some("1"), Some("1")));
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn non_linux_never_reports_software_renderer() {
        assert!(!is_software_renderer());
    }

    #[test]
    fn drm_card_name_matching() {
        assert!(is_drm_card_name("card0"));
        assert!(is_drm_card_name("card1"));
        assert!(is_drm_card_name("card12"));

        assert!(!is_drm_card_name("card"));
        assert!(!is_drm_card_name("card0-eDP-1"));
        assert!(!is_drm_card_name("card1-HDMI-A-1"));
        assert!(!is_drm_card_name("renderD128"));
        assert!(!is_drm_card_name("version"));
    }

    #[test]
    fn inspect_drm_cards_reads_hybrid_sysfs_tree() {
        let dir = TempDir::new("hybrid");
        write_fake_card(
            dir.path(),
            "card0",
            "0x8086",
            Some("i915"),
            Some("1"),
            &[("eDP-1", "connected"), ("HDMI-A-1", "disconnected")],
        );
        write_fake_card(
            dir.path(),
            "card1",
            "0x10de",
            Some("nvidia"),
            Some("0"),
            &[("DP-1", "disconnected")],
        );
        fs::create_dir_all(dir.path().join("renderD128")).unwrap();
        fs::write(dir.path().join("version"), "drm 1.1.0\n").unwrap();

        let cards = inspect_drm_cards(dir.path());
        assert_eq!(
            cards,
            vec![
                DrmCard {
                    is_nvidia: false,
                    boot_vga: true,
                    has_connected_display: true,
                },
                DrmCard {
                    is_nvidia: true,
                    boot_vga: false,
                    has_connected_display: false,
                },
            ]
        );
        assert!(!should_disable_dmabuf(DEFAULT_ENV, true, &cards));
    }

    #[test]
    fn inspect_drm_cards_detects_nvidia_external_monitor_and_vendor_fallback() {
        let dir = TempDir::new("nvidia-external");
        write_fake_card(
            dir.path(),
            "card0",
            "0x1002",
            None,
            Some("1"),
            &[("eDP-1", "connected")],
        );
        // No driver symlink — falls back to PCI vendor 0x10de.
        write_fake_card(
            dir.path(),
            "card1",
            "0x10de",
            None,
            Some("0"),
            &[("HDMI-A-1", "connected")],
        );

        let cards = inspect_drm_cards(dir.path());
        assert_eq!(cards.len(), 2);
        assert!(!cards[0].is_nvidia && cards[0].boot_vga && cards[0].has_connected_display);
        assert!(cards[1].is_nvidia && !cards[1].boot_vga && cards[1].has_connected_display);
        assert!(should_disable_dmabuf(DEFAULT_ENV, true, &cards));
    }

    #[cfg(unix)]
    #[test]
    fn nouveau_driver_symlink_is_not_treated_as_proprietary_nvidia() {
        let dir = TempDir::new("nouveau");
        write_fake_card(
            dir.path(),
            "card0",
            "0x10de",
            Some("nouveau"),
            Some("1"),
            &[("DP-1", "connected")],
        );

        let cards = inspect_drm_cards(dir.path());
        assert_eq!(
            cards,
            vec![DrmCard {
                is_nvidia: false,
                boot_vga: true,
                has_connected_display: true,
            }]
        );
    }

    #[test]
    fn inspect_drm_cards_handles_missing_directory() {
        let dir = TempDir::new("missing");
        let missing = dir.path().join("does-not-exist");
        assert!(inspect_drm_cards(&missing).is_empty());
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

    #[cfg(target_os = "linux")]
    #[test]
    fn the_version_of_this_webkit_can_be_read() {
        let version = tauri::webview_version().unwrap();
        let numbers = version.split('.').map(|part| part.parse::<u32>().unwrap());
        assert_eq!(numbers.count(), 3, "{version}");
    }
}
