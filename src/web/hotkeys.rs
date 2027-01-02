//! System-wide keyboard shortcuts for the desktop app.
//!
//! Server-only and browser builds have no [`Hotkeys`] instance and report `available: false`.
//! In the desktop app, `src-tauri` supplies a [`GlobalShortcutBackend`] backed by
//! `tauri-plugin-global-shortcut`.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::db::Database;

/// `app_settings` key holding [`HotkeyBindings`].
const SETTINGS_KEY: &str = "global_hotkeys";

/// Every action that can be triggered by a system-wide shortcut.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HotkeyAction {
    PlayPause,
    NextTrack,
    PreviousTrack,
    ToggleLike,
    ListenAlong,
    ToggleWindow,
    ToggleMini,
}

impl HotkeyAction {
    pub const ALL: [Self; 7] = [
        Self::PlayPause,
        Self::NextTrack,
        Self::PreviousTrack,
        Self::ToggleLike,
        Self::ListenAlong,
        Self::ToggleWindow,
        Self::ToggleMini,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::PlayPause => "Play / Pause",
            Self::NextTrack => "Next track",
            Self::PreviousTrack => "Previous track",
            Self::ToggleLike => "Like / Unlike current song",
            Self::ListenAlong => "Quick Listen along",
            Self::ToggleWindow => "Show / Hide bside",
            Self::ToggleMini => "Mini player",
        }
    }
}

/// Persisted shortcut strings per action. Empty (`None`) by default so bside never grabs keys
/// until the person asks for it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct HotkeyBindings {
    pub play_pause: Option<String>,
    pub next_track: Option<String>,
    pub previous_track: Option<String>,
    pub toggle_like: Option<String>,
    pub listen_along: Option<String>,
    pub toggle_window: Option<String>,
    pub toggle_mini: Option<String>,
}

impl HotkeyBindings {
    pub fn get(&self, action: HotkeyAction) -> Option<&str> {
        match action {
            HotkeyAction::PlayPause => self.play_pause.as_deref(),
            HotkeyAction::NextTrack => self.next_track.as_deref(),
            HotkeyAction::PreviousTrack => self.previous_track.as_deref(),
            HotkeyAction::ToggleLike => self.toggle_like.as_deref(),
            HotkeyAction::ListenAlong => self.listen_along.as_deref(),
            HotkeyAction::ToggleWindow => self.toggle_window.as_deref(),
            HotkeyAction::ToggleMini => self.toggle_mini.as_deref(),
        }
    }

    pub fn set(&mut self, action: HotkeyAction, value: Option<String>) {
        let slot = match action {
            HotkeyAction::PlayPause => &mut self.play_pause,
            HotkeyAction::NextTrack => &mut self.next_track,
            HotkeyAction::PreviousTrack => &mut self.previous_track,
            HotkeyAction::ToggleLike => &mut self.toggle_like,
            HotkeyAction::ListenAlong => &mut self.listen_along,
            HotkeyAction::ToggleWindow => &mut self.toggle_window,
            HotkeyAction::ToggleMini => &mut self.toggle_mini,
        };
        *slot = value;
    }

    pub fn iter(&self) -> impl Iterator<Item = (HotkeyAction, &str)> {
        HotkeyAction::ALL
            .into_iter()
            .filter_map(|action| self.get(action).map(|shortcut| (action, shortcut)))
    }
}

/// What the desktop shell answers about global shortcuts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct HotkeysStatus {
    /// `true` only in the desktop app.
    pub available: bool,
    /// `"macos"`, `"windows"`, `"linux"`, or `"unknown"`.
    pub platform: &'static str,
    /// Optional OS/session note (e.g. Wayland compositor restrictions).
    pub platform_note: Option<String>,
    pub bindings: HotkeyBindings,
    /// Per-action registration errors returned by the OS.
    pub errors: BTreeMap<HotkeyAction, String>,
}

impl HotkeysStatus {
    pub fn unavailable() -> Self {
        Self {
            available: false,
            platform: "unknown",
            platform_note: None,
            bindings: HotkeyBindings::default(),
            errors: BTreeMap::new(),
        }
    }
}

