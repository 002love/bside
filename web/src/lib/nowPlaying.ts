import type { PlayerContext } from '@/types/player';
import { formatContextLabel, isSingleTrackContext } from '@/lib/utils';

type HotkeyEvent = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>;

/** True when a key event comes from a field the user is typing into. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target) return false;
  const el = target as Partial<HTMLElement>;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

/** Shift+F toggles the fullscreen now-playing view (plain F opens the filters). */
export function isNowPlayingHotkey(event: HotkeyEvent): boolean {
  if (!event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  return event.key.toLowerCase() === 'f';
}

/** Plain L toggles the lyrics pane inside the fullscreen now-playing view. */
export function isLyricsHotkey(event: HotkeyEvent): boolean {
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  return event.key.toLowerCase() === 'l';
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
