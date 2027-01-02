//! When the window paints on Linux.
//!
//! GTK 3 asks the desktop for the pace only when it draws without OpenGL. WebKitGTK makes it draw
//! with OpenGL, and then GTK paints every 16.667 ms, whatever the screen does:
//!
//! - On a screen with 75 Hz that is 60 pictures for 75 places. Every fourth one stays twice as
//!   long, which looks like stutter in everything that moves.
//! - A window on another workspace paints at full speed for nobody.
//!
//! This file tells GTK the refresh rate, and on Wayland it lets a window that nobody sees rest.

use std::time::{Duration, Instant};

#[cfg(target_os = "linux")]
use std::{
    cell::Cell,
    ffi::{c_int, c_void},
    ptr,
    rc::Rc,
};

#[cfg(target_os = "linux")]
use gtk::{
    gdk,
    glib::{self, translate::ToGlibPtr},
    prelude::*,
};
#[cfg(target_os = "linux")]
use tauri::WebviewWindow;

/// How long the desktop may take to show a picture before the window counts as hidden. Desktops
/// that show nothing of a window do not answer until it is visible again.
#[cfg(target_os = "linux")]
const HIDDEN_AFTER: Duration = Duration::from_secs(1);

/// How often to re-check the window's monitor refresh rate when painted, so Wayland's async
/// `wl_surface.enter` and cross-monitor drags between same-scale displays converge without
/// querying GDK on every frame.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const REFRESH_CHECK_INTERVAL: Duration = Duration::from_secs(1);

/// `struct _GdkFrameTimings` of GTK 3, which has a getter for the refresh interval and no setter.
/// The same in 3.24.33 and 3.24.52, and [`FrameTimings::agrees_with`] notices if yours differs.
#[repr(C)]
#[derive(Debug, Default)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
struct FrameTimings {
    ref_count: u32,
    frame_counter: i64,
    cookie: u64,
    frame_time: i64,
    smoothed_frame_time: i64,
    drawn_time: i64,
    presentation_time: i64,
    refresh_interval: i64,
    predicted_presentation_time: i64,
}

/// What GTK's own getters say about the same frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
struct Reported {
    frame_counter: i64,
    frame_time: i64,
    presentation_time: i64,
    refresh_interval: i64,
    predicted_presentation_time: i64,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
impl FrameTimings {
    /// Whether the fields are where this file expects them. The interval lies between two others
    /// that are compared here, so it cannot be anywhere else. `None` if GTK has not filled them in
    /// yet, as in the first frame, because zeros agree with zeros anywhere.
    fn agrees_with(&self, reported: Reported) -> Option<bool> {
        if reported.frame_time == 0 || reported.predicted_presentation_time == 0 {
            return None;
        }
        let read = Reported {
            frame_counter: self.frame_counter,
            frame_time: self.frame_time,
            presentation_time: self.presentation_time,
            refresh_interval: self.refresh_interval,
            predicted_presentation_time: self.predicted_presentation_time,
        };
        Some(read == reported)
    }
}

/// The time between two pictures in microseconds, from a rate in thousandths of a hertz. `None`
/// for a screen that does not tell its rate, or tells nonsense.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn interval_us(rate_mhz: i32) -> Option<i64> {
    (20_000..=1_000_000)
        .contains(&rate_mhz)
        .then(|| 1_000_000_000 / i64::from(rate_mhz))
}

/// Whether `keep_pace` should refresh the cached monitor interval now.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn should_refresh_interval(
    interval: Option<i64>,
    last_checked: Option<Instant>,
    now: Instant,
) -> bool {
    interval.is_none()
        || last_checked
            .is_none_or(|checked| now.saturating_duration_since(checked) >= REFRESH_CHECK_INTERVAL)
}

/// Makes the window paint as often as its screen shows pictures, and only while it is visible. The
/// window has to exist.
#[cfg(target_os = "linux")]
pub fn follow_the_screen(window: &WebviewWindow) {
    let _ = window.with_webview(|webview| {
        let view = webview.inner();
        // Every time the view is realized it gets a new clock.
        view.connect_realize(|view| Frames::follow(view.upcast_ref()));
        if view.is_realized() {
            Frames::follow(view.upcast_ref());
        }
    });
}

