//! The fullscreen player on macOS, in the window of the app.
//!
//! When a page asks for fullscreen, WebKit moves it to a second window, and the first one stays
//! behind with nothing in it but "Click to Exit Full Screen". So the page gets its fullscreen from
//! here: `fullscreen.js` takes the place of WebKit's functions, and what they do is to make the
//! window of the app fullscreen. The page does not notice, which is why this also works with the
//! page of a bside on a server that is older than the app.

use std::ptr::NonNull;
use std::sync::{Mutex, PoisonError};

use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2_app_kit::{
    NSWindowDidExitFullScreenNotification, NSWindowWillExitFullScreenNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSNotificationName};
use tauri::{Manager, State, Webview, WebviewWindow, Window};

pub const PAGE_SCRIPT: &str = include_str!("fullscreen.js");
const TELL_PAGE: &str = "window.__bsideLeftFullscreen?.()";

/// Whose fullscreen it is. One that the person chose themselves stays when the player goes.
#[derive(Debug, Default)]
struct Fullscreen {
    is_for_page: bool,
    /// The window has been told to leave fullscreen, but can only do so once it is there.
    is_leaving: bool,
    hides_afterwards: bool,
}

impl Fullscreen {
    /// The page wants to have the whole screen, or does not need it any longer. Says what the
    /// window has to do about it.
    fn asked_by_page(&mut self, on: bool, is_fullscreen: bool) -> Option<bool> {
        if on {
            if is_fullscreen && !self.is_leaving {
                return None;
            }
            self.is_for_page = true;
            self.is_leaving = false;
            return Some(true);
        }
        if !std::mem::take(&mut self.is_for_page) {
            return None;
        }
        self.is_leaving = is_fullscreen;
        Some(false)
    }

    fn will_leave(&mut self) {
        self.is_for_page = false;
        self.is_leaving = false;
    }
}

#[derive(Default)]
pub struct PageFullscreen(Mutex<Fullscreen>);

impl PageFullscreen {
    fn with<T>(&self, change: impl FnOnce(&mut Fullscreen) -> T) -> T {
        change(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

/// The only thing of the app that a page can call.
#[tauri::command]
pub fn page_fullscreen(
    window: WebviewWindow,
    state: State<PageFullscreen>,
    on: bool,
) -> tauri::Result<()> {
    let is_fullscreen = window.is_fullscreen()?;
    match state.with(|it| it.asked_by_page(on, is_fullscreen)) {
        Some(on) => window.set_fullscreen(on),
        None => Ok(()),
    }
}

/// Another page has come, by a link or a reload, and the player that was open is gone.
pub fn page_is_new(window: &WebviewWindow) {
    if let Err(err) = page_fullscreen(window.clone(), window.state(), false) {
        eprintln!("[warn] The window stays fullscreen: {err}");
    }
}

/// Puts the window away. One in fullscreen has to leave that first, or it leaves a black screen.
pub fn hide(window: &Window) {
    if window.is_fullscreen().unwrap_or(false) {
        window
            .state::<PageFullscreen>()
            .with(|it| it.hides_afterwards = true);
        let _ = window.set_fullscreen(false);
    } else {
        let _ = window.hide();
    }
}

/// Follows the window out of fullscreen, whoever sent it there and back.
pub fn follow(window: &WebviewWindow) -> tauri::Result<()> {
    let leaving = window.clone();
    observe(
        window,
        unsafe { NSWindowWillExitFullScreenNotification },
        move || {
            leaving
                .state::<PageFullscreen>()
                .with(Fullscreen::will_leave);
            let _ = leaving.eval(TELL_PAGE);
        },
    )?;
    let left = window.clone();
    observe(
        window,
        unsafe { NSWindowDidExitFullScreenNotification },
        move || {
            // tao gives the keyboard to the empty view behind the page here, and Space or a
            // shortcut would do nothing until somebody clicks.
            let page: &Webview = left.as_ref();
            let _ = page.set_focus();
            if left
                .state::<PageFullscreen>()
                .with(|it| std::mem::take(&mut it.hides_afterwards))
            {
                let _ = left.hide();
            }
        },
    )
}

/// Calls `then` on the main thread whenever this happens to the window, for as long as it exists.
fn observe(
    window: &WebviewWindow,
    name: &NSNotificationName,
    then: impl Fn() + 'static,
) -> tauri::Result<()> {
    let ns_window = window.ns_window()?.cast::<AnyObject>();
    let block = RcBlock::new(move |_: NonNull<NSNotification>| then());
    // SAFETY: the window is alive, as `window` still has it. Without a queue the block runs on the
    // thread that posts, and AppKit posts these on the main thread, the only one the block is for.
    unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(name),
            ns_window.as_ref(),
            None,
            &block,
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_player_takes_the_window_along_and_brings_it_back() {
        let mut it = Fullscreen::default();
        assert_eq!(it.asked_by_page(true, false), Some(true));
        assert_eq!(it.asked_by_page(false, true), Some(false));
        it.will_leave();
        assert_eq!(it.asked_by_page(false, false), None);
    }

    #[test]
    fn a_window_that_was_fullscreen_before_stays_so() {
        let mut it = Fullscreen::default();
        assert_eq!(it.asked_by_page(true, true), None);
        assert_eq!(it.asked_by_page(false, true), None);
    }

    #[test]
    fn leaving_with_the_green_button_leaves_nothing_to_do_for_the_page() {
        let mut it = Fullscreen::default();
        it.asked_by_page(true, false);
        it.will_leave();
        assert_eq!(it.asked_by_page(false, false), None);
        // The person makes it fullscreen again, and that one is theirs.
        assert_eq!(it.asked_by_page(false, true), None);
    }

    #[test]
    fn a_player_that_opens_again_while_the_window_still_leaves_gets_it_back() {
        let mut it = Fullscreen::default();
        it.asked_by_page(true, false);
        // Closed during the animation, so the window counts as fullscreen for a moment longer.
        assert_eq!(it.asked_by_page(false, true), Some(false));
        assert_eq!(it.asked_by_page(true, true), Some(true));
        assert_eq!(it.asked_by_page(false, true), Some(false));
    }
}
