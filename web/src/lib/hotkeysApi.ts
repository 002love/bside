import { requestPlaybackJson } from '@/lib/playerApi';

export type HotkeyAction =
  | 'play_pause'
  | 'next_track'
  | 'previous_track'
  | 'toggle_like'
  | 'listen_along'
  | 'toggle_window'
  | 'toggle_mini';

export const HOTKEY_ACTIONS: readonly HotkeyAction[] = [
  'play_pause',
  'next_track',
  'previous_track',
  'toggle_like',
  'listen_along',
  'toggle_window',
  'toggle_mini',
];

export type HotkeyBindings = Record<HotkeyAction, string | null>;

export const EMPTY_HOTKEY_BINDINGS: HotkeyBindings = {
  play_pause: null,
  next_track: null,
  previous_track: null,
  toggle_like: null,
  listen_along: null,
  toggle_window: null,
  toggle_mini: null,
};

export interface HotkeysStatus {
  /** `false` everywhere except the desktop app. */
  available: boolean;
  platform: 'macos' | 'windows' | 'linux' | 'unknown' | string;
  platform_note: string | null;
  bindings: HotkeyBindings;
  errors: Partial<Record<HotkeyAction, string>>;
}

const HOTKEYS_URL = '/api/hotkeys';
const HOTKEYS_RECORDING_URL = '/api/hotkeys/recording';

export function fetchHotkeys(): Promise<HotkeysStatus> {
  return requestPlaybackJson<HotkeysStatus>(HOTKEYS_URL);
}

export function saveHotkeys(bindings: HotkeyBindings): Promise<HotkeysStatus> {
  return requestPlaybackJson<HotkeysStatus>(HOTKEYS_URL, {
    method: 'PUT',
    body: JSON.stringify({ bindings }),
  });
}

export function setHotkeysRecording(active: boolean): Promise<HotkeysStatus> {
  return requestPlaybackJson<HotkeysStatus>(HOTKEYS_RECORDING_URL, {
    method: 'POST',
    body: JSON.stringify({ active }),
  });
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph']);

const CODE_TO_KEY: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Backquote: 'Backquote',
  MediaPlayPause: 'MediaPlayPause',
  MediaTrackNext: 'MediaTrackNext',
  MediaTrackPrevious: 'MediaTrackPrevious',
  MediaStop: 'MediaStop',
  AudioVolumeUp: 'AudioVolumeUp',
  AudioVolumeDown: 'AudioVolumeDown',
  AudioVolumeMute: 'AudioVolumeMute',
};

function keyNameFromEvent(event: Pick<KeyboardEvent, 'code' | 'key'>): string | null {
  const { code, key } = event;
  if (code) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    if (CODE_TO_KEY[code]) return CODE_TO_KEY[code];
  }
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return key;
  if (CODE_TO_KEY[key]) return CODE_TO_KEY[key];
  return null;
}

function allowedWithoutModifier(key: string): boolean {
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return true;
  return key.startsWith('Media') || key.startsWith('AudioVolume');
}

export interface ShortcutCaptureResult {
  /** `null` when only modifiers were pressed or the key is invalid. */
  shortcut: string | null;
  /** True when the user pressed a lone modifier key (keep waiting for the main key). */
  pending?: boolean;
  /** Human-readable reason when a non-modifier press cannot be bound. */
  error?: string;
}

/** Converts a browser keydown event into a canonical accelerator string for the backend. */
export function shortcutFromKeyboardEvent(
  event: Pick<KeyboardEvent, 'code' | 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
): ShortcutCaptureResult {
  if (MODIFIER_KEYS.has(event.key)) {
    return { shortcut: null, pending: true };
  }

  const mainKey = keyNameFromEvent(event);
  if (!mainKey) {
    return { shortcut: null, error: 'That key is not supported as a global shortcut.' };
  }

  const modifiers: string[] = [];
  if (event.metaKey) modifiers.push('Super');
  if (event.ctrlKey) modifiers.push('Ctrl');
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');

  if (modifiers.length === 0 && !allowedWithoutModifier(mainKey)) {
    return {
      shortcut: null,
      error: 'Include a modifier key (like Ctrl, Alt, or Cmd).',
    };
  }

  return { shortcut: [...modifiers, mainKey].join('+') };
}

const KEY_DISPLAY: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Minus: '−',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  MediaPlayPause: 'Play/Pause',
  MediaTrackNext: 'Next',
  MediaTrackPrevious: 'Prev',
  MediaStop: 'Stop',
  AudioVolumeUp: 'Vol +',
  AudioVolumeDown: 'Vol −',
  AudioVolumeMute: 'Mute',
};

/** Splits a canonical shortcut into display keycaps tailored to the OS. */
export function formatShortcutParts(shortcut: string, platform: string): string[] {
  const isMac = platform === 'macos';
  const isWindows = platform === 'windows';
  return shortcut
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      switch (part) {
        case 'CmdOrCtrl':
          return isMac ? '⌘' : 'Ctrl';
        case 'Super':
          return isMac ? '⌘' : isWindows ? 'Win' : 'Super';
        case 'Ctrl':
          return isMac ? '⌃' : 'Ctrl';
        case 'Alt':
          return isMac ? '⌥' : 'Alt';
        case 'Shift':
          return isMac ? '⇧' : 'Shift';
        default:
          return KEY_DISPLAY[part] ?? part;
      }
    });
}
