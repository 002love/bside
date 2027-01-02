// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlbumPage } from '@/components/library/AlbumPage';
import { ArtistPage } from '@/components/library/ArtistPage';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { PlaylistPage } from '@/components/library/PlaylistPage';
import { SearchPage } from '@/components/library/SearchPage';
import { StageContext } from '@/components/library/stage';
import { testSong } from '@/components/library/testSongs';
import { TooltipProvider } from '@/components/ui/tooltip';
import { PlaybackProvider } from '@/headless';
import { stubPlayerStream } from '@/hooks/testPlayerStream';
import { clearResourceCache } from '@/lib/resourceCache';
import type { AvatarMap, LiveFriendItem } from '@/types/api';
import type { AlbumDetails, ArtistDetails, PlaylistDetails, SearchResults } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** How often a page was drawn, by its cover, and how often the rows were, by their button. */
const drawn = vi.hoisted(() => new Map<string, number>());
const count = vi.hoisted(() => (key: string) => drawn.set(key, (drawn.get(key) ?? 0) + 1));
vi.mock('@/components/library/ThingArt', () => ({
  ThingArt: ({ imageUrl, kind }: { imageUrl?: string | null; kind: string }) => {
    count(imageUrl ?? kind);
    return null;
  },
}));
vi.mock('@/components/library/edit/SaveButton', async (load) => ({
  ...(await load<typeof import('@/components/library/edit/SaveButton')>()),
  SaveButton: ({ song }: { song: { name: string } }) => {
    count(song.name);
    return null;
  },
}));

const songs = ['a', 'b'].map((id) => testSong(id, { cover_url: `Song ${id}` }));
const part = { items: [], offset: 0, total: 0 };
const playlist: PlaylistDetails = {
  uri: 'spotify:playlist:mix',
  name: 'Night mix',
  image_url: 'page',
  owner: { uri: 'spotify:user:sam', name: 'sam' },
  total_songs: 2,
  is_own: false,
  can_edit: false,
  added_at_ms: null,
  description: null,
  owner_image_url: null,
  is_public: true,
  is_shared: false,
  is_saved: true,
  followers: null,
  is_mixed: null,
  people: { friends: [], own: null },
};
const album: AlbumDetails = {
  uri: 'spotify:album:disc',
  name: 'Discovery',
  kind: 'album',
  artists: [{ uri: 'spotify:artist:dp', name: 'Daft Punk' }],
  cover_url: 'page',
  year: 2001,
  release_date: '2001-03-12',
  label: null,
  copyright: null,
  artist_image_url: null,
  songs,
  total_songs: 2,
  is_saved: false,
  more_by_artist: [
    {
      uri: 'spotify:album:home',
      name: 'Homework',
      kind: 'album',
      artists: [{ uri: 'spotify:artist:dp', name: 'Daft Punk' }],
      cover_url: 'other album',
      year: 1997,
    },
  ] as unknown as AlbumDetails['more_by_artist'],
  people: { friends: [], own: null },
};
const artist: ArtistDetails = {
  uri: 'spotify:artist:dp',
  name: 'Daft Punk',
  image_url: 'page',
  monthly_listeners: 28_544_257,
  is_saved: false,
  popular: songs,
  albums: part,
  singles: part,
  compilations: part,
  related: [],
  people: { friends: [], own: null },
};
const results = {
  top: { ...album, type: 'album' },
  songs: { ...part, items: songs, total: 2 },
  artists: part,
  albums: part,
  playlists: part,
} as unknown as SearchResults;

const friend = (song: Partial<LiveFriendItem>) =>
  ({
    user_uri: 'spotify:user:maya',
    user_name: 'maya',
    user_image_url: null,
    track_uri: 'spotify:track:else',
    track_name: 'Something else',
    all_artists: 'Somebody',
    album_name: 'Elsewhere',
    context_uri: null,
    context_type: null,
    playing: true,
    cover_url: null,
    ...song,
  }) as unknown as LiveFriendItem;

const nav = { selfUri: 'spotify:user:me', open: () => {}, showRebuilt: vi.fn() };
const avatarMap: AvatarMap = {};
let root: Root;
let box: HTMLDivElement;
let push: ReturnType<typeof stubPlayerStream>;

const show = (page: ReactNode, liveFriends: LiveFriendItem[] = [], isStage = false) =>
  act(async () =>
    root.render(
      <PlaybackProvider>
        <TooltipProvider>
          <StageContext value={isStage}>
            <LibraryProvider
              nav={nav}
              refreshTick={0}
              people={{ liveFriends, friends: liveFriends, avatarMap }}
            >
              {page}
            </LibraryProvider>
          </StageContext>
        </TooltipProvider>
      </PlaybackProvider>,
    ),
  );
