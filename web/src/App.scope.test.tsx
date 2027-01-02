// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { setAppLook } from '@/lib/appLook';
import { clearResourceCache } from '@/lib/resourceCache';
import type { LiveFriendItem, LiveSnapshot } from '@/types/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** How often the parts of the app were drawn. None of these keeps itself from being drawn. */
const drawn = vi.hoisted(() => new Map<string, number>());
const count = vi.hoisted(() => (key: string) => {
  drawn.set(key, (drawn.get(key) ?? 0) + 1);
  return null;
});
vi.mock('@/components/shell/PanelEdge', () => ({ PanelEdge: () => count('panel frame') }));
vi.mock('@/components/shell/SearchField', () => ({ SearchField: () => count('top row') }));
vi.mock('@/components/library/edit/FolderNew', () => ({ NewButton: () => count('sidebar') }));
// It is an element of its own, which jsdom does not know.
vi.mock('@/components/RollingNumber', () => ({ RollingNumber: () => null }));
vi.mock('@/components/side/QueuePanel', () => ({ QueuePanel: () => count('queue') }));
vi.mock('@/components/library/LibraryPage', () => ({ LibraryPage: () => count('library') }));

/** What the tab with the history was drawn with. */
const history = vi.hoisted(() => [] as { refreshTick: number; faces: string }[]);
vi.mock('@/components/tabs/HistoryTab', () => ({
  HistoryTab: ({ refreshTick, avatarMap }: { refreshTick: number; avatarMap: object }) => {
    history.push({ refreshTick, faces: Object.keys(avatarMap).join() });
    return <p>history</p>;
  },
}));

const ME = 'spotify:user:me';
const friend = (name: string, song: string, more: Partial<LiveFriendItem> = {}) =>
  ({
    user_uri: `spotify:user:${name}`,
    user_name: name,
    user_image_url: null,
    track_uri: `spotify:track:${song}`,
    track_name: song,
    artist_name: 'Somebody',
    all_artists: 'Somebody',
    album_name: 'Somewhere',
    context_uri: null,
    context_type: null,
    timestamp_ms: 1,
    playing: true,
    cover_url: null,
    ...more,
  }) as unknown as LiveFriendItem;
const snapshot = (friends: LiveFriendItem[], at: number): LiveSnapshot => ({
  connected: true,
  status: 'live',
  message: null,
  account: 'me',
  account_uri: ME,
  account_profile: {
    user_uri: ME,
    username: 'me',
    display_name: 'Robin',
    image_url: null,
  },
  updated_at_ms: at,
  poll_interval_secs: 30,
  friends,
});

const sources = new Set<EventTarget>();
class FakeEventSource extends EventTarget {
  static CLOSED = 2;
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    super();
    sources.add(this);
  }
  close() {
    sources.delete(this);
  }
}
let at = 1;
const hear = (friends: LiveFriendItem[]) =>
  act(async () => {
    at += 1;
    const data = JSON.stringify(snapshot(friends, at));
    for (const source of sources) source.dispatchEvent(new MessageEvent('snapshot', { data }));
  });
const since = async (change: () => Promise<unknown>) => {
  drawn.clear();
  await change();
  return [...drawn.keys()].sort();
};
const goTo = (path: string) =>
  act(async () => {
    window.history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

let root: Root;
let box: HTMLDivElement;
const start = async (path: string, friends: LiveFriendItem[]) => {
  window.history.replaceState(null, '', path);
  await act(async () => root.render(<App />));
  // The pages come in files of their own.
  await act(async () => new Promise((done) => setTimeout(done, 100)));
  await hear(friends);
};

beforeEach(() => {
  drawn.clear();
  history.length = 0;
  sources.clear();
  window.localStorage.clear();
  window.localStorage.setItem('bside:connected-before', 'true');
  window.localStorage.setItem('bside:side-panel', 'open queue');
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.startsWith('/api/live')) return Response.json(snapshot([], 1));
    if (url.startsWith('/api/friends')) return Response.json([]);
    if (url.startsWith('/api/password')) return Response.json({ has_password: false, unlocked: true });
    return new Response('{}', { status: 503 });
  });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  clearResourceCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the next song of a friend', () => {
  it('leaves the panels and the page alone', async () => {
    setAppLook('panels');
    await start('/library', [friend('maya', 'one')]);
    for (const part of ['panel frame', 'sidebar', 'library']) {
      expect(drawn.get(part), part).toBeGreaterThan(0);
    }
    expect(await since(() => hear([friend('maya', 'two')]))).toEqual([]);
  });

  it('leaves the row above the page alone in the other look', async () => {
    setAppLook('record');
    await start('/library', [friend('maya', 'one')]);
    for (const part of ['top row', 'library']) expect(drawn.get(part), part).toBeGreaterThan(0);
    expect(await since(() => hear([friend('maya', 'two')]))).toEqual([]);
  });
});

describe('the look for news', () => {
  it('draws neither the frame nor the panels', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    setAppLook('panels');
    await start('/library', [friend('maya', 'one')]);
    expect(
      await since(() => act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))),
    ).toEqual([]);
  });
});

describe('a tab that was left', () => {
  it('stays as it was until it is shown again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    setAppLook('panels');
    await start('/history', [friend('maya', 'one')]);
    expect(history.length).toBeGreaterThan(0);
    const before = history.at(-1)!;
    await goTo('/library');
    history.length = 0;
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    await hear([friend('maya', 'two'), friend('lou', 'one')]);
    expect(history).toEqual([]);

    await goTo('/history');
    expect(history.length).toBeGreaterThan(0);
    for (const { refreshTick, faces } of history) {
      expect(refreshTick).toBe(before.refreshTick + 2);
      expect(faces).toContain('lou');
    }
  });
});

describe('document visibility', () => {
  it('toggles data-page-hidden on the root element as the tab hides and returns', async () => {
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    try {
      await start('/library', []);
      expect(document.documentElement.dataset.pageHidden).toBeUndefined();

      hidden = true;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(document.documentElement.dataset.pageHidden).toBe('1');

      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(document.documentElement.dataset.pageHidden).toBeUndefined();

      hidden = true;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(document.documentElement.dataset.pageHidden).toBe('1');
      await act(async () => root.unmount());
      expect(document.documentElement.dataset.pageHidden).toBeUndefined();
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    }
  });
});
