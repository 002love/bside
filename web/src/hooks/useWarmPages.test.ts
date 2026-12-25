import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildApiUrl,
  contextsUrl,
  historyUrl,
  overlapUrl,
  overviewUrl,
  playlistTracksUrl,
  PROFILES_URL,
} from '@/lib/pageRequests';
import { LIBRARY_URL } from '@/lib/libraryApi';
import { clearResourceCache } from '@/lib/resourceCache';
import type { ContextSummary, LiveSnapshot } from '@/types/api';
import { warmPages, type WarmPagesInput } from './useWarmPages';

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
  avatarMap: {},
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

beforeEach(() => {
  requested = [];
  failing = false;
  vi.stubGlobal('fetch', async (url: string) => {
    requested.push(url);
    const body = url.startsWith('/api/contexts')
      ? contexts
      : url === LIBRARY_URL
        ? { entries: [], liked_total: 0, pins: [], is_current: true }
        : [];
    return { ok: !failing, status: failing ? 500 : 200, json: async () => body };
  });
});

afterEach(() => {
  clearResourceCache();
  vi.unstubAllGlobals();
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
      overviewUrl(ANNA, 30),
      overlapUrl(`${ME},${ANNA}`, 30),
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
});
