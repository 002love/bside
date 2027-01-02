// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import type { UseJamResult } from '@/hooks/useJam';
import { clearSavedSongs } from '@/lib/savedSongs';
import { QueuePanel } from './QueuePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = 50;
const PAGE = 500;

const play = vi.fn();
const refresh = vi.fn(() => Promise.resolve(null));
const moveInQueue = vi.fn((move: object) => Promise.resolve({ ok: Boolean(move) }));
let player: Record<string, unknown>;
let panelRenders = 0;
vi.mock('@/headless', () => ({
  usePlayerState: () => {
    panelRenders += 1;
    return player;
  },
  useListenAlongState: () => ({ isFollowing: () => false }),
}));

const NO_JAM = { state: null, isOn: false } as unknown as UseJamResult;
const NAV = { selfUri: null, refreshTick: 0, open: () => {}, showRebuilt: () => {} };
const PEOPLE = { liveFriends: [], friends: [], avatarMap: {} };
const song = (index: number) => ({
  uri: `spotify:track:${index}`,
  name: `Song ${index}`,
  artist_name: 'Somebody',
  cover_url: null,
  queue_id: `q${index}`,
});
const songs = (count: number) => Array.from({ length: count }, (_, index) => song(index));

let container: HTMLDivElement;
let style: HTMLStyleElement;
let root: Root;

const render = () =>
  act(async () =>
    root.render(
      <LibraryProvider nav={NAV} people={PEOPLE}>
        <QueuePanel jam={NO_JAM} party={null} onOpenParty={() => {}} onOpenJam={() => {}} />
      </LibraryProvider>,
    ),
  );
const list = () => container.querySelector('ol')!;
const scroller = () => container.querySelector<HTMLElement>('.side-scroll')!;
const rows = () => [...list().querySelectorAll<HTMLElement>('[data-row]')];
const shownRows = () => rows().map((row) => Number(row.dataset.row));
const row = (index: number) => list().querySelector<HTMLElement>(`[data-row="${index}"]`);
/** Where a row stands, by the room that everything before it takes. */
const topOf = (index: number) => {
  let top = 0;
  for (const item of list().children) {
    if (item.querySelector(`[data-row="${index}"]`)) return top;
    top += item instanceof HTMLElement && item.style.height ? parseFloat(item.style.height) : ROW;
  }
  return null;
};
const heightOf = () =>
  [...list().querySelectorAll<HTMLElement>(':scope > li')].reduce(
    (sum, item) => sum + (item.style.height ? parseFloat(item.style.height) : ROW),
    0,
  );
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
const scrollTo = async (top: number) => {
  scroller().scrollTop = top;
  scroller().dispatchEvent(new Event('scroll'));
  await frame();
  await frame();
};
const pointer = (type: string, target: EventTarget, y: number, buttons = 1) =>
  act(async () => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 7,
        pointerType: 'mouse',
        button: 0,
        buttons,
        clientX: 60,
        clientY: y,
      }),
    );
  });

