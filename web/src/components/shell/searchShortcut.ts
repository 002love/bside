import { currentSettingsShortcutLabel } from '@/lib/settingsUi';

type ShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
>;

export const isMac = (): boolean => currentSettingsShortcutLabel().startsWith('⌘');

/** Goes to the command palette. The key counts, not its letter, so that it works in every alphabet. */
export function isSearchShortcut(event: ShortcutEvent, onMac = isMac()): boolean {
  if (event.altKey || event.shiftKey) return false;
  // On a Mac Ctrl+K belongs to the text fields: it cuts the rest of the line.
  if (onMac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return false;
  return event.key.toLowerCase() === 'k' || event.code === 'KeyK';
}

export function searchShortcutLabel(onMac = isMac()): string {
  return onMac ? '⌘K' : 'Ctrl K';
}

/** A bare "/" focuses the search field directly, leaving Ctrl/Cmd+K for the command palette. */
export function isSearchFieldShortcut(event: ShortcutEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  return event.key === '/';
}
