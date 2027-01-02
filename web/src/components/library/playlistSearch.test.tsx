// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { PlaylistPage } from '@/components/library/PlaylistPage';
import { testSong } from '@/components/library/testSongs';
import { TooltipProvider } from '@/components/ui/tooltip';
import { PlaybackProvider } from '@/headless';
import { stubPlayerStream } from '@/hooks/testPlayerStream';
import { clearResourceCache } from '@/lib/resourceCache';
import type { PlaylistDetails, Song } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What the field and the list showed, one after the other. */
const shown = vi.hoisted(() => [] as string[]);
const field = vi.hoisted(() => ({ type: (() => {}) as (text: string) => void }));
vi.mock('@/components/library/SongFilter', () => ({
  SongFilter: ({ text, onChange }: { text: string; onChange: (text: string) => void }) => {
    field.type = onChange;
    shown.push(`field: ${text}`);
    return null;
  },
}));
vi.mock('@/components/library/SongList', () => ({
  SongList: ({ songs, onMove }: { songs: readonly Song[]; onMove?: unknown }) => {
    shown.push(`list: ${songs.map((song) => song.name).join()}${onMove ? ', can be moved' : ''}`);
    return null;
  },
}));

const playlist: PlaylistDetails = {
  uri: 'spotify:playlist:mix',
  name: 'Night mix',
  image_url: null,
  owner: { uri: 'spotify:user:me', name: 'me' },
  total_songs: 2,
  is_own: true,
  can_edit: true,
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
const songs = [testSong('1', { name: 'Zoë' }), testSong('2', { name: 'Maya' })];
const nav = { selfUri: 'spotify:user:me', open: () => {}, showRebuilt: () => {} };
const people = { liveFriends: [], friends: [], avatarMap: {} };

let root: Root;
let box: HTMLDivElement;
beforeEach(async () => {
  stubPlayerStream();
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.startsWith('/api/playlist/songs')) {
      return Response.json({ items: songs, offset: 0, total: 2 });
    }
    if (url.startsWith('/api/playlist?')) return Response.json(playlist);
    return new Response('{}', { status: 503 });
  });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root.render(
      <PlaybackProvider>
        <TooltipProvider>
          <LibraryProvider nav={nav} refreshTick={0} people={people}>
            <PlaylistPage uri={playlist.uri} />
          </LibraryProvider>
        </TooltipProvider>
      </PlaybackProvider>,
    ),
  );
  shown.length = 0;
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  clearResourceCache();
  vi.unstubAllGlobals();
});

const type = async (text: string) => {
  shown.length = 0;
  await act(async () => field.type(text));
};

it('shows what is typed before it looks through the songs', async () => {
  await type('zoe');
  expect(shown).toEqual([
    'field: zoe',
    'list: Zoë,Maya, can be moved',
    'field: zoe',
    'list: Zoë',
  ]);
});

it('says how many songs there are only for what was looked for', async () => {
  const said = () => box.querySelector('span.sr-only[role="status"]')?.textContent;
  await type('zoe');
  expect(said()).toBe('1 song');
  await type('nobody');
  expect(said()).toBe('No song here is called like that.');
  await type('');
  expect(said()).toBe('');
  expect(shown.at(-1)).toBe('list: Zoë,Maya, can be moved');
});
