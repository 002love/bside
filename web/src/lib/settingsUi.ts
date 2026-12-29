export type SettingsTab =
  | 'account'
  | 'player'
  | 'listen-along'
  | 'look'
  | 'lyrics'
  | 'notifications'
  | 'shortcuts'
  | 'embeds'
  | 'links'
  | 'about';

export const SETTINGS_TABS: readonly SettingsTab[] = [
  'account',
  'player',
  'listen-along',
  'look',
  'lyrics',
  'notifications',
  'shortcuts',
  'embeds',
  'links',
  'about',
];

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** Ctrl+, (Cmd+, on macOS) opens settings, the convention most desktop apps follow. */
export function isSettingsShortcut(event: ShortcutEvent): boolean {
  return (
    event.key === ',' &&
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey
  );
}

/** A bare "f" toggles the filters panel; modified presses stay with the browser (Ctrl+F) or fullscreen (Shift+F). */
export function isFiltersShortcut(event: ShortcutEvent): boolean {
  return (
    event.key.toLowerCase() === 'f' &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target) return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable === true
  );
}

/**
 * Roving-focus step for the settings tab list. Arrow keys wrap, Home/End jump to the ends.
 * Left/right behave like up/down so the same handler serves the horizontal phone layout.
 */
export function nextTabIndex(current: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return (current + 1) % count;
    case 'ArrowUp':
    case 'ArrowLeft':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

export function settingsShortcutLabel(platform: string): string {
  return /mac|iphone|ipad|ipod/i.test(platform) ? '⌘ ,' : 'Ctrl ,';
}

export function currentSettingsShortcutLabel(): string {
  if (typeof navigator === 'undefined') return 'Ctrl ,';
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData;
  return settingsShortcutLabel(uaData?.platform || navigator.platform || '');
}

interface MutableUser {
  user_uri: string;
  user_name: string;
}

/** Muted entries may be stored as a URI or a display name; both match case-insensitively. */
export function isUserMuted(muted: readonly string[], user: MutableUser): boolean {
  const uri = user.user_uri.toLowerCase();
  const name = user.user_name.toLowerCase();
  return muted.some((entry) => {
    const lower = entry.toLowerCase();
    return lower === uri || lower === name;
  });
}

export function toggleMutedUser(muted: readonly string[], user: MutableUser): string[] {
  if (!isUserMuted(muted, user)) return [...muted, user.user_uri];
  const uri = user.user_uri.toLowerCase();
  const name = user.user_name.toLowerCase();
  return muted.filter((entry) => {
    const lower = entry.toLowerCase();
    return lower !== uri && lower !== name;
  });
}
