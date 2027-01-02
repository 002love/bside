// @vitest-environment jsdom
import { act, Profiler, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { whatIsOnTop } from '@/lib/onTop';
import { clearResourceCache } from '@/lib/resourceCache';
import type { LiveFriendItem } from '@/types/api';
import { CommandPalette } from './CommandPalette';
import { isSearchShortcut } from './searchShortcut';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player = vi.hoisted(() => ({
  play: vi.fn(),
  addToQueue: vi.fn(),
  refresh: vi.fn(),
  transferDevice: vi.fn(),
  isPlaying: true,
  isPaused: false,
  togglePlay: vi.fn(),
  next: vi.fn(),
  previous: vi.fn(),
  devices: [
    { id: 'a', name: 'Offline', is_offline: true },
    { id: 'b', name: 'Speakers' },
  ],
}));
const toggle = vi.hoisted(() => vi.fn());
const drawn = vi.hoisted(() => ({ times: 0 }));
vi.mock('@/headless', () => ({
  // The palette itself asks for this, so it counts how often all of it is drawn.
  usePlayerState: () => {
    drawn.times += 1;
    return player;
  },
  useListenAlongState: () => ({ toggle }),
}));

const spelled = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock('@/lib/plainText', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/plainText')>();
  return {
    plainText: (text: string) => {
      spelled.texts.push(text);
      return actual.plainText(text);
    },
  };
});
const pictures = vi.hoisted(() => ({ made: 0 }));
vi.mock('@/components/library/ThingArt', () => ({
  ThingArt: () => {
    pictures.made += 1;
    return <span />;
  },
}));

