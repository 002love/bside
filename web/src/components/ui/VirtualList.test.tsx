// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VirtualList } from './VirtualList';
import { PlaylistsTab } from '@/components/tabs/PlaylistsTab';
import { HistoryTab } from '@/components/tabs/HistoryTab';
import { cachedResource, clearResourceCache, loadResource } from '@/lib/resourceCache';
import {
  contextsUrl, historyUrl, isContextList, isHistoryPage, isTrackList, playlistTracksUrl,
} from '@/lib/pageRequests';

vi.mock('@/headless', () => ({ usePlayerState: () => ({}) }));
vi.mock('@/components/RollingNumber', () => ({ RollingNumber: ({ value }: { value: string }) => value }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = 50;
const VIEWPORT = 500;

let root: Root;
let scroller: HTMLDivElement;

const render = (count: number) =>
  act(async () =>
    root.render(
      <VirtualList
        items={Array.from({ length: count }, (_, i) => i)}
        rowHeight={ROW}
        getKey={(item) => item}
        renderRow={(item, index) => <span>{`${item}@${index}`}</span>}
      />,
    ),
  );

const rows = () => [...scroller.querySelectorAll('span')].map((el) => el.textContent);
const listHeight = () => {
  const list = scroller.firstElementChild as HTMLElement;
  return parseFloat(list.style.height);
};

async function scrollTo(top: number) {
  await act(async () => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
  });
}

beforeEach(() => {
  scroller = document.createElement('div');
  scroller.style.overflowY = 'auto';
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: VIEWPORT });
  // jsdom has no layout: the list starts at the top of its scroller and moves up as it scrolls.
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  Object.defineProperty(HTMLDivElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ top: -scroller.scrollTop }) as DOMRect,
  });
  root = createRoot(scroller);
});

afterEach(async () => {
  await act(async () => root.unmount());
  scroller.remove();
  clearResourceCache();
  delete (HTMLDivElement.prototype as Partial<HTMLDivElement>).getBoundingClientRect;
});

