import { describe, expect, it } from 'vitest';
import {
  SETTINGS_TABS,
  isEditableTarget,
  isFiltersShortcut,
  isSettingsShortcut,
  isUserMuted,
  nextTabIndex,
  settingsShortcutLabel,
  toggleMutedUser,
} from './settingsUi';

const key = (overrides: Partial<KeyboardEvent>) =>
  ({
    key: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  }) as KeyboardEvent;

describe('isSettingsShortcut', () => {
  it('matches Ctrl+, and Cmd+,', () => {
    expect(isSettingsShortcut(key({ key: ',', ctrlKey: true }))).toBe(true);
    expect(isSettingsShortcut(key({ key: ',', metaKey: true }))).toBe(true);
  });

  it('ignores a bare comma and other modifier combos', () => {
    expect(isSettingsShortcut(key({ key: ',' }))).toBe(false);
    expect(isSettingsShortcut(key({ key: ',', ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isSettingsShortcut(key({ key: ',', ctrlKey: true, altKey: true }))).toBe(false);
    expect(isSettingsShortcut(key({ key: '.', ctrlKey: true }))).toBe(false);
  });
});

describe('isFiltersShortcut', () => {
  it('matches a bare f or F', () => {
    expect(isFiltersShortcut(key({ key: 'f' }))).toBe(true);
    expect(isFiltersShortcut(key({ key: 'F' }))).toBe(true);
  });

  it('leaves modified f alone so browser find and fullscreen keep working', () => {
    expect(isFiltersShortcut(key({ key: 'f', ctrlKey: true }))).toBe(false);
    expect(isFiltersShortcut(key({ key: 'f', metaKey: true }))).toBe(false);
    expect(isFiltersShortcut(key({ key: 'f', altKey: true }))).toBe(false);
    expect(isFiltersShortcut(key({ key: 'f', shiftKey: true }))).toBe(false);
  });
});

describe('isEditableTarget', () => {
  it('treats form fields and contenteditable as editable', () => {
    expect(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
  });

  it('treats buttons, the body and null as not editable', () => {
    expect(isEditableTarget({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget({ tagName: 'BODY' } as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe('nextTabIndex', () => {
  const count = SETTINGS_TABS.length;

  it('moves down and up with wrap-around', () => {
    expect(nextTabIndex(0, 'ArrowDown', count)).toBe(1);
    expect(nextTabIndex(count - 1, 'ArrowDown', count)).toBe(0);
    expect(nextTabIndex(0, 'ArrowUp', count)).toBe(count - 1);
    expect(nextTabIndex(2, 'ArrowUp', count)).toBe(1);
  });

  it('treats left/right like up/down for the horizontal phone layout', () => {
    expect(nextTabIndex(0, 'ArrowRight', count)).toBe(1);
    expect(nextTabIndex(0, 'ArrowLeft', count)).toBe(count - 1);
  });

  it('jumps to the ends with Home and End', () => {
    expect(nextTabIndex(2, 'Home', count)).toBe(0);
    expect(nextTabIndex(0, 'End', count)).toBe(count - 1);
  });

  it('returns null for keys it does not handle', () => {
    expect(nextTabIndex(0, 'Enter', count)).toBeNull();
    expect(nextTabIndex(0, 'a', count)).toBeNull();
  });
});

describe('settingsShortcutLabel', () => {
  it('uses the command glyph on Apple platforms and Ctrl elsewhere', () => {
    expect(settingsShortcutLabel('MacIntel')).toBe('⌘ ,');
    expect(settingsShortcutLabel('iPhone')).toBe('⌘ ,');
    expect(settingsShortcutLabel('Linux x86_64')).toBe('Ctrl ,');
    expect(settingsShortcutLabel('Win32')).toBe('Ctrl ,');
    expect(settingsShortcutLabel('')).toBe('Ctrl ,');
  });
});

describe('muted users', () => {
  const ana = { user_uri: 'spotify:user:ana', user_name: 'Ana' };

  it('matches by uri or by name, ignoring case', () => {
    expect(isUserMuted(['SPOTIFY:USER:ANA'], ana)).toBe(true);
    expect(isUserMuted(['ana'], ana)).toBe(true);
    expect(isUserMuted(['spotify:user:bob'], ana)).toBe(false);
    expect(isUserMuted([], ana)).toBe(false);
  });

  it('mutes by uri', () => {
    expect(toggleMutedUser(['spotify:user:bob'], ana)).toEqual([
      'spotify:user:bob',
      'spotify:user:ana',
    ]);
  });

  it('unmutes every entry that refers to the friend', () => {
    expect(toggleMutedUser(['Ana', 'spotify:user:bob', 'spotify:user:ana'], ana)).toEqual([
      'spotify:user:bob',
    ]);
  });
});