/// Validation or persistence error while updating [`HotkeyBindings`].
#[derive(Debug)]
pub enum HotkeyError {
    Invalid {
        action: HotkeyAction,
        message: String,
    },
    Conflict {
        action: HotkeyAction,
        other: HotkeyAction,
        shortcut: String,
    },
    Storage(anyhow::Error),
}

impl std::fmt::Display for HotkeyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid { message, .. } => f.write_str(message),
            Self::Conflict { other, shortcut, .. } => {
                write!(f, "{shortcut} is already used by {}.", other.label())
            }
            Self::Storage(err) => write!(f, "{err:#}"),
        }
    }
}

/// OS shortcut registration implemented by `src-tauri` using `tauri-plugin-global-shortcut`.
pub trait GlobalShortcutBackend: Send + Sync {
    /// Replaces all registered global shortcuts with `bindings`.
    /// Returns any per-action registration failures from the OS.
    fn apply(&self, bindings: &HotkeyBindings) -> BTreeMap<HotkeyAction, String>;

    /// Temporarily unregisters all shortcuts while the user is recording a new one.
    fn suspend(&self);

    fn platform(&self) -> &'static str;

    fn platform_note(&self) -> Option<String> {
        None
    }
}

struct State {
    bindings: HotkeyBindings,
    errors: BTreeMap<HotkeyAction, String>,
    suspended: bool,
}

pub struct Hotkeys {
    db_path: PathBuf,
    backend: Box<dyn GlobalShortcutBackend>,
    state: Mutex<State>,
}

impl Hotkeys {
    /// Loads saved bindings from SQLite and registers them with the OS.
    pub fn load(db_path: PathBuf, backend: Box<dyn GlobalShortcutBackend>) -> Self {
        let bindings = load_bindings(&db_path).unwrap_or_default();
        Self::from_bindings(db_path, backend, bindings)
    }

    /// Loads saved bindings from an already-opened database handle and registers them with the OS.
    pub fn load_from_db(
        db: &Database,
        db_path: PathBuf,
        backend: Box<dyn GlobalShortcutBackend>,
    ) -> Self {
        let bindings = load_bindings_from_db(db).unwrap_or_default();
        Self::from_bindings(db_path, backend, bindings)
    }

    fn from_bindings(
        db_path: PathBuf,
        backend: Box<dyn GlobalShortcutBackend>,
        bindings: HotkeyBindings,
    ) -> Self {
        let errors = backend.apply(&bindings);
        Self {
            db_path,
            backend,
            state: Mutex::new(State {
                bindings,
                errors,
                suspended: false,
            }),
        }
    }

    pub fn status(&self) -> HotkeysStatus {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        self.status_from(&guard)
    }

    /// Validates, normalizes, saves, and re-registers all shortcuts.
    pub fn update(&self, raw: HotkeyBindings) -> std::result::Result<HotkeysStatus, HotkeyError> {
        let normalized = validate_and_normalize(raw)?;
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        save_bindings(&self.db_path, &normalized).map_err(HotkeyError::Storage)?;
        let errors = self.backend.apply(&normalized);
        guard.bindings = normalized;
        guard.errors = errors;
        guard.suspended = false;
        Ok(self.status_from(&guard))
    }

    /// Temporarily pauses OS shortcut handling while a keycap recorder is active in Settings.
    pub fn set_recording(&self, active: bool) -> HotkeysStatus {
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if active && !guard.suspended {
            self.backend.suspend();
            guard.suspended = true;
        } else if !active && guard.suspended {
            guard.errors = self.backend.apply(&guard.bindings);
            guard.suspended = false;
        }
        self.status_from(&guard)
    }

    fn status_from(&self, state: &State) -> HotkeysStatus {
        HotkeysStatus {
            available: true,
            platform: self.backend.platform(),
            platform_note: self.backend.platform_note(),
            bindings: state.bindings.clone(),
            errors: state.errors.clone(),
        }
    }
}

