// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FriendPlaylists, PublicPlaylists } from '@/components/friend/FriendPlaylists';
import { COVER_GRID_CLASS } from '@/components/friend/parts';
import type { FriendPerson } from '@/components/friend/people';
import { PublicConnections } from '@/components/friend/PublicConnections';
import { EarlierList } from '@/components/friends/EarlierList';
import type { QuietFriend } from '@/components/friends/quietFriends';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { clearResourceCache } from '@/lib/resourceCache';
import type { ContextSummary, PublicPlaylist } from '@/types/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/headless', () => ({
  useListenAlongState: () => ({ isFollowing: () => false }),
  usePlayerState: () => ({}),
}));

const PAGE = 700;
const NAV = { selfUri: null, refreshTick: 0, open: () => {}, showRebuilt: () => {} };
const PEOPLE = { liveFriends: [], friends: [], avatarMap: {} };
const PERSON = { uri: 'spotify:user:maya', name: 'Maya', isSelf: false } as FriendPerson;
const many = <T,>(count: number, make: (index: number) => T) =>
  Array.from({ length: count }, (_, index) => make(index));

let scroller: HTMLDivElement;
let root: Root;
/** What a browser says about the list: how many columns, how far apart and how high the rows are. */
let layout: { columns: number; gap: number; height: number };

const render = (node: ReactNode) =>
  act(async () =>
    root.render(
      <LibraryProvider nav={NAV} people={PEOPLE}>
        {node}
      </LibraryProvider>,
    ),
  );
const list = () => scroller.querySelector('ul')!;
const room = () => [...list().querySelectorAll<HTMLElement>(':scope > [data-room]')];
const shown = () => list().children.length - room().length;
const text = () => list().textContent!;
/** With the room for the rows that are not there. */
const height = () => {
  const { columns, gap, height } = layout;
  const rooms = room().reduce((sum, el) => sum + parseFloat(el.style.height) + gap, 0);
  return rooms + Math.ceil(shown() / columns) * (height + gap) - gap;
};
const click = (words: string) =>
  act(async () =>
    [...scroller.querySelectorAll('button')].find((el) => el.textContent!.startsWith(words))!.click(),
  );
const scrollToEnd = async () => {
  scroller.scrollTop = height() - PAGE;
  scroller.dispatchEvent(new Event('scroll'));
  await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
};

beforeEach(() => {
  clearResourceCache();
  scroller = document.createElement('div');
  scroller.style.overflowY = 'auto';
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: PAGE });
  const styleOf = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) =>
    el instanceof HTMLUListElement
      ? ({
          display: el.className.includes('grid') ? 'grid' : 'block',
          gridTemplateColumns: Array(layout.columns).fill('90px').join(' '),
          rowGap: layout.gap ? `${layout.gap}px` : 'normal',
        } as CSSStyleDeclaration)
      : styleOf(el),
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const top = this === scroller ? 0 : -scroller.scrollTop;
    return new DOMRect(0, top, 300, layout.height);
  });
  root = createRoot(scroller);
});

afterEach(() => {
  act(() => root.unmount());
  scroller.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('long lists of a profile', () => {
  it('draws the connections near the page, in the grid they always had', async () => {
    layout = { columns: 2, gap: 12, height: 44 };
    const followers = many(900, (i) => ({ uri: `spotify:user:${i}`, name: `Fan ${i}.` }));
    vi.stubGlobal('fetch', async () => Response.json(followers));
    await render(<PublicConnections uri="spotify:user:maya" initial="followers" />);
    expect(list().className).toBe('grid gap-3 @2xl/page:grid-cols-2');
    expect(text()).toContain('Fan 0.');
    expect(shown()).toBeLessThan(80);
    expect(height()).toBe(450 * 56 - 12);
    await scrollToEnd();
    expect(text()).toContain('Fan 899.');
    expect(text()).not.toContain('Fan 0.');
    expect(shown()).toBeLessThan(80);
    expect(height()).toBe(450 * 56 - 12);
  });

  it('has all the connections when there are few', async () => {
    layout = { columns: 2, gap: 12, height: 44 };
    const followers = many(40, (i) => ({ uri: `spotify:user:${i}`, name: `Fan ${i}.` }));
    vi.stubGlobal('fetch', async () => Response.json(followers));
    await render(<PublicConnections uri="spotify:user:maya" initial="followers" />);
    expect(shown()).toBe(40);
    expect(room()).toEqual([]);
  });

  it('draws the sources near the page once all are asked for', async () => {
    layout = { columns: 5, gap: 20, height: 190.5 };
    const data = many(
      200,
      (i) =>
        ({
          user_uri: PERSON.uri,
          context_uri: `spotify:playlist:${i}`,
          context_name: `List ${i}.`,
          context_type: 'playlist',
          total_plays: i,
        }) as ContextSummary,
    );
    const contexts = { data, dataDays: 30, loading: false, failed: false, stale: false };
    await render(
      <FriendPlaylists person={PERSON} contexts={{ ...contexts, retry: () => {} } as never} />,
    );
    expect(shown()).toBe(12);
    const first = list().firstElementChild;
    await click('Show all 200');
    expect(list().className).toBe(COVER_GRID_CLASS);
    expect(list().firstElementChild).toBe(first);
    expect(shown()).toBeLessThan(60);
    expect(height()).toBe(40 * 210.5 - 20);
    await scrollToEnd();
    expect(text()).toContain('List 199.');
    expect(height()).toBe(40 * 210.5 - 20);
    await click('Show less');
    expect(shown()).toBe(12);
    expect(room()).toEqual([]);
  });

  it('draws the public playlists near the page once all are asked for', async () => {
    layout = { columns: 5, gap: 20, height: 190 };
    const public_playlists = many(
      300,
      (i) =>
        ({ uri: `spotify:playlist:${i}`, name: `List ${i}.`, image_url: null, followers_count: 1 }) as
          PublicPlaylist,
    );
    await render(
      <PublicPlaylists person={{ ...PERSON, profile: { public_playlists } } as FriendPerson} />,
    );
    expect(shown()).toBe(5);
    await click('Show all 300');
    expect(shown()).toBeLessThan(60);
    expect(height()).toBe(60 * 210 - 20);
    await scrollToEnd();
    expect(text()).toContain('List 299.');
  });
});

describe('friends who played earlier', () => {
  it('draws those near the page once all are asked for', async () => {
    layout = { columns: 1, gap: 0, height: 60 };
    const friends = many(
      400,
      (i) =>
        ({
          uri: `spotify:user:${i}`,
          name: `Friend ${i}.`,
          imageUrl: null,
          isSelf: false,
          song: { name: 'Song', artists: 'Somebody' },
          atMs: 1,
          live: null,
        }) as unknown as QuietFriend,
    );
    await render(
      <EarlierList friends={friends} hasPlaying={false} onOpenFriend={() => {}} onMenu={() => {}} />,
    );
    expect(shown()).toBe(20);
    expect(room()).toEqual([]);
    const first = list().firstElementChild;
    // The button is below the twenty, so that is where the page is.
    scroller.scrollTop = 600;
    await click('Show all 400');
    expect(list().children).toContain(first);
    expect(shown()).toBeLessThan(50);
    expect(text()).toContain('Friend 10.');
    expect(text()).toContain('Friend 21.');
    expect(height()).toBe(400 * 60);
    await scrollToEnd();
    expect(text()).toContain('Friend 399.');
    expect(height()).toBe(400 * 60);
  });
});