const nav = { selfUri: 'spotify:user:me', refreshTick: 0, open: vi.fn(), showRebuilt: vi.fn() };
const live = {
  user_uri: 'spotify:user:zoe',
  user_name: 'Zoë',
  playing: true,
  track_name: 'Air',
} as LiveFriendItem;
const tracked = { user_uri: 'spotify:user:amy', name: 'Amy', imageUrl: null, isSelf: false };
const actions = {
  onClose: vi.fn(),
  onNavigate: vi.fn(),
  onSearch: vi.fn(),
  onSettings: vi.fn(),
  onFolder: vi.fn(),
  onJam: vi.fn(),
  onParty: vi.fn(),
  inJam: false,
  inParty: false,
  onLyrics: vi.fn(),
  onFullscreen: vi.fn(),
  canMove: true,
  look: null,
};
const song = { name: 'First', uri: 'spotify:track:1', artists: [], playable: true, cover_url: null };
const searches: string[] = [];
const podcastRequests: string[] = [];
let root: Root;
let opener: HTMLButtonElement;
const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!;
const selected = () => document.querySelector('[aria-selected="true"]');
const press = (key: string, shiftKey = false) =>
  act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
    );
  });
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(async () => {
  vi.useFakeTimers();
  searches.length = 0;
  podcastRequests.length = 0;
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/library')
      return Response.json({
        entries: [
          {
            type: 'folder',
            id: 'a',
            name: 'Night',
            entries: [{ type: 'folder', id: 'b', name: 'Ambient', entries: [] }],
          },
        ],
        pins: [],
      });
    if (path.startsWith('/api/library/podcasts')) {
      podcastRequests.push(path);
      return Response.json({ shows: [], episodes: [], next_offset: null });
    }
    searches.push(new URL(path, location.href).searchParams.get('q')!);
    if (searches.at(-1) === 'airwaves') {
      const show = { uri: 'spotify:show:abc', name: 'Airwaves' };
      const episode = { uri: 'spotify:episode:xyz', name: 'On air', playable: true, resume_ms: 5000, show };
      return Response.json({
        top: null,
        songs: { items: [] },
        artists: { items: [] },
        albums: { items: [] },
        playlists: { items: [] },
        podcasts: { shows: [show], episodes: [episode], next_offset: null },
      });
    }
    if (searches.at(-1) === 'music') {
      const artist = { uri: 'spotify:artist:a', name: 'Artist', image_url: null };
      return Response.json({
        top: { ...artist, type: 'artist' },
        songs: { items: [] },
        artists: { items: [artist] },
        albums: { items: [{ uri: 'spotify:album:a', name: 'Album', artists: [artist], cover_url: null }] },
        playlists: { items: [{ uri: 'spotify:playlist:p', name: 'Playlist', image_url: null }] },
      });
    }
    return Response.json({
      top: { ...song, type: 'song' },
      songs: { items: [song] },
      albums: { items: [] },
      artists: { items: [] },
      playlists: { items: [] },
    });
  });
  opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  root = createRoot(document.createElement('div'));
  await act(async () =>
    root.render(
      <LibraryProvider
        nav={nav}
        people={{ friends: [live], liveFriends: [live], avatarMap: { [tracked.user_uri]: tracked } }}
      >
        <StrictMode>
          <CommandPalette {...actions} />
        </StrictMode>
      </LibraryProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  await vi.runOnlyPendingTimersAsync();
  opener.remove();
  clearResourceCache();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('Command palette', () => {
  it('keeps the caret through result updates and runs the edited command immediately, once', async () => {
    const field = input();
    await type('seings');
    field.setSelectionRange(2, 2);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(2);
    await act(async () => {
      field.setRangeText('tt', field.selectionStart!, field.selectionEnd!, 'end');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(field.value).toBe('settings');
    expect(actions.onSettings).toHaveBeenCalledOnce();
    expect(actions.onSearch).not.toHaveBeenCalled();
    expect(actions.onClose).toHaveBeenCalledOnce();
  });

  it('leaves Enter and Escape to the input method while composing', async () => {
    await type('settings');
    for (const key of ['Enter', 'Escape']) {
      await act(async () => {
        input().dispatchEvent(
          new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true }),
        );
      });
    }
    expect(actions.onSettings).not.toHaveBeenCalled();
    expect(actions.onClose).not.toHaveBeenCalled();
    expect(input().value).toBe('settings');
  });

  it('loops Tab inside the dialog and lets Escape close it from the close button', async () => {
    const close = document.querySelector('[aria-label="Close command palette"]');
    await press('Tab', true);
    expect(document.activeElement).toBe(close);
    await press('Tab');
    expect(document.activeElement).toBe(input());
    await press('Tab', true);
    await press('Escape');
    expect(actions.onClose).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(opener);
  });

  it.each([true, false])('returns focus when the shell toggles the palette off (Mac: %s)', async (mac) => {
    const toggle = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && isSearchShortcut(event, mac)) root.render(null);
    };
    window.addEventListener('keydown', toggle);
    try {
      await act(async () => {
        input().dispatchEvent(
          new KeyboardEvent('keydown', { key: 'k', metaKey: mac, ctrlKey: !mac, bubbles: true }),
        );
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(whatIsOnTop()).toBeNull();
      expect(document.activeElement).toBe(opener);
    } finally {
      window.removeEventListener('keydown', toggle);
    }
  });

  it('owns focus and the keys, wraps selection, and lets Escape dismiss it', async () => {
    expect(whatIsOnTop()?.contains(input())).toBe(true);
    expect(document.activeElement).toBe(input());
    await press('ArrowUp');
    expect(selected()?.textContent).toContain('Ambient');
    await press('ArrowDown');
    expect(selected()?.textContent).toBe('Home');
    await press('ArrowDown');
    await press('Enter');
    expect(actions.onNavigate).toHaveBeenCalledWith('profiles');
    await press('Escape');
    expect(actions.onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps keyboard selection when scrolling moves a row under a stationary mouse', async () => {
    const rows = document.querySelectorAll('[role="option"]');
    const move = (movementY: number) =>
      act(async () => {
        rows[0].dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementY }));
      });

    await press('ArrowDown');
    await move(0);
    expect(selected()).toBe(rows[1]);
    await move(1);
    expect(selected()).toBe(rows[0]);
  });

  it('separates live profiles from listening, includes tracked people and opens nested folders', async () => {
    await type('zoe');
    await press('Enter');
    expect(nav.open).toHaveBeenCalledWith(live.user_uri);
    await press('ArrowDown');
    await press('Enter');
    expect(toggle).toHaveBeenCalledWith(live.user_uri);
    await type('Amy');
    await press('Enter');
    expect(nav.open).toHaveBeenCalledWith(tracked.user_uri);
    await type('ambient');
    await press('Enter');
    expect(actions.onFolder).toHaveBeenCalledWith(['a', 'b']);
  });

  it('debounces Spotify, deduplicates the best song and never plays stale answers', async () => {
    await type('fi');
    await type('first');
    expect(searches).toEqual([]);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(searches).toEqual(['first']);
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
    await press('Enter', true);
    expect(player.addToQueue).toHaveBeenCalledWith(song.uri);
    expect(player.play).not.toHaveBeenCalled();
    await press('Enter');
    expect(player.play).toHaveBeenCalledWith({ track_uri: song.uri });
    await type('unanswered');
    await press('Enter');
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(actions.onSearch).toHaveBeenCalledWith('unanswered');
  });

  it('opens shows and resumes episodes without confusing them with songs', async () => {
    await type('airwaves');
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await press('ArrowDown');
    expect(selected()?.textContent).toContain('On air');
    await press('Enter');
    expect(player.play).toHaveBeenCalledWith({
      context_uri: 'spotify:show:abc', track_uri: 'spotify:episode:xyz', position_ms: 5000,
    });
    await press('ArrowUp');
    await press('Enter');
    expect(nav.open).toHaveBeenCalledWith('spotify:show:abc');
    expect(podcastRequests).toEqual([]);
  });

  it('opens the full search page from the palette for the typed query', async () => {
    await type('first');
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await press('ArrowUp');
    expect(selected()?.textContent).toContain('Search for "first"');
    await press('Enter');
    expect(actions.onSearch).toHaveBeenCalledWith('first');
    expect(actions.onClose).toHaveBeenCalledOnce();
  });

  it('opens the best match first, then albums and playlists by their own URIs', async () => {
    await type('music');
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await press('Enter');
    await press('ArrowDown');
    await press('Enter');
    await press('ArrowDown');
    await press('Enter');
    expect(nav.open.mock.calls).toEqual([['spotify:artist:a'], ['spotify:album:a'], ['spotify:playlist:p']]);
  });

  it('only offers the mini player in the main desktop window', async () => {
    await type('mini player');
    expect(selected()?.textContent).not.toContain('Open mini player');
    const invoke = vi.fn().mockResolvedValue(undefined);
    try {
      window.__bsideWindow = 'main';
      window.__TAURI_INTERNALS__ = { invoke };
      await type('open mini');
      expect(selected()?.textContent).toContain('Open mini player');
      await press('Enter');
      expect(invoke).toHaveBeenCalledWith('open_mini');
    } finally {
      delete window.__bsideWindow;
      delete window.__TAURI_INTERNALS__;
    }
  });

  it('routes transport and room actions without sending a search for each key', async () => {
    for (const [text, run] of [
      ['pause', player.togglePlay],
      ['next', player.next],
      ['previous', player.previous],
      ['jam', actions.onJam],
      ['party', actions.onParty],
      ['lyrics', actions.onLyrics],
      ['fullscreen', actions.onFullscreen],
      ['settings', actions.onSettings],
    ] as const) {
      await type(text);
      await press('Enter');
      expect(run).toHaveBeenCalledOnce();
    }
    expect(searches).toEqual([]);
  });

  it('switches to an available device and preserves playback without searching Spotify', async () => {
    await type('device');
    await press('Enter');
    expect(actions.onClose).not.toHaveBeenCalled();
    expect(player.refresh).toHaveBeenCalled();
    expect(selected()?.textContent).toBe('Speakers');
    await type('speak');
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await press('Enter');
    expect(player.transferDevice).toHaveBeenCalledWith('b', true);
    expect(searches).toEqual([]);
  });

  it('goes through the rows without building or matching the commands again', async () => {
    const rows = [...document.querySelectorAll('[role="option"]')];
    spelled.texts.length = 0;
    pictures.made = 0;
    await press('ArrowDown');
    await press('ArrowDown');
    await act(async () => {
      for (const row of rows) {
        row.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementY: 1 }),
        );
      }
    });
    expect(selected()).toBe(rows.at(-1));
    expect([...document.querySelectorAll('[role="option"]')]).toEqual(rows);
    // Only what was typed is looked at, and no name.
    expect(spelled.texts.filter((text) => text !== '')).toEqual([]);
    expect(pictures.made).toBeLessThanOrEqual(3);
  });

  it('acts on what is typed even before the results for it are drawn', async () => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'podcasts');
      input().dispatchEvent(new Event('input', { bubbles: true }));
      input().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    });
    expect(actions.onNavigate.mock.calls).toEqual([['podcasts']]);
  });
});