fn load_bindings(db_path: &std::path::Path) -> Result<HotkeyBindings> {
    let db = Database::open(db_path)?;
    load_bindings_from_db(&db)
}

fn load_bindings_from_db(db: &Database) -> Result<HotkeyBindings> {
    let stored: Option<HotkeyBindings> = db
        .get_setting_json(SETTINGS_KEY)
        .context("Failed to read global shortcuts")?;
    let mut bindings = stored.unwrap_or_default();
    // Clean up any empty strings saved by older or manual edits.
    for action in HotkeyAction::ALL {
        let cleaned = bindings
            .get(action)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        bindings.set(action, cleaned);
    }
    Ok(bindings)
}

fn save_bindings(db_path: &std::path::Path, bindings: &HotkeyBindings) -> Result<()> {
    Database::open(db_path)?
        .set_setting_json(SETTINGS_KEY, bindings)
        .context("Failed to save global shortcuts")
}

/// Validates and normalizes all configured shortcuts, rejecting invalid keys or duplicates.
pub fn validate_and_normalize(raw: HotkeyBindings) -> std::result::Result<HotkeyBindings, HotkeyError> {
    let mut normalized = HotkeyBindings::default();
    let mut seen: HashMap<String, HotkeyAction> = HashMap::new();

    for action in HotkeyAction::ALL {
        let Some(input) = raw.get(action).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let canonical = normalize_shortcut(input).map_err(|message| HotkeyError::Invalid {
            action,
            message,
        })?;
        let key = canonical.to_ascii_lowercase();
        if let Some(&other) = seen.get(&key) {
            return Err(HotkeyError::Conflict {
                action,
                other,
                shortcut: canonical,
            });
        }
        seen.insert(key, action);
        normalized.set(action, Some(canonical));
    }

    Ok(normalized)
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Modifier {
    CmdOrCtrl,
    Super,
    Ctrl,
    Alt,
    AltGr,
    Shift,
}

impl Modifier {
    fn parse(token: &str) -> Option<Self> {
        match token.to_ascii_lowercase().as_str() {
            "cmdorctrl" | "commandorcontrol" => Some(Self::CmdOrCtrl),
            "super" | "meta" | "cmd" | "command" => Some(Self::Super),
            "ctrl" | "control" => Some(Self::Ctrl),
            "alt" | "option" => Some(Self::Alt),
            "altgr" => Some(Self::AltGr),
            "shift" => Some(Self::Shift),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::CmdOrCtrl => "CmdOrCtrl",
            Self::Super => "Super",
            Self::Ctrl => "Ctrl",
            Self::Alt => "Alt",
            Self::AltGr => "AltGr",
            Self::Shift => "Shift",
        }
    }
}

/// Normalizes a shortcut string into a canonical form accepted by `tauri-plugin-global-shortcut`.
pub fn normalize_shortcut(input: &str) -> std::result::Result<String, String> {
    let parts: Vec<&str> = input
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        return Err("Shortcut cannot be empty.".to_string());
    }

    let mut modifiers: Vec<Modifier> = Vec::new();
    let mut main_key: Option<String> = None;

    for part in parts {
        if let Some(modifier) = Modifier::parse(part) {
            if !modifiers.contains(&modifier) {
                modifiers.push(modifier);
            }
        } else if main_key.is_some() {
            return Err("Use only one main key per shortcut.".to_string());
        } else {
            let key = normalize_key(part)?;
            main_key = Some(key);
        }
    }

    let key = main_key.ok_or_else(|| "Include a main key, not just modifiers.".to_string())?;
    if modifiers.is_empty() && !allowed_without_modifier(&key) {
        return Err("Include a modifier key (like Ctrl, Alt, or Cmd).".to_string());
    }

    modifiers.sort();
    let mut tokens: Vec<&str> = modifiers.into_iter().map(Modifier::as_str).collect();
    tokens.push(&key);
    Ok(tokens.join("+"))
}