#[cfg(target_os = "linux")]
struct Frames {
    window: glib::WeakRef<gdk::Window>,
    interval: Cell<Option<i64>>,
    last_checked: Cell<Option<Instant>>,
    is_unknown_gtk: Cell<bool>,
    /// When the desktop was asked to tell that a picture is on the screen, until it does.
    asked: Cell<Option<Instant>>,
    is_resting: Cell<bool>,
}

#[cfg(target_os = "linux")]
impl Frames {
    fn follow(view: &gtk::Widget) {
        let (Some(clock), Some(window), Some(top)) =
            (view.frame_clock(), view.window(), view.toplevel())
        else {
            return;
        };
        let toplevel_window = window.toplevel();
        let initial_interval = screen_interval(&toplevel_window);
        let screen = toplevel_window.screen();
        let frames = Rc::new(Self {
            window: toplevel_window.downgrade(),
            interval: Cell::new(initial_interval),
            last_checked: Cell::new(Some(Instant::now())),
            is_unknown_gtk: Cell::new(false),
            asked: Cell::new(None),
            is_resting: Cell::new(false),
        });

        let this = Rc::clone(&frames);
        view.connect_draw(move |_, _| {
            // The desktop gets the question together with the picture that is drawn now.
            this.ask();
            glib::Propagation::Proceed
        });
        let this = Rc::clone(&frames);
        clock.connect_after_paint(move |clock| {
            this.keep_pace(clock);
            this.rest_if_hidden();
        });
        // Refresh the cached monitor refresh interval when the window moves/resizes or monitors change,
        // rather than calling `monitor_at_window` + `refresh_rate()` on every painted frame.
        let this = Rc::clone(&frames);
        top.connect_configure_event(move |_, _| {
            this.refresh_screen_interval();
            false
        });
        let this = Rc::clone(&frames);
        top.connect_screen_changed(move |_, _| this.refresh_screen_interval());
        let weak = Rc::downgrade(&frames);
        let monitors_handler = Cell::new(Some(screen.connect_monitors_changed(move |_| {
            if let Some(this) = weak.upgrade() {
                this.refresh_screen_interval();
            }
        })));
        let screen_weak = screen.downgrade();
        view.connect_destroy(move |_| {
            if let (Some(screen), Some(id)) = (screen_weak.upgrade(), monitors_handler.take()) {
                screen.disconnect(id);
            }
        });
        // A window that is closed to the tray takes the open question with it, so nobody would
        // answer it, and the window would come back asleep.
        let this = Rc::clone(&frames);
        top.connect_unmap(move |_| this.wake());
        top.connect_map(move |_| {
            frames.refresh_screen_interval();
            frames.wake();
        });
    }

    fn refresh_screen_interval(&self) {
        self.interval
            .set(self.window.upgrade().as_ref().and_then(screen_interval));
        self.last_checked.set(Some(Instant::now()));
    }

    /// Tells GTK the cached refresh rate after each painted frame.
    fn keep_pace(&self, clock: &gdk::FrameClock) {
        if self.is_unknown_gtk.get() {
            return;
        }
        if should_refresh_interval(self.interval.get(), self.last_checked.get(), Instant::now()) {
            self.refresh_screen_interval();
        }
        if let (Some(timings), Some(interval)) = (clock.current_timings(), self.interval.get()) {
            self.is_unknown_gtk
                .set(!set_refresh_interval(&timings, interval));
        }
    }

