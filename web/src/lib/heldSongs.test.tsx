// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  askHeldAgain,
  clearHeldSongs,
  HELD_SONGS_LIMIT,
  heldSong,
  noteHeld,
  useHeldSong,
} from '@/lib/heldSongs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = (name: number | string) => `spotify:track:${name}`;
const songs = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => song(from + index));

let root: Root;
let box: HTMLElement;
let held: string[];
let asked: string[][];

function Sign({ uri }: { uri: string }) {
  return `${uri.split(':')[2]}:${useHeldSong(uri)} `;
}
const show = (...names: (number | string)[]) =>
  act(async () => root.render(names.map((name) => <Sign key={name} uri={song(name)} />)));
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  held = [];
  asked = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const uris = new URLSearchParams(url.split('?')[1]).get('uris')!.split(',');
    asked.push(uris);
    return Response.json({ held: uris.filter((uri) => held.includes(uri)) });
  });
  clearHeldSongs();
  box = document.createElement('div');
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  clearHeldSongs();
  vi.useRealTimers();
});

it('forgets the songs that were used longest ago, but none that is on the screen', async () => {
  held = [song('shown')];
  await show('shown');
  await wait(1_000);
  noteHeld(songs(0, HELD_SONGS_LIMIT - 1));
  await show('shown', 0);
  await show('shown');
  asked = [];
  noteHeld(songs(HELD_SONGS_LIMIT, HELD_SONGS_LIMIT + 2));
  expect([0, 1, 2, 3].map((name) => heldSong(song(name)))).toEqual([true, null, null, true]);
  expect(box.textContent).toBe('shown:true ');
  await wait(1_000);
  expect(asked).toEqual([]);
});

it('asks every minute for what is on the screen, but not for what came just now', async () => {
  await show('old');
  await wait(50_000);
  await show('old', 'new');
  await wait(1_000);
  asked = [];
  held = [song('old'), song('new')];
  await wait(10_000);
  expect(asked).toEqual([[song('old')]]);
  await wait(60_000);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toEqual([song('old'), song('new')]);
  expect(box.textContent).toBe('old:true new:true ');
});

it('asks with the next look for a song that was taken out, if nobody has answered yet', async () => {
  const answer = fetch;
  await show('a');
  await wait(40_000);
  vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')));
  noteHeld([song('a')]);
  await act(async () => askHeldAgain([song('a')]));
  await wait(1_000);
  expect(box.textContent).toBe('a:true ');
  vi.stubGlobal('fetch', answer);
  await wait(20_000);
  expect(box.textContent).toBe('a:false ');
});
