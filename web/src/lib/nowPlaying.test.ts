import { describe, expect, it } from 'vitest';
import { isLyricsHotkey, isNowPlayingHotkey, isTypingTarget } from './nowPlaying';

const NO_MODS = { shiftKey: false, metaKey: false, ctrlKey: false, altKey: false };

describe('hotkeys', () => {
  it('opens the player on Shift+F only, since plain F opens the filters', () => {
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'F', shiftKey: true })).toBe(true);
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'f' })).toBe(false);
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'F', shiftKey: true, ctrlKey: true })).toBe(false);
  });

  it('opens lyrics on L but leaves browser shortcuts such as Ctrl+L alone', () => {
    expect(isLyricsHotkey({ ...NO_MODS, key: 'l' })).toBe(true);
    for (const mod of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey']) {
      expect(isLyricsHotkey({ ...NO_MODS, key: 'l', [mod]: true }), mod).toBe(false);
    }
  });

  it('are ignored while typing', () => {
    const target = (props: object) => props as unknown as EventTarget;
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(isTypingTarget(target({ tagName })), tagName).toBe(true);
    }
    expect(isTypingTarget(target({ tagName: 'DIV', isContentEditable: true }))).toBe(true);
    expect(isTypingTarget(target({ tagName: 'DIV', isContentEditable: false }))).toBe(false);
  });
});
