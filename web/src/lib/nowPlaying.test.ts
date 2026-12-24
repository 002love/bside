import { describe, expect, it } from 'vitest';
import { buildPaletteFromHsl } from './extractColor';
import {
  isLyricsHotkey,
  isNowPlayingHotkey,
  isTextOnlyHotkey,
  isTypingTarget,
  switchedOnColor,
  textSizeStep,
} from './nowPlaying';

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

  it('work with a keyboard layout that has no Latin letters', () => {
    expect(isLyricsHotkey({ ...NO_MODS, key: 'д', code: 'KeyL' })).toBe(true);
    expect(isTextOnlyHotkey({ ...NO_MODS, key: 'е', code: 'KeyT' })).toBe(true);
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'А', code: 'KeyF', shiftKey: true })).toBe(true);
    // Where the letters are elsewhere, what is typed counts and not where the key is.
    expect(isLyricsHotkey({ ...NO_MODS, key: 'n', code: 'KeyL' })).toBe(false);
  });

  it('change the text size with plus and minus, but leave the zoom of the browser alone', () => {
    expect(textSizeStep({ ...NO_MODS, key: '+', shiftKey: true })).toBe(1);
    expect(textSizeStep({ ...NO_MODS, key: '=' })).toBe(1);
    expect(textSizeStep({ ...NO_MODS, key: '-' })).toBe(-1);
    expect(textSizeStep({ ...NO_MODS, key: '-', ctrlKey: true })).toBeNull();
    expect(textSizeStep({ ...NO_MODS, key: 'a' })).toBeNull();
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

describe('switchedOnColor', () => {
  it('is the accent of a colorful cover', () => {
    const { accent, rgb } = buildPaletteFromHsl(280, 0.6, 0.5);
    expect(switchedOnColor(rgb)).toBe(accent);
  });

  it('is white for a black-and-white cover, whose grey accent would look switched off', () => {
    expect(switchedOnColor(buildPaletteFromHsl(0, 0, 0.5).rgb)).toBe('#ffffff');
  });
});