fn allowed_without_modifier(key: &str) -> bool {
    if matches!(
        key,
        "MediaPlayPause"
            | "MediaTrackNext"
            | "MediaTrackPrevious"
            | "MediaStop"
            | "AudioVolumeUp"
            | "AudioVolumeDown"
            | "AudioVolumeMute"
    ) {
        return true;
    }
    if let Some(rest) = key.strip_prefix('F')
        && let Ok(num) = rest.parse::<u8>()
        && (1..=24).contains(&num)
    {
        return true;
    }
    false
}

fn normalize_key(raw: &str) -> std::result::Result<String, String> {
    let lower = raw.to_ascii_lowercase();
    if raw.len() == 1 {
        let ch = raw.chars().next().unwrap();
        if ch.is_ascii_alphabetic() {
            return Ok(ch.to_ascii_uppercase().to_string());
        }
        if ch.is_ascii_digit() {
            return Ok(ch.to_string());
        }
    }
    if let Some(letter) = lower.strip_prefix("key")
        && letter.len() == 1
        && letter.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
    {
        return Ok(letter.to_ascii_uppercase());
    }
    if let Some(digit) = lower.strip_prefix("digit")
        && digit.len() == 1
        && digit.chars().next().is_some_and(|c| c.is_ascii_digit())
    {
        return Ok(digit.to_string());
    }
    if let Some(rest) = lower.strip_prefix('f')
        && let Ok(num) = rest.parse::<u8>()
        && (1..=24).contains(&num)
    {
        return Ok(format!("F{num}"));
    }

    let named = match lower.as_str() {
        "space" | " " => "Space",
        "enter" | "return" => "Enter",
        "tab" => "Tab",
        "backspace" => "Backspace",
        "delete" | "del" => "Delete",
        "insert" | "ins" => "Insert",
        "home" => "Home",
        "end" => "End",
        "pageup" | "pgup" => "PageUp",
        "pagedown" | "pgdn" => "PageDown",
        "up" | "arrowup" => "ArrowUp",
        "down" | "arrowdown" => "ArrowDown",
        "left" | "arrowleft" => "ArrowLeft",
        "right" | "arrowright" => "ArrowRight",
        "minus" | "-" => "Minus",
        "equal" | "=" => "Equal",
        "bracketleft" | "[" => "BracketLeft",
        "bracketright" | "]" => "BracketRight",
        "backslash" | "\\" => "Backslash",
        "semicolon" | ";" => "Semicolon",
        "quote" | "'" => "Quote",
        "comma" | "," => "Comma",
        "period" | "." => "Period",
        "slash" | "/" => "Slash",
        "backquote" | "`" => "Backquote",
        "mediaplaypause" => "MediaPlayPause",
        "mediatracknext" => "MediaTrackNext",
        "mediatrackprevious" => "MediaTrackPrevious",
        "mediastop" => "MediaStop",
        "audiovolumeup" => "AudioVolumeUp",
        "audiovolumedown" => "AudioVolumeDown",
        "audiovolumemute" => "AudioVolumeMute",
        _ => return Err(format!("Unsupported key: {raw}")),
    };
    Ok(named.to_string())
}

#[cfg(test)]
pub(super) mod fake {
    use super::*;
    use std::sync::{Arc, MutexGuard};

    #[derive(Clone, Default)]
    pub(in crate::web) struct FakeBackend(Arc<Mutex<FakeState>>);

    #[derive(Default)]
    pub(in crate::web) struct FakeState {
        pub registered: HotkeyBindings,
        pub suspended: bool,
        pub failing: BTreeMap<HotkeyAction, String>,
        pub platform_note: Option<String>,
    }