const since = async (change: () => Promise<unknown>) => {
  drawn.clear();
  await change();
  return [...drawn.keys()].sort();
};
const rim = () => box.querySelector('[aria-label="Open maya, playing now"]');

beforeEach(() => {
  drawn.clear();
  push = stubPlayerStream();
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.startsWith('/api/playlist/songs')) return Response.json({ items: songs, offset: 0, total: 2 });
    if (url.startsWith('/api/playlist')) return Response.json(playlist);
    if (url.startsWith('/api/album')) return Response.json(album);
    if (url.startsWith('/api/artist')) return Response.json(artist);
    if (url.startsWith('/api/search')) return Response.json(results);
    if (url.startsWith('/api/library/liked')) return Response.json({ saved: [] });
    if (url.startsWith('/api/library/held')) return Response.json({ held: [] });
    return new Response('{}', { status: 503 });
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  clearResourceCache();
  vi.unstubAllGlobals();
});

const PAGES = [
  {
    kind: 'playlist',
    page: <PlaylistPage uri={playlist.uri} />,
    here: { context_uri: playlist.uri },
    line: 'maya is playing from it right now.',
  },
  {
    kind: 'album',
    page: <AlbumPage uri={album.uri} />,
    here: { all_artists: 'Daft Punk', album_name: 'Discovery' },
    line: 'maya is playing it right now.',
  },
  {
    kind: 'artist',
    page: <ArtistPage uri={artist.uri} />,
    here: { all_artists: 'Daft Punk, Romanthony' },
    line: 'maya is playing them right now.',
  },
] as const;

describe.each(PAGES)('the page of $kind', ({ kind, page, here, line }) => {
  it.each([false, true])('draws only the faces when a friend comes to it (with the whole window: %s)', async (isStage) => {
    await show(page, [friend({})], isStage);
    expect(drawn.get('page')).toBeGreaterThan(0);
    expect(drawn.get('Song a')).toBeGreaterThan(0);
    expect(rim()).toBeNull();
    expect(box.textContent).not.toContain(line);

    expect(await since(() => show(page, [friend({ track_uri: 'spotify:track:next' })], isStage))).toEqual([]);

    expect(await since(() => show(page, [friend(here)], isStage))).toEqual([]);
    expect(rim()).not.toBeNull();
    expect(box.textContent).toContain(line);
    // A playlist has the list only where there is room for it.
    const hasList = kind !== 'playlist' || isStage;
    expect(box.textContent?.includes('Your friends')).toBe(hasList);

    expect(await since(() => show(page, [friend({})], isStage))).toEqual([]);
    expect(rim()).toBeNull();
    expect(box.textContent).not.toContain('Your friends');
  });

  it('draws only the row of a song that starts, and its button', async () => {
    await show(page);
    expect(await since(() => push({ song: 'spotify:track:else', from: null }))).toEqual([]);
    expect(await since(() => push({ song: songs[0].uri, from: playlist.uri }))).toEqual(['Song a']);
  });
});

describe('the other albums of an artist', () => {
  it('show who plays them, and stay as they are', async () => {
    const page = <AlbumPage uri={album.uri} />;
    await show(page);
    expect(drawn.get('other album')).toBeGreaterThan(0);
    const here = [friend({ all_artists: 'Daft Punk', album_name: 'homework' })];
    expect(await since(() => show(page, here))).toEqual([]);
    expect(box.querySelector('[title="maya is playing it right now"]')).not.toBeNull();
    // Another album that is called the same.
    await show(page, [friend({ all_artists: 'Somebody', album_name: 'homework' })]);
    expect(box.querySelector('[title="maya is playing it right now"]')).toBeNull();
  });
});

describe('the results of a search', () => {
  it('stay as they are while friends go on to their next songs', async () => {
    const page = <SearchPage text="maya" />;
    await show(page, [friend({})]);
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(drawn.get('Song a')).toBeGreaterThan(0);
    });
    expect(box.textContent).toContain('Something else');
    expect(await since(() => show(page, [friend({ track_name: 'The next one' })]))).toEqual([]);
    expect(box.textContent).toContain('The next one');
  });
});

describe('a playlist Spotify does not show', () => {
  it('goes to what friends played of it as soon as one of them plays it', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.startsWith('/api/playlist')
        ? Response.json({ code: 'not_found' }, { status: 404 })
        : url.startsWith('/api/contexts')
          ? Response.json([])
          : new Response('{}', { status: 503 }),
    );
    const page = <PlaylistPage uri="spotify:playlist:hidden" />;
    await show(page, [friend({})]);
    expect(nav.showRebuilt).not.toHaveBeenCalled();
    await show(page, [friend({ context_uri: 'spotify:playlist:hidden' })]);
    expect(nav.showRebuilt).toHaveBeenCalledExactlyOnceWith('spotify:playlist:hidden', { instead: true });
  });
});
