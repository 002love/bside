import { describe, expect, it } from 'vitest';
import { formatShortcutParts, shortcutFromKeyboardEvent } from './hotkeysApi';

const keyEvent = (overrides: Partial<KeyboardEvent>) =>
  ({
    code: '',
    key: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  }) as KeyboardEvent;

describe('shortcutFromKeyboardEvent', () => {
  it('captures standard modifier + letter combinations using event.code', () => {
    expect(
      shortcutFromKeyboardEvent(
        keyEvent({ code: 'KeyL', key: '¬', metaKey: true, shiftKey: true }),
      ),
    ).toEqual({ shortcut: 'Super+Shift+L' });

    // Non-Latin keyboard layouts still resolve to the physical Latin key via event.code.
    expect(
      shortcutFromKeyboardEvent(
        keyEvent({ code: 'KeyP', key: 'з', ctrlKey: true, altKey: true }),
      ),
    ).toEqual({ shortcut: 'Ctrl+Alt+P' });
  });

  it('allows bare function and media keys without modifiers', () => {
    expect(shortcutFromKeyboardEvent(keyEvent({ code: 'F13', key: 'F13' }))).toEqual({
      shortcut: 'F13',
    });
    expect(
      shortcutFromKeyboardEvent(keyEvent({ code: 'MediaPlayPause', key: 'MediaPlayPause' })),
    ).toEqual({
      shortcut: 'MediaPlayPause',
    });
  });

  it('treats lone modifier presses as pending and rejects bare regular keys', () => {
    expect(shortcutFromKeyboardEvent(keyEvent({ code: 'ShiftLeft', key: 'Shift', shiftKey: true }))).toEqual({
      shortcut: null,
      pending: true,
    });
    const bare = shortcutFromKeyboardEvent(keyEvent({ code: 'KeyA', key: 'a' }));
    expect(bare.shortcut).toBeNull();
    expect(bare.error).toContain('modifier');
  });
});

describe('formatShortcutParts', () => {
  it('uses macOS symbols on macOS and text labels on Windows/Linux', () => {
    expect(formatShortcutParts('Super+Shift+ArrowRight', 'macos')).toEqual(['⌘', '⇧', '→']);
    expect(formatShortcutParts('Ctrl+Alt+P', 'macos')).toEqual(['⌃', '⌥', 'P']);
    expect(formatShortcutParts('Super+Shift+L', 'windows')).toEqual(['Win', 'Shift', 'L']);
    expect(formatShortcutParts('CmdOrCtrl+Alt+ArrowLeft', 'linux')).toEqual(['Ctrl', 'Alt', '←']);
  });
});