describe('VirtualList', () => {
  it('renders only the rows near the viewport and keeps the height of all of them', async () => {
    await render(2000);
    expect(rows()[0]).toBe('0@0');
    expect(rows().length).toBeLessThan(40);
    expect(listHeight()).toBe(2000 * ROW);

    await scrollTo(50_000);
    expect(rows()).toContain('1000@1000');
    expect(rows()).toContain('1009@1009');
    expect(rows()).not.toContain('0@0');
    expect(rows().length).toBeLessThan(40);
    expect(listHeight()).toBe(2000 * ROW);
  });

  it('keeps fixed-height work bounded on first paint and far into a large list', async () => {
    const count = 100_000;
    const items = Array.from({ length: count }, (_, i) => i);
    const from = vi.spyOn(Array, 'from');
    const renderRow = vi.fn((item: number) => <span>{item}</span>);
    await act(async () => root.render(
      <VirtualList items={items} rowHeight={ROW} getKey={(item) => item} renderRow={renderRow} />,
    ));
    expect(renderRow.mock.calls.length).toBeLessThanOrEqual(Math.ceil((window.innerHeight + 280) / ROW));
    await scrollTo(75_000 * ROW);
    expect(rows()).toHaveLength(22);
    expect(rows()[0]).toBe('74994');
    expect(rows().at(-1)).toBe('75015');
    expect(listHeight()).toBe(count * ROW);
    expect(from).not.toHaveBeenCalledWith({ length: count + 1 }, expect.any(Function));
  });

  it('finds exact variable row boundaries and recomputes offsets after height changes', async () => {
    const items = [0, 1, 2, 3, 4, 5];
    const show = (heights: number[]) => act(async () => root.render(
      <VirtualList
        items={items}
        rowHeight={(item) => heights[item]}
        overscanPx={0}
        getKey={(item) => item}
        renderRow={(item) => <span>{item}</span>}
      />,
    ));
    await show([50, 150, 100, 400, 200, 300]);
    await scrollTo(200);
    expect(rows()).toEqual(['2', '3']);
    const list = scroller.firstElementChild as HTMLElement;
    expect(list.style.position).toBe('relative');
    expect(list.style.height).toBe('1200px');
    expect(list.style.getPropertyValue('overflow-anchor')).toBe('none');
    const firstRow = list.firstElementChild as HTMLElement;
    expect(firstRow.style.position).toBe('absolute');
    expect(firstRow.style.top).toBe('200px');
    expect(firstRow.style.transform).toBe('');
    expect(firstRow.style.height).toBe('100px');
    expect(firstRow.style.contain).toBe('layout style');
    await show([50, 200, 100, 200, 200, 300]);
    await act(async () => { await new Promise((resolve) => window.requestAnimationFrame(resolve)); });
    expect(rows()).toEqual(['1', '2', '3', '4']);
    expect(list.style.height).toBe('1050px');
    expect((list.firstElementChild as HTMLElement).style.top).toBe('50px');
    expect((list.firstElementChild as HTMLElement).style.transform).toBe('');
    expect((list.firstElementChild as HTMLElement).style.height).toBe('200px');
  });

  it('retains the scroll listener and observer while the list grows', async () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      observe = observe;
      disconnect = disconnect;
    });
    const add = vi.spyOn(scroller, 'addEventListener');
    await render(10);
    await render(200);
    await scrollTo(5000);
    expect(rows()).toContain('100@100');
    expect(observe).toHaveBeenCalledTimes(2);
    expect(disconnect).not.toHaveBeenCalled();
    expect(add.mock.calls.filter(([name]) => name === 'scroll')).toHaveLength(1);
    await render(0);
    expect(rows()).toEqual([]);
    await render(4);
    await scrollTo(0);
    expect(rows()).toEqual(['0@0', '1@1', '2@2', '3@3']);
  });

  it('avoids getBoundingClientRect calls on scroll frames and same-length fixed-height re-renders', async () => {
    const scrollerRect = vi.fn(() => ({ top: 0 }) as DOMRect);
    const listRect = vi.fn(() => ({ top: -scroller.scrollTop }) as DOMRect);
    scroller.getBoundingClientRect = scrollerRect;
    Object.defineProperty(HTMLDivElement.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: listRect,
    });

    await render(2000);
    // Flush initial measurement frame that populates cachedOffsetTop.
    await act(async () => { await new Promise((resolve) => window.requestAnimationFrame(resolve)); });
    scrollerRect.mockClear();
    listRect.mockClear();

    await scrollTo(5_000);
    await scrollTo(10_000);
    await scrollTo(25_000);
    expect(rows()).toContain('500@500');
    expect(scrollerRect).not.toHaveBeenCalled();
    expect(listRect).not.toHaveBeenCalled();

    // Re-rendering with a brand-new array of the same length keeps the fixed layout memoized.
    await render(2000);
    await act(async () => { await new Promise((resolve) => window.requestAnimationFrame(resolve)); });
    expect(scrollerRect).not.toHaveBeenCalled();
    expect(listRect).not.toHaveBeenCalled();
  });

  it('shows the rows that are left when the list gets shorter', async () => {
    await render(2000);
    await scrollTo(50_000);
    await render(3);
    await scrollTo(0);
    expect(rows()).toEqual(['0@0', '1@1', '2@2']);
    expect(listHeight()).toBe(3 * ROW);
  });

  it('resets the window to the top on resetKey change without tearing down listeners or observers', async () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      observe = observe;
      disconnect = disconnect;
    });
    const add = vi.spyOn(scroller, 'addEventListener');
    const itemsA = Array.from({ length: 2000 }, (_, i) => `a-${i}`);
    const itemsB = Array.from({ length: 2000 }, (_, i) => `b-${i}`);

    const renderList = (items: string[], resetKey: string) =>
      act(async () =>
        root.render(
          <VirtualList
            items={items}
            rowHeight={ROW}
            resetKey={resetKey}
            getKey={(item) => item}
            renderRow={(item, index) => <span>{`${item}@${index}`}</span>}
          />,
        ),
      );

    await renderList(itemsA, 'playlist-a');
    await scrollTo(50_000);
    expect(rows()).toContain('a-1000@1000');

    scroller.scrollTop = 0;
    await renderList(itemsB, 'playlist-b');
    expect(rows()[0]).toBe('b-0@0');
    expect(observe).toHaveBeenCalledTimes(2);
    expect(disconnect).not.toHaveBeenCalled();
    expect(add.mock.calls.filter(([name]) => name === 'scroll')).toHaveLength(1);
  });
});