describe('a list in the palette', () => {
  it('is never there with what was typed for the one before it', async () => {
    // What is on the page each time React has changed it. Any of these can be a picture.
    const pictures: string[] = [];
    await act(async () =>
      root.render(
        <LibraryProvider nav={nav} people={{ friends: [], liveFriends: [], avatarMap: {} }}>
          <Profiler
            id="palette"
            onRender={() => pictures.push(document.querySelector('[role="listbox"]')?.textContent ?? '')}
          >
            <CommandPalette {...actions} />
          </Profiler>
        </LibraryProvider>,
      ),
    );

    await type('sleep');
    expect(selected()?.textContent).toContain('Sleep timer');
    pictures.length = 0;
    await press('Enter');
    expect(pictures.length).toBeGreaterThan(0);
    expect(pictures.at(-1)).toContain('15 minutes');
    for (const picture of pictures) expect(picture).toContain('15 minutes');

    await type('20');
    expect(selected()?.textContent).toContain('20 minutes');
    pictures.length = 0;
    await act(async () =>
      document.querySelector<HTMLElement>('[aria-label="Back to commands"]')!.click(),
    );
    expect(pictures.length).toBeGreaterThan(0);
    for (const picture of pictures) expect(picture).toMatch(/^Go toHome/);
  });
});

