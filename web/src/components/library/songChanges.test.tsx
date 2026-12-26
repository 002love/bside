// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hideNotice, useNotice } from '@/components/library/edit/notice';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { testSong } from '@/components/library/testSongs';
import { useSongs, type Songs } from '@/components/library/useSongs';
import { clearResourceCache } from '@/lib/resourceCache';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LIST = 'spotify:playlist:long';
/** What an answer takes. */
const SLOW = 50;

const START = '400 401 402 403 404 405 406 407 408 409 410 411';

let rows: string[];
let refused: string | null;
/** The songs whose tempo Spotify says. */
let tuned: (id: string) => boolean;
let asked: string[];
let list: Songs;
/** Every order that was on the screen, without repetitions. */
let seen: string[];
let root: Root;
let box: HTMLElement;

/** Changes the list as the server does. */
function change(url: string, body: Record<string, string | null>): unknown {
  if (url.endsWith('/remove')) {
    rows = rows.filter((id) => id !== body.row_id);
    return { total_songs: rows.length };
  }
  const moved = rows.filter((id) => id !== body.row_id);
  const before = body.before_row_id;
  moved.splice(before === null ? moved.length : moved.indexOf(before), 0, body.row_id!);
  rows = moved;
  return {};
}

const orderOf = (songs: Songs['songs']) =>
  (songs ?? [])
    .slice(400, 412)
    .map((song) => song?.row_id ?? '.')
    .join(' ');

function Shown() {
  const shown = useSongs(LIST);
  const notice = useNotice();
  useLayoutEffect(() => {
    list = shown;
    const order = orderOf(shown.songs);
    if (seen.at(-1) !== order) seen.push(order);
  });
  return notice?.text ?? '';
}

const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(async () => {
  vi.useFakeTimers();
  clearResourceCache();
  rows = Array.from({ length: 450 }, (_, index) => String(index));
  refused = null;
  tuned = () => false;
  asked = [];
  seen = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url, 'http://x');
    if (init?.method !== 'POST') {
      const offset = Number(searchParams.get('offset'));
      asked.push(String(offset));
      const items = rows
        .slice(offset, offset + 200)
        .map((id) => testSong(id, { bpm: tuned(id) ? 120 : undefined }));
      const body = { items, offset, total: rows.length };
      await new Promise((resolve) => setTimeout(resolve, SLOW));
      init?.signal?.throwIfAborted();
      return new Response(JSON.stringify(body));
    }
    const body = JSON.parse(String(init.body)) as Record<string, string | null>;
    asked.push(`${pathname.split('/').at(-1)} ${body.row_id} ${body.before_row_id ?? ''}`.trim());
    await new Promise((resolve) => setTimeout(resolve, SLOW));
    if (refused === body.row_id) return new Response('{"code":"busy"}', { status: 503 });
    return new Response(JSON.stringify(change(pathname, body)));
  });
  box = document.createElement('div');
  root = createRoot(box);
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: 'spotify:user:me', refreshTick: 0, open: vi.fn(), showRebuilt: vi.fn() }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <Shown />
      </LibraryProvider>,
    ),
  );
  await wait(SLOW);
  await act(async () => list.need(400, 412));
  await wait(SLOW);
  expect(seen.at(-1)).toBe(START);
  seen = [START];
  asked = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  hideNotice();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('changing a long playlist', () => {
  it('shows two quick changes in a later part at once, and nothing jumps in between', async () => {
    await act(async () => list.move('405', '401', false));
    await wait(SLOW + 10);
    await act(async () => list.remove(list.songs![409]!));
    await wait(1000);
    expect(seen).toEqual([
      START,
      '400 405 401 402 403 404 406 407 408 409 410 411',
      '400 405 401 402 403 404 406 407 408 410 411 412',
    ]);
    expect(list.songs?.map((song) => song?.row_id ?? '.').slice(400)).toEqual(rows.slice(400));
    // The later part was asked for again, though the first one looks as it did.
    expect(asked.filter((what) => what === '400').length).toBeGreaterThan(0);
    expect(asked).not.toContain('200');
  });

  it('shows what was changed elsewhere in one go', async () => {
    rows = rows.slice(1);
    await act(async () => list.retry());
    await wait(SLOW + 10);
    expect(seen).toEqual([START]);
    await wait(SLOW);
    expect(seen).toEqual([START, '401 402 403 404 405 406 407 408 409 410 411 412']);
  });

  it('reads parts again once whose tempo came too late', async () => {
    tuned = (id) => Number(id) < 200;
    await act(async () => list.retry());
    await wait(SLOW);
    asked = [];
    tuned = (id) => id !== '405';
    await wait(20_000 + SLOW);
    expect(asked).toEqual(['400']);
    expect(list.songs?.[400]?.bpm).toBe(120);
    // The last one has none.
    await wait(60_000);
    expect(asked).toEqual(['400']);
    expect(seen).toEqual([START]);
  });

  it('goes back when a change is refused, and says why', async () => {
    refused = '405';
    await act(async () => list.move('405', null, false));
    expect(seen.at(-1)).toBe(START.replace('405 ', '').concat(' 412'));
    await wait(1000);
    expect(seen.at(-1)).toBe(START);
    expect(seen).toHaveLength(3);
    expect(box.textContent).toBe('Spotify asks for a moment. Try again soon.');
  });

  it('tells Spotify once about a row that went several steps with the keyboard', async () => {
    await act(async () => list.move('405', '407', true));
    await wait(200);
    await act(async () => list.move('405', '408', true));
    expect(asked).toEqual([]);
    expect(seen.at(-1)).toContain('404 406 407 405 408');
    await wait(1000);
    expect(asked.filter((what) => what.startsWith('move'))).toEqual(['move 405 408']);
    expect(rows.indexOf('405')).toBe(407);
    expect(seen).toHaveLength(3);
  });

  it('does not forget such a row when something else happens or the page is left', async () => {
    await act(async () => list.move('405', '407', true));
    await act(async () => list.remove(list.songs![400]!));
    await wait(1000);
    await act(async () => list.move('410', '409', true));
    await act(async () => root.render(null));
    await wait(1000);
    const changes = asked.filter((what) => /[a-z]/.test(what));
    expect(changes).toEqual(['move 405 407', 'remove 400', 'move 410 409']);
  });
});
