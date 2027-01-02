// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FriendTop } from '@/components/friend/FriendTop';
import type { FriendPerson, HeroTrack } from '@/components/friend/people';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BehindFullscreenProvider } from '@/hooks/behindFullscreen';
import { fallbackPaletteForSeed } from '@/lib/extractColor';
import type { StoredProfile } from '@/types/api';

const player = vi.hoisted(() => ({
  track: null as { uri: string } | null,
  isPlaying: false,
  isPaused: false,
  play: vi.fn(),
  togglePlay: vi.fn(),
}));
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  useListenAlongState: () => ({ isFollowing: () => false, toggle: vi.fn() }),
}));
vi.mock('@/components/library/edit/playlistActions', () => ({
  usePlaylistActions: () => () => [],
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 1_800_000_000_000;
const TRACK: HeroTrack = {
  playing: true,
  trackUri: 'spotify:track:one',
  trackName: 'Video Games',
  artists: 'Lana Del Rey',
  places: { artists: [], album: null },
  albumName: 'Born To Die',
  coverUrl: null,
  spotifyUrl: null,
  durationMs: 200_000,
  startedMs: NOW - 50_000,
  contextName: 'golden hour',
  contextUri: 'spotify:playlist:golden',
  contextType: 'playlist',
  contextImageUrl: null,
  contextIsPrivate: false,
};

const person = (followers: number | null, following: number | null): FriendPerson => ({
  uri: 'spotify:user:maya',
  name: 'maya',
  imageUrl: null,
  color: null,
  isSelf: false,
  live: null,
  profile: { followers_count: followers, following_count: following } as StoredProfile,
});

const openPage = vi.fn();
let root: Root;
let box: HTMLDivElement;

const show = (who: FriendPerson, track: HeroTrack | null) =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: 'spotify:user:me', refreshTick: 0, open: openPage, showRebuilt: vi.fn() }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <TooltipProvider>
          <FriendTop
            person={who}
            track={track}
            palette={fallbackPaletteForSeed('maya')}
            onOpenConnections={vi.fn()}
            onOpenFriend={vi.fn()}
            onSelectPlaylist={vi.fn()}
          />
        </TooltipProvider>
      </LibraryProvider>,
    ),
  );

beforeEach(() => {
  openPage.mockClear();
  player.play.mockClear();
  player.togglePlay.mockClear();
  Object.assign(player, { track: null, isPlaying: false });
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
});

describe('FriendTop', () => {
  it('has no line under the name of somebody who hides both numbers', async () => {
    await show(person(16, 15), TRACK);
    expect(box.querySelector('h1')!.parentElement!.nextElementSibling!.textContent).toBe(
      '16followers15following',
    );
    await show(person(null, null), TRACK);
    expect(box.querySelector('h1')!.parentElement!.nextElementSibling).toBeNull();
    expect(box.textContent).toContain('Playing now fromgolden hour');
  });

  it('navigates to the album and artist inside bside', async () => {
    await show(person(2, 1), {
      ...TRACK,
      spotifyUrl: 'https://open.spotify.com/track/one',
      places: {
        album: { uri: 'spotify:album:one', name: 'Born To Die' },
        artists: [{ uri: 'spotify:artist:two', name: 'Lana Del Rey' }],
      },
    });
    const links = [...box.querySelectorAll('a')];
    expect(links.some((link) => link.href.includes('open.spotify.com'))).toBe(false);
    await act(async () => links.find((link) => link.textContent === 'Video Games')!.click());
    await act(async () => links.find((link) => link.textContent === 'Lana Del Rey')!.click());
    expect(openPage.mock.calls).toEqual([['spotify:album:one'], ['spotify:artist:two']]);
  });

  it('has the profile in Spotify behind the three dots', async () => {
    await show(person(null, null), TRACK);
    expect(box.querySelector('a[href*="/user/"]')).toBeNull();
    await act(async () =>
      box.querySelector<HTMLElement>('button[aria-label="More about maya"]')!.click(),
    );
    expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual(
      ['Open profile in Spotify', 'Copy link to profile'],
    );
  });

  it('keeps the portrait and menu without an empty record or a Spotify shortcut', async () => {
    await show(person(null, null), null);
    expect(box.querySelector('a')).toBeNull();
    expect(box.querySelector('.record-label-spin')).toBeNull();
    expect(box.querySelector('button[aria-label="More about maya"]')).toBeTruthy();
  });

  it('shows on the rim and next to the song how much has played', async () => {
    await show(person(null, null), TRACK);
    expect(box.textContent).toContain('Lana Del Rey · Born To Die · 00:50 / 03:20');
    expect(box.querySelector('path[stroke-dashoffset]')!.getAttribute('stroke-dashoffset')).toBe(
      '75',
    );
    await show(person(null, null), { ...TRACK, playing: false });
    expect(box.querySelector('path[stroke-dashoffset]')).toBeNull();
    expect(box.textContent).not.toContain('/ 03:20');
  });

  it('treats the cover like a tile of Home: it opens the album and its corner plays', async () => {
    const album = { uri: 'spotify:album:one', name: 'Born To Die' };
    const track = { ...TRACK, places: { album, artists: [] } };
    const press = (label: string) =>
      act(async () => box.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!.click());

    await show(person(null, null), track);
    await press('Open Born To Die');
    expect(openPage).toHaveBeenCalledWith('spotify:album:one');
    expect(player.play).not.toHaveBeenCalled();
    await press('Play Video Games');
    expect(player.play).toHaveBeenCalledWith({ track_uri: 'spotify:track:one' });

    Object.assign(player, { track: { uri: track.trackUri }, isPlaying: true });
    await show(person(null, null), { ...track });
    // Only "Playing now" has an equalizer, not the cover.
    const pause = box.querySelector('button[aria-label="Pause Video Games"]')!;
    expect(pause.parentElement!.children).toHaveLength(2);
    expect(pause.className).toContain('opacity-0');
    await press('Pause Video Games');
    expect(player.togglePlay).toHaveBeenCalled();
  });

  it('pauses live elapsed-time ticks while behind fullscreen', async () => {
    const renderWith = (behind: boolean) =>
      act(async () =>
        root.render(
          <BehindFullscreenProvider value={behind}>
            <LibraryProvider
              nav={{ selfUri: 'spotify:user:me', refreshTick: 0, open: openPage, showRebuilt: vi.fn() }}
              people={{ liveFriends: [], friends: [], avatarMap: {} }}
            >
              <TooltipProvider>
                <FriendTop
                  person={person(null, null)}
                  track={TRACK}
                  palette={fallbackPaletteForSeed('maya')}
                  onOpenConnections={vi.fn()}
                  onOpenFriend={vi.fn()}
                  onSelectPlaylist={vi.fn()}
                />
              </TooltipProvider>
            </LibraryProvider>
          </BehindFullscreenProvider>,
        ),
      );

    await renderWith(true);
    expect(box.textContent).toContain('00:50 / 03:20');
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(box.textContent).toContain('00:50 / 03:20');

    await renderWith(false);
    expect(box.textContent).toContain('01:00 / 03:20');
  });
});