    impl FakeBackend {
        pub fn get(&self) -> MutexGuard<'_, FakeState> {
            self.0.lock().unwrap()
        }
    }

    impl GlobalShortcutBackend for FakeBackend {
        fn apply(&self, bindings: &HotkeyBindings) -> BTreeMap<HotkeyAction, String> {
            let mut state = self.get();
            state.suspended = false;
            state.registered = bindings.clone();
            let mut errors = BTreeMap::new();
            for (action, _) in bindings.iter() {
                if let Some(msg) = state.failing.get(&action) {
                    errors.insert(action, msg.clone());
                }
            }
            errors
        }

        fn suspend(&self) {
            let mut state = self.get();
            state.suspended = true;
            state.registered = HotkeyBindings::default();
        }

        fn platform(&self) -> &'static str {
            "macos"
        }

        fn platform_note(&self) -> Option<String> {
            self.get().platform_note.clone()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeBackend;
    use super::*;
    use crate::web::tests::make_temp_db_path;

    #[test]
    fn normalizes_shortcuts_and_rejects_invalid_ones() {
        assert_eq!(
            normalize_shortcut("shift + cmd + keyl").unwrap(),
            "Super+Shift+L"
        );
        assert_eq!(
            normalize_shortcut("CommandOrControl+Alt+Right").unwrap(),
            "CmdOrCtrl+Alt+ArrowRight"
        );
        assert_eq!(normalize_shortcut("f13").unwrap(), "F13");
        assert_eq!(
            normalize_shortcut("MediaPlayPause").unwrap(),
            "MediaPlayPause"
        );

        assert!(normalize_shortcut("").is_err());
        assert!(normalize_shortcut("Ctrl+Shift").is_err());
        assert!(normalize_shortcut("A").is_err());
        assert!(normalize_shortcut("Space").is_err());
        assert!(normalize_shortcut("Ctrl+A+B").is_err());
    }

    #[test]
    fn rejects_duplicate_bindings_across_actions() {
        let bindings = HotkeyBindings {
            play_pause: Some("cmd+shift+p".to_string()),
            toggle_like: Some("Shift+Super+KeyP".to_string()),
            ..Default::default()
        };
        let err = validate_and_normalize(bindings).unwrap_err();
        assert!(matches!(
            err,
            HotkeyError::Conflict {
                action: HotkeyAction::ToggleLike,
                other: HotkeyAction::PlayPause,
                ..
            }
        ));
    }

    #[test]
    fn persists_bindings_and_surfaces_os_errors_per_action() {
        let db_path = make_temp_db_path("hotkeys-persist");
        let backend = FakeBackend::default();
        backend
            .get()
            .failing
            .insert(HotkeyAction::PlayPause, "Already in use".to_string());

        let hotkeys = Hotkeys::load(db_path.clone(), Box::new(backend.clone()));
        assert_eq!(hotkeys.status().bindings, HotkeyBindings::default());

        let status = hotkeys
            .update(HotkeyBindings {
                play_pause: Some("Super+Shift+P".to_string()),
                toggle_like: Some("Super+Shift+L".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(status.bindings.play_pause.as_deref(), Some("Super+Shift+P"));
        assert_eq!(status.bindings.toggle_like.as_deref(), Some("Super+Shift+L"));
        assert_eq!(
            status.errors.get(&HotkeyAction::PlayPause).map(String::as_str),
            Some("Already in use")
        );
        assert!(!status.errors.contains_key(&HotkeyAction::ToggleLike));

        // Reloading from SQLite restores bindings and re-applies them.
        let reloaded = Hotkeys::load(db_path, Box::new(backend.clone()));
        assert_eq!(
            reloaded.status().bindings.toggle_like.as_deref(),
            Some("Super+Shift+L")
        );
    }

    #[test]
    fn recording_suspends_and_resumes_registration() {
        let db_path = make_temp_db_path("hotkeys-recording");
        let backend = FakeBackend::default();
        let hotkeys = Hotkeys::load(db_path, Box::new(backend.clone()));
        hotkeys
            .update(HotkeyBindings {
                play_pause: Some("Ctrl+Alt+P".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            backend.get().registered.play_pause.as_deref(),
            Some("Ctrl+Alt+P")
        );

        hotkeys.set_recording(true);
        assert!(backend.get().suspended);
        assert_eq!(backend.get().registered.play_pause, None);

        hotkeys.set_recording(false);
        assert!(!backend.get().suspended);
        assert_eq!(
            backend.get().registered.play_pause.as_deref(),
            Some("Ctrl+Alt+P")
        );
    }
}