describe('a running sleep timer', () => {
  it('counts down in its row without drawing the palette again', async () => {
    const answer = globalThis.fetch;
    const now = Date.now();
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) =>
      path === '/api/player/sleep-timer'
        ? Response.json({
            active: true,
            mode: 'duration',
            ends_at_ms: now + 90_000,
            remaining_ms: 90_000,
            duration_ms: 90_000,
            track_uri: null,
            track_name: null,
            updated_at_ms: now,
          })
        : answer(path, init),
    );
    await type('sleep timer');
    await press('Enter');
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const row = () =>
      [...document.querySelectorAll('[role="option"]')].find((option) =>
        option.textContent?.startsWith('Cancel sleep timer'),
      );
    const left = () => /\d+:\d\d/.exec(row()!.textContent!)![0];
    const from = left();
    const before = drawn.times;
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(from).toBe('1:30');
    expect(left()).toBe('1:25');
    expect(drawn.times).toBe(before);
  });
});

describe('a large library', () => {
  it('spells its names out once and makes a picture for the few that are shown', async () => {
    await act(async () => root.unmount());
    clearResourceCache();
    const pins = Array.from({ length: 500 }, (_, index) => ({
      uri: `spotify:playlist:${index}`,
      name: `Mix ${index}`,
      image_url: null,
    }));
    vi.stubGlobal('fetch', async (path: string) =>
      path === '/api/library' ? Response.json({ entries: [], pins }) : new Promise(() => {}),
    );
    root = createRoot(document.createElement('div'));
    spelled.texts.length = 0;
    await act(async () =>
      root.render(
        <LibraryProvider nav={nav} people={{ friends: [], liveFriends: [], avatarMap: {} }}>
          <CommandPalette {...actions} />
        </LibraryProvider>,
      ),
    );
    const rows = () =>
      [...document.querySelectorAll('[aria-label="Your library"] [role="option"]')].map(
        (row) => row.textContent,
      );
    expect(rows()).toHaveLength(8);
    const named = () => spelled.texts.filter((text) => text.startsWith('Mix ')).length;
    const once = named();

    pictures.made = 0;
    await type('mix 49');
    expect(rows()).toEqual(['Mix 49', ...Array.from({ length: 7 }, (_, index) => `Mix 49${index}`)]);
    expect(named()).toBe(once);
    expect(pictures.made).toBeLessThanOrEqual(8);
  });
});
