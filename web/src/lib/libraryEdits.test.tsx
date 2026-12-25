// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { useLibrary } from '@/components/library/useLibrary';
import { changeProblem } from '@/components/library/edit/notice';
import { entryId } from '@/lib/arrange';
import { LIBRARY_URL } from '@/lib/libraryApi';
import { moveEntry, renamePlaylist, saveSong } from '@/lib/libraryEdits';
import { clearResourceCache, ResourceError, touchResources } from '@/lib/resourceCache';
import { clearSavedSongs, useSavedSong } from '@/lib/savedSongs';
import type { Library, LibraryPlaylist } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SONG = 'spotify:track:1';
const list = (uri: string): LibraryPlaylist => ({
  type: 'playlist',
  uri,
  name: uri,
  image_url: null,
  owner: null,
  total_songs: 1,
  is_own: true,
  can_edit: true,
  added_at_ms: null,
});
const library = (...uris: string[]): Library => ({
  entries: uris.map(list),
  liked_total: 5,
  pins: [],
  is_current: true,
});

interface Sent {
  url: string;
  body: unknown;
  answer: (value: unknown, status?: number) => Promise<void>;
}
let sent: Sent[];
let now: Library;
let liked: string[];
let root: Root;
let box: HTMLElement;
const shown = () => box.textContent;

const json = (value: unknown, status = 200) =>
  ({
    ok: status < 400,
    status,
    json: async () => value,
    text: async () => JSON.stringify(value),
  }) as Response;

function Shown({ told }: { told: boolean | null }) {
  const { data } = useLibrary();
  const isSaved = useSavedSong(SONG, told);
  return `${data?.entries.map(entryId).join(' ')} ${data?.liked_total} ${isSaved}`;
}
const show = (told: boolean | null = null) =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: 'spotify:user:me', refreshTick: 0, open: vi.fn(), showRebuilt: vi.fn() }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <Shown told={told} />
      </LibraryProvider>,
    ),
  );
const settle = () => act(async () => vi.advanceTimersByTimeAsync(100));

beforeEach(() => {
  vi.useFakeTimers();
  clearResourceCache();
  clearSavedSongs();
  sent = [];
  now = library('a', 'b', 'c');
  liked = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') {
      return Promise.resolve(json(url.startsWith('/api/library/liked') ? { saved: liked } : now));
    }
    return new Promise<Response>((resolve) => {
      sent.push({
        url,
        body: JSON.parse(String(init.body)),
        answer: (value, status) => act(async () => resolve(json(value, status))),
      });
    });
  });
  box = document.createElement('div');
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('changes of the library', () => {
  it('shows a move before the server has it, and keeps the second one while the first is answered', async () => {
    await show();
    await settle();
    expect(shown()).toBe('a b c 5 false');
    const done: string[] = [];
    await act(async () => {
      void moveEntry('c', null, 'a').then(() => done.push('first'));
      void moveEntry('b', null, null).then(() => done.push('second'));
    });
    expect(shown()).toContain('c a b');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ item: 'c', folder: null, before: 'a' });
    await sent[0].answer(library('c', 'a', 'b'));
    expect(shown()).toContain('c a b');
    expect(sent).toHaveLength(2);
    now = library('c', 'a', 'b', 'new');
    await sent[1].answer(now);
    expect(shown()).toContain('c a b new');
    expect(done).toEqual(['first', 'second']);
  });

  it('goes back to what is true when a change is refused', async () => {
    await show();
    let problem = '';
    await act(async () => {
      renamePlaylist('a', 'x').catch((err: unknown) => (problem = changeProblem(err)));
      moveEntry('c', null, 'a').catch(() => {});
    });
    expect(shown()).toContain('c a b');
    await sent[0].answer({ error: 'No', code: 'not_allowed' }, 403);
    expect(problem).toBe('Spotify does not let you change this.');
    // Something else is still on its way, so nothing jumps yet.
    expect(shown()).toContain('c a b');
    await sent[1].answer({ error: 'No', code: 'not_kept' }, 500);
    await settle();
    expect(shown()).toContain('a b c');
  });

  it('saves a song everywhere at once, and takes it back when that fails', async () => {
    await show(false);
    await settle();
    let failed: unknown = null;
    await act(async () => void saveSong(SONG, true));
    expect(shown()).toBe('a b c 6 true');
    expect(sent[0].body).toEqual({ uris: [SONG], saved: true });
    now = { ...library('a', 'b', 'c'), liked_total: 6 };
    liked = [SONG];
    await sent[0].answer({ saved: [SONG] });
    expect(shown()).toBe('a b c 6 true');

    await act(async () => void saveSong(SONG, false).catch((err: unknown) => (failed = err)));
    expect(shown()).toBe('a b c 5 false');
    await sent[1].answer({ error: 'Too fast', code: 'busy' }, 429);
    await settle();
    expect(shown()).toBe('a b c 6 true');
    expect(failed).toBeInstanceOf(ResourceError);
    expect(changeProblem(failed)).toBe('Spotify asks for a moment. Try again soon.');
  });

  it('goes by the last of several quick presses, whatever became of the ones before', async () => {
    await show(false);
    await settle();
    const press = (isSaved: boolean) =>
      act(async () => void saveSong(SONG, isSaved).catch(() => {}));
    const refuse = (index: number) =>
      sent[index].answer({ error: 'No', code: 'not_allowed' }, 403);
    await press(true);
    await press(false);
    await press(true);
    await refuse(0);
    expect(shown()).toContain('true');
    await sent[1].answer({ saved: [] });
    liked = [SONG];
    await sent[2].answer({ saved: [SONG] });
    await settle();
    expect(shown()).toContain('true');

    // What was there before the last press never came about: only the server knows.
    await press(false);
    await press(true);
    liked = [];
    await sent[3].answer({ saved: [] });
    await refuse(4);
    await settle();
    expect(shown()).toContain('false');
  });

  it('keeps what was changed while the server still answers without it', async () => {
    liked = [];
    await show(null);
    await settle();
    await act(async () => void saveSong(SONG, true));
    // The look that comes every minute, and a page that asks for the library.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
      touchResources(LIBRARY_URL);
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(shown()).toBe('a b c 6 true');
    now = { ...library('a', 'b', 'c'), liked_total: 6 };
    await sent[0].answer({ saved: [SONG] });
    await settle();
    expect(shown()).toBe('a b c 6 true');
  });

  it('looks up songs that come from the player, and sees later what Spotify changed', async () => {
    liked = [SONG];
    await show(null);
    expect(shown()).toContain('null');
    await settle();
    expect(shown()).toContain('true');
    liked = [];
    await act(async () => vi.advanceTimersByTimeAsync(61_000));
    expect(shown()).toContain('false');
  });
});
