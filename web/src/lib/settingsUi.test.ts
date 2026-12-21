import { describe, expect, it } from 'vitest';
import {
  isEditableTarget,
  isFiltersShortcut,
  isUserMuted,
  nextTabIndex,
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

describe('filters shortcut', () => {
  it('is a bare f, so browser find and fullscreen keep working', () => {
    expect(isFiltersShortcut(key({ key: 'f' }))).toBe(true);
    for (const mod of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
      expect(isFiltersShortcut(key({ key: 'f', [mod]: true })), mod).toBe(false);
    }
  });

  it('is ignored while typing', () => {
    const target = (props: object) => props as unknown as EventTarget;
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(isEditableTarget(target({ tagName })), tagName).toBe(true);
    }
    expect(isEditableTarget(target({ tagName: 'DIV', isContentEditable: true }))).toBe(true);
    expect(isEditableTarget(target({ tagName: 'BUTTON' }))).toBe(false);
  });
});

describe('nextTabIndex', () => {
  it('moves with the arrow keys, wraps around and ignores other keys', () => {
    expect(nextTabIndex(0, 'ArrowDown', 4)).toBe(1);
    expect(nextTabIndex(3, 'ArrowRight', 4)).toBe(0);
    expect(nextTabIndex(0, 'ArrowUp', 4)).toBe(3);
    expect(nextTabIndex(2, 'ArrowLeft', 4)).toBe(1);
    expect(nextTabIndex(0, 'End', 4)).toBe(3);
    expect(nextTabIndex(0, 'Enter', 4)).toBeNull();
  });
});

describe('muted users', () => {
  const ana = { user_uri: 'spotify:user:ana', user_name: 'Ana' };

  it('matches by uri or by name, ignoring case', () => {
    expect(isUserMuted(['SPOTIFY:USER:ANA'], ana)).toBe(true);
    expect(isUserMuted(['ana'], ana)).toBe(true);
    expect(isUserMuted(['spotify:user:bob'], ana)).toBe(false);
  });

  it('mutes by uri and unmutes every entry that refers to the friend', () => {
    expect(toggleMutedUser(['spotify:user:bob'], ana)).toEqual([
      'spotify:user:bob',
      'spotify:user:ana',
    ]);
    expect(toggleMutedUser(['Ana', 'spotify:user:bob', 'spotify:user:ana'], ana)).toEqual([
      'spotify:user:bob',
    ]);
  });
});
