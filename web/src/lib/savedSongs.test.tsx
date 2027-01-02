// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  beginSaving,
  clearSavedSongs,
  noteSaved,
  SAVED_SONGS_LIMIT,
  savedSong,
  showLikedSongs,
  useSavedSong,
} from '@/lib/savedSongs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = (name: number | string) => `spotify:track:${name}`;
const songs = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => ({ uri: song(from + index) }));
/** A list of Liked Songs that was open and is closed again. */
const pass = (from: number, to: number) => showLikedSongs(songs(from, to), true)();

let root: Root;
let box: HTMLElement;
let liked: string[];
let asked: string[][];

function Heart({ uri }: { uri: string }) {
  return `${uri.split(':')[2]}:${useSavedSong(uri)} `;
}
const show = (...names: (number | string)[]) =>
  act(async () => root.render(names.map((name) => <Heart key={name} uri={song(name)} />)));
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  liked = [];
  asked = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const uris = new URLSearchParams(url.split('?')[1]).get('uris')!.split(',');
    asked.push(uris);
    return Response.json({ saved: uris.filter((uri) => liked.includes(uri)) });
  });
  clearSavedSongs();
  box = document.createElement('div');
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  clearSavedSongs();
  vi.useRealTimers();
});

it('forgets the songs that were used longest ago once there are too many', async () => {
  pass(0, SAVED_SONGS_LIMIT);
  expect(savedSong(song(0))).toBe(true);
  // On the screen for a moment, and so not the oldest one any more.
  await show(0);
  await show();
  pass(SAVED_SONGS_LIMIT, SAVED_SONGS_LIMIT + 2);
  expect([0, 1, 2, 3].map((name) => savedSong(song(name)))).toEqual([true, null, null, true]);
  expect(savedSong(song(SAVED_SONGS_LIMIT + 1))).toBe(true);
});

it('keeps what is on the screen, and what was changed here', async () => {
  liked = [song('shown')];
  await show('shown');
  await wait(100);
  noteSaved([song('removed')], false);
  beginSaving([song('underway')], true);
  asked = [];
  pass(0, SAVED_SONGS_LIMIT + 10);
  expect(box.textContent).toBe('shown:true ');
  expect(savedSong(song('removed'))).toBe(false);
  expect(savedSong(song('underway'))).toBe(true);
  await wait(1_000);
  expect(asked).toEqual([]);
});

it('knows every song of a list that is open, however long it is', async () => {
  const close = showLikedSongs(songs(0, SAVED_SONGS_LIMIT + 10), true);
  noteSaved([song('other')], true);
  // Nobody would ask for this one: the list says it.
  await show(0);
  expect(box.textContent).toBe('0:true ');
  close();
  noteSaved([song('another')], true);
  expect(savedSong(song(0))).toBe(true);
  expect(savedSong(song(1))).toBeNull();
});

it('asks every minute for what is on the screen, but not for what came just now', async () => {
  await show('old');
  await wait(50_000);
  await show('old', 'new');
  await wait(1_000);
  expect(asked).toEqual([[song('old')], [song('new')]]);
  asked = [];
  liked = [song('old'), song('new')];
  await wait(10_000);
  expect(asked).toEqual([[song('old')]]);
  expect(box.textContent).toBe('old:true new:false ');
  await wait(60_000);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toEqual([song('old'), song('new')]);
  expect(box.textContent).toBe('old:true new:true ');
});

it('asks again with the next look when there was no answer', async () => {
  const answer = fetch;
  vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')));
  await show('a');
  await wait(50_000);
  expect(box.textContent).toBe('a:null ');
  vi.stubGlobal('fetch', answer);
  await wait(11_000);
  expect(box.textContent).toBe('a:false ');
});

it('lets a removal win over an old list also after the server has said the same', async () => {
  noteSaved([song('a')], false);
  await show('a');
  await wait(61_000);
  expect(asked).toEqual([[song('a')]]);
  const close = showLikedSongs([{ uri: song('a') }], false);
  expect(savedSong(song('a'))).toBe(false);
  close();
});