beforeEach(async () => {
  vi.clearAllMocks();
  clearSavedSongs();
  panelRenders = 0;
  player = {
    snapshot: { queued: 0 },
    queueNext: songs(100),
    context: null,
    track: null,
    play,
    refresh,
    moveInQueue,
  };
  vi.stubGlobal('fetch', async () => Response.json({ saved: [] }));
  style = document.createElement('style');
  style.textContent = '.overflow-y-auto { overflow-y: auto }';
  document.head.append(style);
  // jsdom has no layout: the page is 500 high and the list begins at its top.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const top = this.tagName === 'OL' ? -scroller().scrollTop : 0;
    return new DOMRect(0, top, 300, this.tagName === 'OL' ? 5000 : PAGE);
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(PAGE);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(100 * ROW);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  style.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a long queue', () => {
  it('has all rows while there are no more than 40, and nothing else', async () => {
    player.queueNext = songs(40);
    await render();
    await frame();
    expect(shownRows()).toHaveLength(40);
    expect(list().children).toHaveLength(40);
    expect(list().querySelector('[aria-setsize], [aria-hidden="true"][style]')).toBeNull();
  });

  it('has only the rows that can be seen, and room for the others', async () => {
    await render();
    await frame();
    expect(shownRows().length).toBeLessThan(30);
    expect(shownRows()[0]).toBe(0);
    expect(heightOf()).toBe(100 * ROW);

    const before = panelRenders;
    await scrollTo(2_500);
    expect(shownRows()[0]).toBeGreaterThan(30);
    // All that is on the page, from 2500 to 3000.
    for (let index = 50; index < 60; index++) expect(topOf(index)).toBe(index * ROW);
    expect(row(0)).toBeNull();
    expect(heightOf()).toBe(100 * ROW);
    expect(panelRenders).toBe(before);
    expect(row(50)!.closest('li')!.getAttribute('aria-posinset')).toBe('51');
    expect(row(50)!.closest('li')!.getAttribute('aria-setsize')).toBe('100');

    await scrollTo(4_500);
    expect(shownRows().at(-1)).toBe(99);
    expect(topOf(99)).toBe(99 * ROW);
  });

  it('keeps the rows it has when the forty-first comes', async () => {
    player.queueNext = songs(40);
    await render();
    const first = row(0);
    player = { ...player, queueNext: songs(41) };
    await render();
    await frame();
    expect(row(0)).toBe(first);
  });

  it('shows what is on the page at once when the forty-first comes', async () => {
    player.queueNext = songs(40);
    await render();
    await scrollTo(1_500);
    player = { ...player, queueNext: songs(41) };
    await render();
    for (let index = 30; index < 40; index++) expect(row(index)).not.toBeNull();
  });

  it('keeps the row that is being dragged, wherever the page goes', async () => {
    await render();
    await frame();
    await pointer('pointerdown', row(2)!, 125);
    await pointer('pointermove', window, 250);
    expect(row(2)!.className).toContain('opacity-40');
    const held = row(2);
    const host = container.querySelector('[data-queue]')!;
    expect(vi.mocked(host.setPointerCapture)).toHaveBeenCalledWith(7);
    expect(vi.mocked(host.setPointerCapture).mock.contexts).toEqual([host]);

    await scrollTo(3_000);
    expect(row(1)).toBeNull();
    expect(row(2)).toBe(held);
    expect(topOf(2)).toBe(2 * ROW);
    expect(topOf(62)).toBe(62 * ROW);
    expect(heightOf()).toBe(100 * ROW);
    const line = list().querySelector<HTMLElement>('.h-0\\.5')!;
    await pointer('pointermove', window, 251);
    await frame();
    expect(line.style.transform).toBe(`translateY(${65 * ROW}px)`);

    await pointer('pointerup', window, 250, 0);
    expect(moveInQueue).toHaveBeenCalledExactlyOnceWith({
      queue_id: 'q2',
      track_uri: 'spotify:track:2',
      from_index: 2,
      before_queue_id: 'q65',
      before_track_uri: 'spotify:track:65',
      to_index: 65,
    });
    await frame();
    expect(row(2)).toBeNull();
  });

  it('keeps the row that has the focus, and moves it with the keys', async () => {
    await render();
    await frame();
    const button = row(3)!.querySelector('button')!;
    act(() => button.focus());
    await scrollTo(3_000);
    expect(document.activeElement).toBe(button);
    let finish!: (value: { ok: boolean }) => void;
    moveInQueue.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await act(async () => {
      button.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
      );
    });
    expect(moveInQueue).toHaveBeenCalledOnce();
    expect(row(4)!.textContent).toContain('Song 3');
    expect(row(4)!.contains(document.activeElement)).toBe(true);
    await act(async () => finish({ ok: true }));
  });

  it('keeps the row that has the focus when the forty-first comes', async () => {
    player.queueNext = songs(40);
    await render();
    const button = row(0)!.querySelector('button')!;
    act(() => button.focus());
    await scrollTo(1_500);
    player = { ...player, queueNext: songs(41) };
    await render();
    await frame();
    expect(row(1)).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe('the queue', () => {
  it('asks the server only when what it has is not fresh', async () => {
    player.snapshot = { queued: 0, connected: true, updated_at_ms: Date.now() - 1_000 };
    await render();
    expect(refresh).not.toHaveBeenCalled();
    act(() => root.render(null));

    player = {
      ...player,
      snapshot: { queued: 0, connected: true, updated_at_ms: Date.now() - 60_000 },
    };
    await render();
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => root.render(null));

    player = {
      ...player,
      snapshot: { queued: 0, connected: false, updated_at_ms: Date.now() },
    };
    await render();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does not ask again when the player reports something', async () => {
    await render();
    expect(refresh).toHaveBeenCalledTimes(1);
    player = { ...player, snapshot: { queued: 1, updated_at_ms: 1 } };
    await render();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('counts a sleep timer down without drawing the songs anew', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    vi.stubGlobal('fetch', async (path: string) =>
      Response.json(
        path === '/api/player/sleep-timer'
          ? {
              active: true,
              mode: 'duration',
              ends_at_ms: Date.now() + 90_000,
              remaining_ms: 90_000,
              duration_ms: 90_000,
              track_uri: null,
              track_name: null,
              updated_at_ms: Date.now(),
            }
          : { saved: [] },
      ),
    );
    await render();
    const timer = () =>
      [...container.querySelectorAll('button')].find((el) => el.textContent!.startsWith('Sleep timer'))!;
    await act(async () => timer().click());
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(timer().textContent).toBe('Sleep timer1:30');
    const before = panelRenders;
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
    expect(timer().textContent).toBe('Sleep timer1:27');
    expect(panelRenders).toBe(before);
  });
});