describe('virtualized library views', () => {
  const props = { selectedUsers: [], days: null, refreshTick: 4, avatarMap: {} };
  /** The rows ask on their own which songs are liked or kept, whenever they like. That is not counted. */
  const serve = (fetch: (url: string) => Promise<Response>) =>
    vi.stubGlobal('fetch', (url: string) => {
      if (url.startsWith('/api/library/liked')) return Promise.resolve(Response.json({ saved: [] }));
      if (url.startsWith('/api/library/held')) return Promise.resolve(Response.json({ held: [] }));
      return fetch(url);
    });

  it('hydrates a focused playlist, then keeps a 5000-item gallery small and skips rebuilds', async () => {
    const contexts = Array.from({ length: 5000 }, (_, i) => ({
      context_uri: `spotify:playlist:${i}`, context_name: `Collection ${i}`, context_type: 'playlist',
      user_uri: 'spotify:user:one', user_name: 'One', total_plays: 5000 - i, unique_tracks: 1,
    }));
    const tracks = [{ track_uri: 'spotify:track:one', track_name: 'Warm track', play_count: 1 }];
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(contexts))
      .mockResolvedValueOnce(Response.json(tracks))
      .mockResolvedValueOnce(Response.json(contexts));
    serve(fetch);
    const url = contextsUrl(null, null);
    await loadResource(url, isContextList);
    const focused = cachedResource(url, isContextList)![200];
    await loadResource(playlistTracksUrl(focused, null, null, null)!, isTrackList);
    const show = (refreshTick: number) => act(async () => root.render(
      <PlaylistsTab {...props} refreshTick={refreshTick} liveSnapshot={null} focusedContextUri={focused.context_uri} />,
    ));
    await show(4);
    expect(scroller.querySelector('section')?.textContent).toContain('Warm track');
    expect(fetch).toHaveBeenCalledTimes(2);
    const gallery = scroller.querySelector<HTMLButtonElement>('[title="Switch to gallery cover grid"]')!;
    await act(async () => gallery.click());
    await show(5);
    await scrollTo(50_000);
    const tiles = scroller.querySelectorAll('h3');
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThan(48);
    expect(tiles[0].textContent).not.toBe('Collection 0');
    expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/rebuild'))).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('shows a playlist that was only played before the chosen days, also if nothing was since', async () => {
    const uri = 'spotify:playlist:old';
    const old = {
      context_uri: uri, context_name: 'Old commute', context_type: 'playlist',
      user_uri: 'spotify:user:one', user_name: 'One', total_plays: 90, unique_tracks: 1,
    };
    const tracks = [{ track_uri: 'spotify:track:one', track_name: 'Old song', play_count: 90 }];
    const fetch = vi.fn(async (url: string) => {
      const isAllTime = !url.includes('days=');
      if (url.startsWith('/api/contexts')) return Response.json(isAllTime ? [old] : []);
      return Response.json(isAllTime ? tracks : []);
    });
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(
      <PlaylistsTab {...props} days={30} liveSnapshot={null} focusedContextUri={uri} />,
    ));
    const page = scroller.querySelector('section')?.textContent;
    expect(page).toContain('Old commute');
    expect(page).toContain('Old song');
  });

  it('does not mount or fetch the hidden mobile inspector', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    const fetch = vi.fn().mockResolvedValueOnce(Response.json([{
      context_uri: 'spotify:playlist:1', context_name: 'One', context_type: 'playlist',
      user_uri: 'spotify:user:one', user_name: 'One', total_plays: 1, unique_tracks: 1,
    }]));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<PlaylistsTab {...props} liveSnapshot={null} />));
    expect(scroller.querySelector('aside')?.textContent).toContain('One');
    expect(scroller.querySelector('section')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('coalesces history pagination triggers and requires manual retry after failure', async () => {
    const items = Array.from({ length: 50 }, (_, i) => ({
      id: 100 - i, played_at_ms: Date.now() - i * 1000, track_name: `Listen ${i}`,
      user_uri: 'spotify:user:one', user_name: 'One', artist_name: 'Artist', track_uri: 'spotify:track:1',
    }));
    const page = { items, total: 100, offset: 0, limit: 50, has_more: true };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(page))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ ...page, items: [], has_more: false, offset: 50 }));
    serve(fetch);
    let intersect: () => void;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    });
    await loadResource(historyUrl(null, null), isHistoryPage);
    await act(async () => root.render(<HistoryTab {...props} />));
    expect(scroller.textContent).toContain('Listen 0');
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => { intersect(); intersect(); });
    await scrollTo(2400);
    expect(fetch).toHaveBeenCalledTimes(2);
    const retry = [...scroller.querySelectorAll('button')].find((button) => button.textContent === 'Retry loading more');
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2][0]).toBe(historyUrl(null, null, { offset: 50 }));
    expect(scroller.textContent).not.toContain('Retry loading more');
  });
});
