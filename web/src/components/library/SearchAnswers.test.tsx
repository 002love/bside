// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from './LibraryNav';
import { useMoreResults, useSearch, type SearchAnswer, type SearchView } from './SearchAnswers';
import { clearResourceCache } from '@/lib/resourceCache';
import type { SearchResults, Song } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = (name: string) => ({ uri: `spotify:track:${name}`, name }) as Song;
const none = { items: [], offset: 0, total: 0 };
const found = (names: string[], total = names.length): SearchResults => ({
  top: null,
  songs: { items: names.map(song), offset: 0, total },
  artists: none,
  albums: none,
  playlists: none,
});

type More = { items: Song[]; canLoad: boolean; load: () => void; hasFailed: boolean };

let root: Root;
let answer: SearchAnswer;
let more: More;
/** Every request, to be answered in any order. */
let asked: { url: URL; reply: (results: SearchResults | null) => Promise<void> }[];

const see = {
  answer: (seen: SearchAnswer) => (answer = seen),
  more: (seen: More) => (more = seen),
};

function Songs({ answer, results }: { answer: SearchAnswer; results: SearchResults }) {
  see.more(useMoreResults(answer.text, 'songs', results.songs, answer.isCurrent));
  return null;
}

function Probe({ typed, view }: { typed: string; view: SearchView }) {
  const search = useSearch(typed, view);
  see.answer(search);
  return search.results && <Songs answer={search} results={search.results} />;
}

const nav = { selfUri: 'spotify:user:me', refreshTick: 0, open: () => {}, showRebuilt: () => {} };
const people = { liveFriends: [], friends: [], avatarMap: {} };
const type = (typed: string, view: SearchView = 'all') =>
  act(async () =>
    root.render(
      <LibraryProvider nav={nav} people={people}>
        <Probe typed={typed} view={view} />
      </LibraryProvider>,
    ),
  );
const settle = () => act(async () => vi.advanceTimersByTime(250));
const shown = () => answer.results?.songs.items.map((item) => item.name) ?? null;
const words = () => asked.map(({ url }) => url.searchParams.get('q'));

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  vi.stubGlobal('fetch', (path: string, { signal }: { signal: AbortSignal }) =>
    new Promise<Response>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
      asked.push({
        url: new URL(path, 'http://bside'),
        reply: (results) =>
          act(async () =>
            resolve(
              results
                ? Response.json(results)
                : Response.json({ code: 'busy' }, { status: 429 }),
            ),
          ),
      });
    }),
  );
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  clearResourceCache();
  vi.useRealTimers();
});

describe('useSearch', () => {
  it('asks a moment after the last letter and not for every one', async () => {
    await type('t');
    asked = [];
    await type('ta');
    await act(async () => vi.advanceTimersByTime(200));
    await type('tame');
    await act(async () => vi.advanceTimersByTime(200));
    expect(words()).toEqual([]);
    await settle();
    expect(words()).toEqual(['tame']);
  });

  it('never shows the answer to an older text after a newer one', async () => {
    await type('tame');
    await type('mitski');
    await settle();
    const [older, newer] = asked;
    await newer.reply(found(['Nobody']));
    await older.reply(found(['Elephant']));
    expect(shown()).toEqual(['Nobody']);
    expect(answer).toMatchObject({ text: 'mitski', resultsText: 'mitski', isCurrent: true });
  });

  it('keeps the old results until the new ones are there', async () => {
    await type('tame');
    await asked[0].reply(found(['Elephant']));
    await type('tame i');
    await settle();
    expect(shown()).toEqual(['Elephant']);
    expect(answer).toMatchObject({ text: 'tame i', resultsText: 'tame', isCurrent: false });
    await asked[1].reply(found(['Eventually']));
    expect(shown()).toEqual(['Eventually']);
  });

  it('forgets the results when the field is emptied', async () => {
    await type('tame');
    await asked[0].reply(found(['Elephant']));
    await type('');
    expect(shown()).toBeNull();
    await type('m');
    expect(shown()).toBeNull();
  });

  it('says why there is nothing instead of showing old results', async () => {
    await type('tame');
    await asked[0].reply(found(['Elephant']));
    await type('mitski');
    await settle();
    await asked[1].reply(null);
    expect(answer.error).toBe('busy');
    expect(shown()).toBeNull();
    await act(async () => answer.retry());
    await asked[2].reply(found(['Nobody']));
    expect(answer.error).toBeNull();
    expect(shown()).toEqual(['Nobody']);
  });

  it('shows the first songs at once when only songs are wanted', async () => {
    await type('tame');
    await asked[0].reply(found(['Elephant'], 90));
    await type('tame', 'songs');
    expect(shown()).toEqual(['Elephant']);
    expect(answer.isCurrent).toBe(false);
    expect(asked[1].url.searchParams.get('limit')).toBe('50');
  });

  it('does not ask Spotify for friends', async () => {
    await type('maya', 'friends');
    expect(asked).toEqual([]);
    expect(answer.text).toBe('maya');
  });
});

describe('useMoreResults', () => {
  const songsFrom = (start: number, count = 50) =>
    Array.from({ length: count }, (_, index) => `${start + index}`);

  beforeEach(async () => {
    await type('tame', 'songs');
    await asked[0].reply(found(songsFrom(0), 120));
  });

  it('adds part after part until there is no more, without repeating a song', async () => {
    expect(more.canLoad).toBe(true);
    await act(async () => more.load());
    expect(more.canLoad).toBe(false);
    expect(asked[1].url.searchParams.get('offset')).toBe('50');
    await asked[1].reply(found(['49', ...songsFrom(50, 49)], 120));
    expect(more.items).toHaveLength(99);

    await act(async () => more.load());
    expect(asked[2].url.searchParams.get('offset')).toBe('100');
    await asked[2].reply(found(songsFrom(100, 20), 120));
    expect(more.items).toHaveLength(119);
    expect(more.canLoad).toBe(false);
  });

  it('waits to be asked again after a failure', async () => {
    await act(async () => more.load());
    await asked[1].reply(null);
    expect(more).toMatchObject({ hasFailed: true, canLoad: false });
    expect(more.items).toHaveLength(50);
    await act(async () => more.load());
    await asked[2].reply(found(songsFrom(50), 120));
    expect(more).toMatchObject({ hasFailed: false, canLoad: true });
    expect(more.items).toHaveLength(100);
  });

  it('starts anew with another text, whatever is still on its way', async () => {
    await act(async () => more.load());
    await type('mitski', 'songs');
    await settle();
    await asked[2].reply(found(['Nobody']));
    await asked[1].reply(found(songsFrom(50), 120));
    expect(more.items.map((item) => item.name)).toEqual(['Nobody']);
  });
});
