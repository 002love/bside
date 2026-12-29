// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { chooseMini, readMiniChoice } from './miniPlayer';
import { isMiniHotkey } from './nowPlaying';

afterEach(() => localStorage.removeItem('bside:mini'));

it('starts pinned on Sleeve, then remembers scale separately for each preset', () => {
  expect(readMiniChoice()).toEqual({ preset: 'sleeve', pinned: true, keepMain: false, sizes: {} });
  chooseMini({ preset: 'vinyl', pinned: false, sizes: { vinyl: 1.5 } });
  chooseMini({ preset: 'compact', keepMain: true, sizes: { ...readMiniChoice().sizes, compact: 2 } });
  expect(readMiniChoice()).toEqual({
    preset: 'compact',
    keepMain: true,
    pinned: false,
    sizes: { vinyl: 1.5, compact: 2 },
  });
});

it('ignores malformed choices and unsupported scales', () => {
  localStorage.setItem('bside:mini', '{');
  expect(readMiniChoice().preset).toBe('sleeve');
  localStorage.setItem(
    'bside:mini',
    JSON.stringify({ preset: 'constructor', sizes: { vinyl: 12, lyrics: 1.25 } }),
  );
  expect(readMiniChoice()).toMatchObject({ preset: 'sleeve', sizes: { lyrics: 1.25 } });
});

it('supports Shift M on a Cyrillic keyboard and leaves system shortcuts alone', () => {
  const key = { code: 'KeyM', key: 'Ь', shiftKey: true, ctrlKey: false, metaKey: false, altKey: false };
  expect(isMiniHotkey(key)).toBe(true);
  expect(isMiniHotkey({ ...key, metaKey: true })).toBe(false);
  expect(isMiniHotkey({ ...key, shiftKey: false })).toBe(false);
});