    /// Asks the desktop for a sign once the next picture is on the screen.
    fn ask(self: &Rc<Self>) {
        if self.asked.get().is_some() {
            return;
        }
        let Some(surface) = self.window.upgrade().as_ref().and_then(wayland_surface) else {
            return;
        };
        // SAFETY: GDK owns the surface and is alive with it. The new object belongs to this file
        // until `shown` destroys it, and `shown` also takes back the reference to `self`. GDK
        // reads the events of the desktop on the main thread, where all of this runs.
        unsafe {
            let callback = wl_proxy_marshal_constructor(
                surface,
                WL_SURFACE_FRAME,
                &raw const wl_callback_interface,
                ptr::null_mut::<c_void>(),
            );
            if callback.is_null() {
                return;
            }
            let data = Rc::into_raw(Rc::clone(self)).cast_mut().cast();
            wl_proxy_add_listener(callback, &raw const SHOWN, data);
        }
        self.asked.set(Some(Instant::now()));
    }

    fn rest_if_hidden(&self) {
        let is_hidden = self
            .asked
            .get()
            .is_some_and(|asked| asked.elapsed() > HIDDEN_AFTER);
        if !is_hidden || self.is_resting.get() {
            return;
        }
        if let Some(window) = self.window.upgrade() {
            self.is_resting.set(true);
            window.freeze_updates();
        }
    }

