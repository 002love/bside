// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { PlaylistPage } from '@/components/library/PlaylistPage';
import { testSong } from '@/components/library/testSongs';
import { TooltipProvider } from '@/components/ui/tooltip';
import { clearHeldSongs } from '@/lib/heldSongs';
import { clearResourceCache } from '@/lib/resourceCache';
import { clearSavedSongs } from '@/lib/savedSongs';
import type { LiveFriendItem } from '@/types/api';
import type { Blend, BlendedFor, PlaylistDetails } from '@/types/library';

const player = vi.hoisted(() => ({
  track: null as { uri: string } | null,
  context: null as { uri: string } | null,
  isPlaying: false,
  isPaused: false,
  play: vi.fn(),
  togglePlay: vi.fn(),
  addToQueue: vi.fn(),
  queueAll: vi.fn(),
}));
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  useListenAlongState: () => ({ isFollowing: () => false, toggle: vi.fn() }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const uri = 'spotify:playlist:blend';
const me = { uri: 'spotify:user:me', name: 'robin', image_url: null };
const kiki = { uri: 'spotify:user:kiki', name: 'kiki', image_url: null };
const details: PlaylistDetails = {
  uri,
  name: 'kiki + robin',
  image_url: null,
  owner: { uri: 'spotify:user:spotify', name: 'Spotify' },
  total_songs: 3,
  is_own: false,
  can_edit: false,
  added_at_ms: null,
  is_blend: true,
  description: null,
  owner_image_url: null,
  is_public: true,
  is_shared: false,
  is_saved: true,
  followers: null,
  is_mixed: false,
  people: {
    friends: [
      {
        user_uri: 'spotify:user:leo',
        user_name: 'leo',
        image_url: null,
        plays: 9,
        last_played_ms: 1,
        top_song: null,
      },
    ],
    own: null,
  },
};
const story = {
  title: 'Your taste match is 93%',
  subtitle: null,
  body: null,
  image_url: null,
  background: '#2f2a4a',
  title_color: '#ffffff',
  text_color: '#ffffff',
};
const blend: Blend = {
  people: [me, kiki],
  taste_match: 93,
  stories: [story, { ...story, title: 'kiki + robin' }],
};
const share = (person: typeof me, because: BlendedFor['because']): BlendedFor => ({
  ...person,
  because,
});
const songs = [
  testSong('1', {
    listeners: ['spotify:user:leo'],
    added_at_ms: Date.now(),
    blended_for: [share(kiki, 'plays_song'), share(me, 'plays_artist')],
  }),
  testSong('2', {
    blended_for: [share(kiki, 'plays_artist'), share(me, 'plays_song')],
  }),
  testSong('3', {
    blended_for: [share(kiki, 'plays_song'), share(me, 'plays_song')],
  }),
];

let root: Root;
let box: HTMLDivElement;
const openProfile = vi.fn();
let blendAnswer: () => Response;
const show = () =>
  act(async () =>
    root.render(
      <TooltipProvider delayDuration={0}>
        <LibraryProvider
          nav={{ selfUri: me.uri, refreshTick: 0, open: openProfile, showRebuilt: vi.fn() }}
          people={{
            liveFriends: [
              {
                user_uri: 'spotify:user:leo',
                user_name: 'leo',
                context_uri: uri,
                track_uri: 'spotify:track:1',
                all_artists: '',
              } as LiveFriendItem,
            ],
            friends: [],
            avatarMap: { 'spotify:user:leo': { user_uri: 'x', name: 'leo', imageUrl: null } },
          }}
        >
          <PlaylistPage uri={uri} />
        </LibraryProvider>
      </TooltipProvider>,
    ),
  );
const button = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].find(
    (el) => el.textContent?.includes(text) || el.getAttribute('aria-label') === text,
  );
const press = (el: HTMLElement | undefined) =>
  act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
const line = () => box.querySelector('header p')?.textContent;

