// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildApiUrl,
  contextsUrl,
  historyUrl,
  playlistTracksUrl,
  PROFILES_URL,
} from '@/lib/pageRequests';
import { LIBRARY_URL } from '@/lib/libraryApi';
import { clearResourceCache } from '@/lib/resourceCache';
import type { ContextSummary, FriendSummary, LiveSnapshot } from '@/types/api';
import {
  useWarmPages,
  WARM_IDLE_TIMEOUT_MS,
  WARM_START_DELAY_MS,
  warmPages,
  type WarmPagesInput,
} from './useWarmPages';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ME = 'spotify:user:me';
const ANNA = 'spotify:user:anna';

const contexts = ['quiet', 'live'].map((id) => ({
  user_uri: ANNA,
  context_uri: `spotify:playlist:${id}`,
  context_name: id,
  context_type: 'playlist',
})) as ContextSummary[];

const input: WarmPagesInput = {
  days: 30,
  selfUri: ME,
  snapshot: {
    friends: [
      {
        user_uri: ANNA,
        user_name: 'Anna',
        playing: true,
        context_uri: 'spotify:playlist:live',
        context_type: 'playlist',
      },
    ],
  } as LiveSnapshot,
};

let requested: string[];
let failing: boolean;
let historyResponse: unknown;

beforeEach(() => {
  requested = [];
  failing = false;
  historyResponse = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requested.push(url);
    const body = url.startsWith('/api/contexts')
      ? contexts
      : url === LIBRARY_URL
        ? { entries: [], liked_total: 0, pins: [], is_current: true }
        : url.startsWith('/api/history')
          ? historyResponse
          : [];
    return { ok: !failing, status: failing ? 500 : 200, json: async () => body };
  });
});

afterEach(() => {
  clearResourceCache();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('warmPages', () => {
  const compactOverlap30 = buildApiUrl('/api/overlap', {
    users: null,
    days: 30,
    compact: 1,
    shared_limit: 400,
  });
  const selfStats30 = buildApiUrl('/api/overview', {
    users: ME,
    days: 30,
    include_friends: 0,
  });

  it('requests exactly what the pages open with', async () => {
    await warmPages(input, () => true);
    expect(requested).toEqual([
      // In the panel on the left at all times, so it comes first.
      LIBRARY_URL,
      contextsUrl(null, 30),
      // Someone is playing from the second playlist, so that is the one shown first.
      playlistTracksUrl(contexts[1], null, null, 30),
      historyUrl(null, 30),
      PROFILES_URL,
      selfStats30,
      compactOverlap30,
    ]);
  });

  it('goes on when requests fail, and stops when the app is closed', async () => {
    failing = true;
    await warmPages(input, () => true);
    expect(requested).toContain(compactOverlap30);

    requested = [];
    await warmPages(input, () => requested.length === 0);
    expect(requested).toEqual([LIBRARY_URL]);
  });

  it('skips overlap and profiles when the user has no other friends', async () => {
    const soloInput: WarmPagesInput = {
      days: 30,
      selfUri: ME,
      snapshot: {
        status: 'live',
        friends: [
          {
            user_uri: ME,
            user_name: 'Me',
            is_self: true,
            playing: true,
          },
        ],
      } as LiveSnapshot,
      summaries: [{ user_uri: ME, is_self: true, total_plays: 25 } as FriendSummary],
    };

    await warmPages(soloInput, () => true);
    expect(requested).not.toContain(PROFILES_URL);
    expect(requested).not.toContain(compactOverlap30);
    expect(requested).toContain(LIBRARY_URL);
    expect(requested).toContain(historyUrl(null, 30));
    expect(requested).toContain(selfStats30);
  });

  it('skips history, overview, and overlap when summaries show empty history', async () => {
    const emptyArchiveInput: WarmPagesInput = {
      days: 30,
      selfUri: ME,
      snapshot: {
        status: 'live',
        friends: [{ user_uri: ANNA, user_name: 'Anna', playing: false }],
      } as LiveSnapshot,
      summaries: [
        { user_uri: ME, is_self: true, total_plays: 0 } as FriendSummary,
        { user_uri: ANNA, total_plays: 0 } as FriendSummary,
      ],
    };

    await warmPages(emptyArchiveInput, () => true);
    expect(requested).toEqual([LIBRARY_URL, PROFILES_URL]);
  });

  it('skips everything heavy when there are neither friends nor history', async () => {
    const brandNewInput: WarmPagesInput = {
      days: 30,
      selfUri: ME,
      snapshot: { status: 'live', friends: [] } as unknown as LiveSnapshot,
      summaries: [],
    };

    await warmPages(brandNewInput, () => true);
    expect(requested).toEqual([LIBRARY_URL]);
  });

  it('skips overlap when the fetched history page reports zero plays', async () => {
    historyResponse = { items: [], total: 0, limit: 100, offset: 0, has_more: false };

    await warmPages(input, () => true);
    expect(requested).toContain(historyUrl(null, 30));
    expect(requested).not.toContain(compactOverlap30);
  });

  it('does nothing while unauthenticated or connecting', async () => {
    await warmPages(
      { ...input, snapshot: { ...input.snapshot!, status: 'unauthenticated' } },
      () => true,
    );
    await warmPages(
      { ...input, snapshot: { ...input.snapshot!, status: 'connecting' } },
      () => true,
    );
    expect(requested).toEqual([]);
  });
});

describe('useWarmPages scheduling', () => {
  let container: HTMLDivElement;
  let root: Root;

  function Harness({ value }: { value: WarmPagesInput }) {
    useWarmPages(value);
    return null;
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('defers warming past initial render and schedules via requestIdleCallback', async () => {
    vi.useFakeTimers();
    let idleCallback: IdleRequestCallback | null = null;
    const requestIdleCallback = vi.fn((cb: IdleRequestCallback) => {
      idleCallback = cb;
      return 42;
    });
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal('requestIdleCallback', requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', cancelIdleCallback);

    await act(async () => {
      root.render(createElement(Harness, { value: input }));
    });

    // Must not start during initial HomePage render / cover load window (e.g. 500ms).
    await act(async () => {
      vi.advanceTimersByTime(WARM_START_DELAY_MS - 1);
    });
    expect(requestIdleCallback).not.toHaveBeenCalled();
    expect(requested).toEqual([]);

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), {
      timeout: WARM_IDLE_TIMEOUT_MS,
    });
    expect(requested).toEqual([]);

    await act(async () => {
      idleCallback!({ didTimeout: false, timeRemaining: () => 50 });
      await Promise.resolve();
    });
    expect(requested.length).toBeGreaterThan(0);
    expect(requested[0]).toBe(LIBRARY_URL);

    act(() => root.unmount());
    expect(cancelIdleCallback).toHaveBeenCalledWith(42);
  });

  it('falls back to delayed setTimeout when requestIdleCallback is unavailable', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);

    await act(async () => {
      root.render(createElement(Harness, { value: input }));
    });

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(requested).toEqual([]);

    await act(async () => {
      vi.advanceTimersByTime(WARM_START_DELAY_MS - 500);
      await Promise.resolve();
    });
    expect(requested[0]).toBe(LIBRARY_URL);
  });
});