    fn wake(&self) {
        self.asked.set(None);
        if self.is_resting.replace(false) {
            if let Some(window) = self.window.upgrade() {
                window.thaw_updates();
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn wayland_surface(window: &gdk::Window) -> Option<*mut c_void> {
    if !window.display().backend().is_wayland() {
        return None;
    }
    let window: *mut gdk::ffi::GdkWindow = window.to_glib_none().0;
    // SAFETY: On Wayland every window is a `GdkWaylandWindow`.
    let surface = unsafe { gdk_wayland_sys::gdk_wayland_window_get_wl_surface(window.cast()) };
    (!surface.is_null()).then_some(surface)
}

/// The desktop showed a picture of the window.
#[cfg(target_os = "linux")]
unsafe extern "C" fn shown(data: *mut c_void, callback: *mut c_void, _time: u32) {
    // SAFETY: See `Frames::ask`. This event comes once.
    let frames = unsafe {
        wl_proxy_destroy(callback);
        Rc::from_raw(data.cast_const().cast::<Frames>())
    };
    frames.wake();
}

// The part of libwayland-client that `wl_surface_frame` and `wl_callback_add_listener` are made of,
// which exist only in C headers. GDK is linked with the same library.

/// `WL_SURFACE_FRAME`
#[cfg(target_os = "linux")]
const WL_SURFACE_FRAME: u32 = 3;

/// `struct wl_callback_listener`
#[cfg(target_os = "linux")]
#[repr(C)]
struct CallbackListener {
    done: unsafe extern "C" fn(*mut c_void, *mut c_void, u32),
}

#[cfg(target_os = "linux")]
static SHOWN: CallbackListener = CallbackListener { done: shown };

#[cfg(target_os = "linux")]
#[repr(C)]
struct WlInterface {
    _private: [u8; 0],
}

#[cfg(target_os = "linux")]
#[link(name = "wayland-client")]
extern "C" {
    static wl_callback_interface: WlInterface;
    fn wl_proxy_marshal_constructor(
        proxy: *mut c_void,
        opcode: u32,
        interface: *const WlInterface,
        ...
    ) -> *mut c_void;
    fn wl_proxy_add_listener(
        proxy: *mut c_void,
        listener: *const CallbackListener,
        data: *mut c_void,
    ) -> c_int;
    fn wl_proxy_destroy(proxy: *mut c_void);
}

#[cfg(target_os = "linux")]
fn screen_interval(window: &gdk::Window) -> Option<i64> {
    let monitor = window.display().monitor_at_window(window)?;
    interval_us(monitor.refresh_rate())
}

/// Fills in the refresh interval if GTK does not know it. `false` if this is not the GTK that this
/// file knows, and then nothing was changed.
#[cfg(target_os = "linux")]
fn set_refresh_interval(timings: &gdk::FrameTimings, interval: i64) -> bool {
    use gdk::ffi;

    let timings: *mut ffi::GdkFrameTimings = timings.to_glib_none().0;
    // SAFETY: GTK keeps the timings of the current frame alive, and `timings` holds a reference.
    // This runs on the main thread, the only one that uses them. The struct is written only where
    // the getters prove the field to be.
    unsafe {
        let reported = Reported {
            frame_counter: ffi::gdk_frame_timings_get_frame_counter(timings),
            frame_time: ffi::gdk_frame_timings_get_frame_time(timings),
            presentation_time: ffi::gdk_frame_timings_get_presentation_time(timings),
            refresh_interval: ffi::gdk_frame_timings_get_refresh_interval(timings),
            predicted_presentation_time: ffi::gdk_frame_timings_get_predicted_presentation_time(
                timings,
            ),
        };
        if reported.refresh_interval != 0 {
            return true;
        }
        let fields = timings.cast::<FrameTimings>();
        match (*fields).agrees_with(reported) {
            Some(true) => (*fields).refresh_interval = interval,
            Some(false) => return false,
            None => return true,
        }
        ffi::gdk_frame_timings_get_refresh_interval(timings) == interval
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPORTED: Reported = Reported {
        frame_counter: 7,
        frame_time: 1_000_000,
        presentation_time: 0,
        refresh_interval: 0,
        predicted_presentation_time: 1_025_000,
    };

    fn timings() -> FrameTimings {
        FrameTimings {
            ref_count: 2,
            frame_counter: 7,
            cookie: 1,
            frame_time: 1_000_000,
            smoothed_frame_time: 1_000_000,
            predicted_presentation_time: 1_025_000,
            ..FrameTimings::default()
        }
    }

    #[test]
    fn interval_follows_the_refresh_rate() {
        assert_eq!(interval_us(59_717), Some(16_745));
        assert_eq!(interval_us(74_973), Some(13_338));
        assert_eq!(interval_us(144_000), Some(6_944));
    }

    #[test]
    fn a_screen_without_a_sensible_rate_changes_nothing() {
        for rate in [i32::MIN, -1, 0, 60, 19_999, 1_000_001, i32::MAX] {
            assert_eq!(interval_us(rate), None, "{rate}");
        }
    }

    #[test]
    fn known_layout_is_recognized() {
        assert_eq!(timings().agrees_with(REPORTED), Some(true));
    }

    #[test]
    fn other_layouts_are_left_alone() {
        let moved = FrameTimings {
            refresh_interval: 1_025_000,
            predicted_presentation_time: 0,
            ..timings()
        };
        assert_eq!(moved.agrees_with(REPORTED), Some(false));
    }

    #[test]
    fn a_frame_without_times_proves_nothing() {
        let first = Reported {
            predicted_presentation_time: 0,
            ..REPORTED
        };
        assert_eq!(timings().agrees_with(first), None);
        let empty = Reported {
            frame_counter: 0,
            frame_time: 0,
            ..first
        };
        assert_eq!(FrameTimings::default().agrees_with(empty), None);
    }

    #[test]
    fn fields_are_where_gtk_has_them() {
        assert_eq!(std::mem::offset_of!(FrameTimings, frame_counter), 8);
        assert_eq!(std::mem::offset_of!(FrameTimings, refresh_interval), 56);
        assert_eq!(
            std::mem::offset_of!(FrameTimings, predicted_presentation_time),
            64
        );
    }

    #[test]
    fn refresh_check_reprobes_when_missing_or_after_interval() {
        let start = Instant::now();
        // Missing interval (e.g. before Wayland wl_surface.enter) always re-checks.
        assert!(should_refresh_interval(None, Some(start), start));
        // Missing timestamp always re-checks.
        assert!(should_refresh_interval(Some(16_666), None, start));
        // Within 1s window skips per-frame monitor lookup.
        assert!(!should_refresh_interval(
            Some(16_666),
            Some(start),
            start + Duration::from_millis(500),
        ));
        // At >=1s re-checks so cross-monitor Wayland drags converge.
        assert!(should_refresh_interval(
            Some(16_666),
            Some(start),
            start + REFRESH_CHECK_INTERVAL,
        ));
    }
}
