import { describe, expect, it } from 'vitest';
import type { PlayerContext } from '@/types/player';
import { getContextLabel, isLyricsHotkey, isNowPlayingHotkey, isTypingTarget } from './nowPlaying';

const NO_MODS = { shiftKey: false, metaKey: false, ctrlKey: false, altKey: false };

function context(overrides: Partial<PlayerContext>): PlayerContext {
  return {
    uri: 'spotify:playlist:abc',
    name: null,
    context_type: 'playlist',
    image_url: null,
    ...overrides,
  };
}

describe('isNowPlayingHotkey', () => {
  it('matches Shift+F', () => {
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'F', shiftKey: true })).toBe(true);
  });

  it('ignores plain F, which opens the filters', () => {
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'f' })).toBe(false);
  });

  it('ignores Shift+F combined with other modifiers', () => {
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'F', shiftKey: true, ctrlKey: true })).toBe(false);
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'F', shiftKey: true, metaKey: true })).toBe(false);
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'F', shiftKey: true, altKey: true })).toBe(false);
  });

  it('ignores other keys', () => {
    expect(isNowPlayingHotkey({ ...NO_MODS, key: 'G', shiftKey: true })).toBe(false);
  });
});

describe('isLyricsHotkey', () => {
  it('matches plain L', () => {
    expect(isLyricsHotkey({ ...NO_MODS, key: 'l' })).toBe(true);
    expect(isLyricsHotkey({ ...NO_MODS, key: 'L' })).toBe(true);
  });

  it('ignores modified L presses', () => {
    expect(isLyricsHotkey({ ...NO_MODS, key: 'L', shiftKey: true })).toBe(false);
    expect(isLyricsHotkey({ ...NO_MODS, key: 'l', ctrlKey: true })).toBe(false);
    expect(isLyricsHotkey({ ...NO_MODS, key: 'l', metaKey: true })).toBe(false);
    expect(isLyricsHotkey({ ...NO_MODS, key: 'l', altKey: true })).toBe(false);
  });
});

describe('isTypingTarget', () => {
  it('is false without a target', () => {
    expect(isTypingTarget(null)).toBe(false);
  });

  it('is true for form fields', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(isTypingTarget({ tagName } as unknown as EventTarget)).toBe(true);
    }
  });

  it('is true for contentEditable elements', () => {
    expect(
      isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
  });

  it('is false for ordinary elements', () => {
    expect(
      isTypingTarget({ tagName: 'DIV', isContentEditable: false } as unknown as EventTarget),
    ).toBe(false);
  });
});

describe('getContextLabel', () => {
  it('is null without a context', () => {
    expect(getContextLabel(null)).toBeNull();
  });

  it('labels a single track', () => {
    expect(
      getContextLabel(context({ uri: 'spotify:track:1', context_type: 'track', name: 'Song' })),
    ).toBe('Single track');
  });

  it('prefers the context name', () => {
    expect(getContextLabel(context({ name: 'Gym' }))).toBe('Gym');
  });

  it('falls back to the context type', () => {
    expect(getContextLabel(context({ uri: 'spotify:album:1', context_type: 'album' }))).toBe(
      'Album',
    );
  });

  it('is null when there is neither a name nor a type', () => {
    expect(getContextLabel(context({ context_type: '' }))).toBeNull();
  });
});
