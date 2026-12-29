import { describe, expect, it } from 'vitest';
import { isSearchShortcut, searchShortcutLabel } from './searchShortcut';

const press = (over: Partial<Parameters<typeof isSearchShortcut>[0]>) => ({
  key: 'k', code: 'KeyK', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over,
});

describe('the shortcut of the command palette', () => {
  it('is Cmd+K on a Mac and Ctrl+K elsewhere', () => {
    expect(isSearchShortcut(press({ metaKey: true }), true)).toBe(true);
    expect(isSearchShortcut(press({ ctrlKey: true }), false)).toBe(true);
    // Ctrl+K cuts the rest of a line in the text fields of a Mac.
    expect(isSearchShortcut(press({ ctrlKey: true }), true)).toBe(false);
    expect(isSearchShortcut(press({ metaKey: true }), false)).toBe(false);
  });

  it('works with other alphabets, and not with more keys held', () => {
    expect(isSearchShortcut(press({ key: 'л', ctrlKey: true }), false)).toBe(true);
    expect(isSearchShortcut(press({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isSearchShortcut(press({}), false)).toBe(false);
    expect(isSearchShortcut(press({ key: 'j', code: 'KeyJ', ctrlKey: true }), false)).toBe(false);
  });

  it('is written the way each system does', () => {
    expect(searchShortcutLabel(true)).toBe('⌘K');
    expect(searchShortcutLabel(false)).toBe('Ctrl K');
  });
});