beforeEach(() => {
  clearResourceCache();
  clearSavedSongs();
  clearHeldSongs();
  Object.assign(player, { track: null, context: null, isPlaying: false });
  blendAnswer = () => Response.json(blend);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.startsWith('/api/playlist/blend')) return blendAnswer();
    if (url.startsWith('/api/playlist/songs')) {
      return Response.json({ items: songs, offset: 0, total: songs.length });
    }
    return Response.json(url.startsWith('/api/playlist?') ? details : {});
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the page of a blend', () => {
  it('is about its people and says nothing of friends', async () => {
    await show();
    expect(line()).toBe('Blend of you and kiki, 3 songs, 11 min. Updated today.');
    expect(box.textContent).toContain('Added by');
    expect(button('Mix')?.getAttribute('aria-pressed')).toBe('false');
    expect(box.textContent).not.toMatch(/Friends|Your friends|leo/);
    expect(box.querySelector('[aria-label="Friends who listen"]')).toBeNull();
    const rim = box.querySelector('[aria-label="In this blend"]');
    expect(rim?.querySelectorAll('li')).toHaveLength(2);
    await press(rim?.querySelector<HTMLButtonElement>('[aria-label="Open kiki"]') ?? undefined);
    expect(openProfile).toHaveBeenCalledWith(kiki.uri);
    await press(button('More about kiki + robin') ?? button('More'));
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain('friends');
  });

  it('shows +N on the rim when more than four people are in the blend', async () => {
    const group = [
      me,
      kiki,
      { uri: 'spotify:user:sam', name: 'sam', image_url: null },
      { uri: 'spotify:user:nora', name: 'nora', image_url: null },
      { uri: 'spotify:user:eli', name: 'eli', image_url: null },
    ];
    blendAnswer = () => Response.json({ ...blend, people: group, taste_match: null });
    await show();
    const rim = box.querySelector('[aria-label="In this blend"]');
    expect(rim?.querySelectorAll('li')).toHaveLength(4);
    expect(rim?.textContent).toContain('+2');
  });

  it('puts who brought the song on the right and explains each face on hover', async () => {
    await show();
    const groups = [...box.querySelectorAll<HTMLElement>('[role="listitem"] [role="group"]')];
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'kiki plays this song, You play this artist',
      'You play this song, kiki plays this artist',
      'You play this song, kiki plays this song',
    ]);
    // Visual left-to-right order: weaker reason on the left (behind), primary on the right (on top).
    const order = (group: HTMLElement) =>
      [...group.querySelectorAll('button')].map((el) => el.getAttribute('aria-label'));
    expect(order(groups[0])).toEqual(['You play this artist', 'kiki plays this song']);
    expect(order(groups[1])).toEqual(['kiki plays this artist', 'You play this song']);
    // Same reason keeps Spotify's own order (me on the right, in front).
    expect(order(groups[2])).toEqual(['kiki plays this song', 'You play this song']);

    // Hovering opens the tooltip with primary person first.
    await act(async () => {
      const event = new MouseEvent('pointermove', { bubbles: true });
      Object.defineProperty(event, 'pointerType', { value: 'mouse' });
      groups[1].dispatchEvent(event);
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    });
    const tooltip = document.querySelector('[role="tooltip"]')!;
    expect(tooltip.textContent).toContain('You play this song');
    expect(tooltip.textContent).toContain('kiki plays this artist');
    const items = [
      ...document.querySelectorAll('[data-radix-popper-content-wrapper] li > span:last-child'),
    ].map((el) => el.textContent);
    expect(items).toEqual(['You play this song', 'kiki plays this artist']);

    // Clicking a face on desktop still opens that person.
    await press(groups[1].querySelector<HTMLButtonElement>('button') ?? undefined);
    expect(openProfile).toHaveBeenCalledWith(kiki.uri);
  });

  it('opens a sheet with the reasons when tapped on a touch device', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(hover: none)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    await show();
    const row = box.querySelector<HTMLElement>('[role="listitem"]')!;
    const trigger = row.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    expect(trigger.getAttribute('aria-label')).toBe('kiki plays this song, You play this artist');
    await press(trigger);
    expect(player.play).not.toHaveBeenCalled();

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('kiki plays this song');
    expect(dialog?.textContent).toContain('You play this artist');
    const personButton = [...dialog!.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
      el.textContent?.includes('kiki plays this song'),
    );
    await press(personButton);
    expect(openProfile).toHaveBeenCalledWith(kiki.uri);
  });

  it('tells its stories and plays it from the last one', async () => {
    await show();
    await press(button('93% taste match'));
    const dialog = () => document.querySelector('[role="dialog"]');
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Your taste match is 93%');
    expect(button('Play the blend')).toBeUndefined();
    await press(button('Next'));
    expect(dialog()?.querySelector('h2')?.textContent).toBe('kiki + robin');
    await press(button('Play the blend'));
    expect(player.play).toHaveBeenCalledWith({ context_uri: uri });
  });

  it('keeps the focus where one can go on, and gives it back in the end', async () => {
    await show();
    const opener = button('93% taste match')!;
    opener.focus();
    await press(opener);
    const next = button('Next')!;
    next.focus();
    await press(next);
    expect(document.activeElement).toBe(next);
    expect(next.getAttribute('aria-disabled')).toBe('true');
    await press(button('Close'));
    await vi.waitFor(() => expect(document.activeElement).toBe(opener), 3000);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('goes on by itself when the line is full, and stands still while it is held', async () => {
    await show();
    await press(button('93% taste match'));
    const dialog = document.querySelector('[role="dialog"]')!;
    const title = dialog.querySelector('h2')!;
    const clock = () => dialog.querySelector<HTMLElement>('[style*="bsideStory"]');
    const send = (type: string, at: number) =>
      act(async () => {
        const event = new MouseEvent(type, { bubbles: true });
        Object.defineProperty(event, 'timeStamp', { value: at });
        title.dispatchEvent(event);
      });
    await send('pointerdown', 1000);
    expect(clock()!.style.animationPlayState).toBe('paused');
    await send('pointerup', 3000);
    await send('click', 3000);
    expect(clock()!.style.animationPlayState).toBe('running');
    expect(dialog.querySelector('h2')!.textContent).toBe('Your taste match is 93%');

    await act(async () => {
      // React listens to the old name where there are no animations.
      clock()!.dispatchEvent(new Event('webkitAnimationEnd', { bubbles: true }));
    });
    expect(dialog.querySelector('h2')!.textContent).toBe('kiki + robin');
    expect(clock()).toBeNull();
  });

  it('does not pause the blend that plays already', async () => {
    Object.assign(player, { context: { uri }, isPlaying: true });
    await show();
    await press(button('93% taste match'));
    await press(button('Next'));
    await press(button('Play the blend'));
    expect(player.togglePlay).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
  });

  it('is a page without people when Spotify does not say who they are', async () => {
    blendAnswer = () => Response.json({ code: 'spotify_failed' }, { status: 502 });
    await show();
    expect(line()).toBe('Blend, 3 songs, 11 min. Updated today.');
    expect(button('taste match')).toBeUndefined();
    expect(box.querySelectorAll('[role="listitem"]')).toHaveLength(3);
  });
});
