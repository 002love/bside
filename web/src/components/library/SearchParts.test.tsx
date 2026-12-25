// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from './LibraryNav';
import { SearchBest } from './SearchParts';
import { clearSavedSongs } from '@/lib/savedSongs';
import type { SearchHit } from '@/types/library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player = { track: null, isPlaying: false, isPaused: true, context: null, play: vi.fn() };
vi.mock('@/headless', () => ({ usePlayerState: () => player }));

const open = vi.fn();
let root: Root;
let box: HTMLElement;

const show = (hit: Partial<SearchHit>) =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: null, refreshTick: 0, open, showRebuilt: () => {} }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <SearchBest hit={hit as SearchHit} />
      </LibraryProvider>,
    ),
  );
const labels = () =>
  [...box.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label'));

beforeEach(() => {
  clearSavedSongs();
  box = document.createElement('div');
  root = createRoot(box);
});
afterEach(() => act(async () => root.unmount()));

describe('the best match', () => {
  const song = { type: 'song', uri: 'spotify:track:1', name: 'Nights', artists: [], album: null };

  it('has the plus next to Play when it is a song', async () => {
    await show({ ...song, is_saved: false } as Partial<SearchHit>);
    expect(labels()).toEqual(['Play Nights', 'Save Nights to Liked Songs']);
    await show({ ...song, is_saved: true } as Partial<SearchHit>);
    expect(labels()).toEqual(['Play Nights', 'Choose playlists for Nights']);
  });

  it('has none for anything else', async () => {
    await show({ type: 'artist', uri: 'spotify:artist:1', name: 'Frank Ocean', image_url: null });
    expect(labels()).toEqual(['Play Frank Ocean']);
  });
});
