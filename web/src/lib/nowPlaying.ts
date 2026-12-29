import type { PlayerContext } from '@/types/player';
import { formatContextLabel, isSingleTrackContext } from '@/lib/utils';

type HotkeyEvent = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'> &
  Partial<Pick<KeyboardEvent, 'code'>>;

/** The Latin letter of a key. With a Cyrillic layout, for example, it is the one printed on it. */
function letterOf(event: HotkeyEvent): string {
  const key = event.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  return /^Key[A-Z]$/.test(event.code ?? '') ? event.code!.slice(3).toLowerCase() : key;
}

/** True when a key event comes from a field the user is typing into. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target) return false;
  const el = target as Partial<HTMLElement>;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

export function isMiniHotkey(event: HotkeyEvent): boolean {
  return event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && letterOf(event) === 'm';
}

/** Shift+F toggles the fullscreen now-playing view (plain F opens the filters). */
export function isNowPlayingHotkey(event: HotkeyEvent): boolean {
  if (!event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  return letterOf(event) === 'f';
}

/** Plain L shows and hides the lyrics, in the window and in the fullscreen view. */
export function isLyricsHotkey(event: HotkeyEvent): boolean {
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  return letterOf(event) === 'l';
}

/** Plain T switches the fullscreen lyrics between text only and text next to the cover. */
export function isTextOnlyHotkey(event: HotkeyEvent): boolean {
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  return letterOf(event) === 't';
}

/** Plus and minus change the size of the lyrics. With Ctrl or Cmd they zoom the page as always. */
export function textSizeStep(event: HotkeyEvent): 1 | -1 | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.key === '+' || event.key === '=') return 1;
  return event.key === '-' ? -1 : null;
}

/** What the current playback context is called: "Gym", "Album", "Single track". */
export function getContextLabel(context: PlayerContext | null): string | null {
  if (!context) return null;
  if (isSingleTrackContext(context.context_type, context.uri)) return 'Single track';
  if (context.name) return context.name;
  return context.context_type ? formatContextLabel(context.context_type) : null;
}

/**
 * The color of a switched-on control (shuffle, repeat): the cover's accent, given as "r, g, b".
 * Black-and-white covers have a grey accent that looks just like "off", so there it is white.
 */
export function switchedOnColor(accentRgb: string): string {
  const channels = accentRgb.split(',').map(Number);
  const isGrey = Math.max(...channels) - Math.min(...channels) < 40;
  return isGrey ? '#ffffff' : `rgb(${accentRgb})`;
}
