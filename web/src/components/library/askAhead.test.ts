import type { PointerEvent } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { askAhead } from '@/components/library/askAhead';
import { clearGlimpses, glimpseOf } from '@/components/library/glimpse';
import { clearResourceCache } from '@/lib/resourceCache';
import { DJ_URI, LIKED_SONGS_URI } from '@/types/library';

const ID = '4uLU6hMCjMI75M1A2tKUQC';
const press = (more: Partial<PointerEvent> = {}) =>
  ({ pointerType: 'mouse', button: 0, ...more }) as PointerEvent;
const asked = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url).split('?')[0]);

beforeEach(() => {
  clearResourceCache();
  clearGlimpses();
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
});
afterEach(() => vi.unstubAllGlobals());

it('asks for what the page will ask for, once', () => {
  askAhead(`spotify:artist:${ID}`, press());
  askAhead(`spotify:album:${ID}`, press());
  askAhead(LIKED_SONGS_URI, press());
  askAhead(LIKED_SONGS_URI, press());
  expect(asked()).toEqual(['/api/artist', '/api/album', '/api/playlist', '/api/playlist/songs']);
});

it('asks nothing for a finger, another button, a friend or the DJ', () => {
  askAhead(`spotify:artist:${ID}`, press({ pointerType: 'touch' }));
  askAhead(`spotify:artist:${ID}`, press({ button: 2 }));
  askAhead('spotify:user:somebody', press());
  askAhead(DJ_URI, press());
  expect(asked()).toEqual([]);
});

it('remembers what the link says, also from a finger', () => {
  askAhead(`spotify:artist:${ID}`, press({ pointerType: 'touch' }), { name: 'Daft Punk' });
  expect(glimpseOf(`spotify:artist:${ID}`)?.name).toBe('Daft Punk');
  expect(asked()).toEqual([]);
});
