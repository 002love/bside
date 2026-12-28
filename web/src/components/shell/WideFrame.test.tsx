// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { useStage } from '@/components/library/stage';
import { TopRow } from '@/components/shell/TopRow';
import { WideFrame } from '@/components/shell/WideFrame';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { LiveFriendItem } from '@/types/api';

const listenAlong = vi.hoisted(() => ({
  active: false,
  status: 'synced',
  target: null as { user_name: string; user_uri: string; playing: boolean } | null,
}));
vi.mock('@/headless', () => ({ useListenAlongState: () => listenAlong }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const friend = (name: string) =>
  ({
    user_uri: `spotify:user:${name}`,
    user_name: name,
    user_image_url: null,
    playing: true,
    track_uri: 'spotify:track:a',
    track_name: 'Song',
    all_artists: 'Artist',
    cover_url: null,
  }) as LiveFriendItem;

let host: HTMLDivElement;
let root: Root;
const open = vi.fn();
const onNavigate = vi.fn();
const onSelectSection = vi.fn();
const onCloseOver = vi.fn();

const render = (children: ReactNode, friends: string[] = []) =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: null, refreshTick: 0, open, showRebuilt: vi.fn() }}
        people={{ liveFriends: friends.map(friend), friends: [], avatarMap: {} }}
      >
        <TooltipProvider>{children}</TooltipProvider>
      </LibraryProvider>,
    ),
  );
const row = (props: Partial<ComponentProps<typeof TopRow>> = {}) => (
  <TopRow
    activeTab="library"
    activeSection="library"
    party={null}
    jamListeners={null}
    arrows={{ canGoBack: false, canGoForward: false, onBack: vi.fn(), onForward: vi.fn() }}
    search={{ text: '', onSearch: vi.fn(), isWanted: false, onFocused: vi.fn() }}
    settingsOpen={false}
    settingsShortcut="⌘,"
    updateNotice={null}
    account={null}
    onSelectSection={onSelectSection}
    onNavigate={onNavigate}
    onOpenSettings={vi.fn()}
    {...props}
  />
);
const buttons = (inside: string) => [
  ...host.querySelectorAll<HTMLButtonElement>(`${inside} button`),
];
const click = (el: Element | undefined) =>
  act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

beforeEach(() => {
  Object.assign(listenAlong, { active: false, target: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe('the row above the pages', () => {
  const words = () =>
    buttons('nav').map((el) => [...el.children].map((part) => part.firstChild?.textContent).join(' '));

  it('has the sections, and says which one is open', async () => {
    await render(row());
    expect(words()).toEqual(['Home', 'Friends', 'Library', 'You']);
    expect(host.querySelector('nav [aria-current="page"]')?.textContent).toContain('Library');
    await click(buttons('nav')[1]);
    expect(onSelectSection).toHaveBeenCalledWith('friends');
  });

  it('is the way to a Jam and to listening along while they run', async () => {
    Object.assign(listenAlong, {
      active: true,
      target: { user_name: 'kiki', user_uri: 'spotify:user:kiki', playing: true },
    });
    await render(row({ jamListeners: 3 }));
    expect(words().slice(4, 6)).toEqual(['Jam 3 people', expect.stringContaining('With kiki')]);
    await click(buttons('nav')[4]);
    expect(onNavigate).toHaveBeenCalledWith('jam');
    await click(buttons('nav')[5]);
    expect(open).toHaveBeenCalledWith('spotify:user:kiki');
  });

  it('shows who plays, and leads to all of them where there are too many', async () => {
    await render(row(), ['a', 'b', 'c', 'd', 'e']);
    const faces = buttons('[role="group"]');
    expect(faces.map((el) => el.getAttribute('aria-label'))).toEqual([
      'Open a, playing Song',
      'Open b, playing Song',
      'Open c, playing Song',
      '2 more playing, open Friends',
    ]);
    await click(faces[1]);
    expect(open).toHaveBeenCalledWith('spotify:user:b');
    await click(faces[3]);
    expect(onNavigate).toHaveBeenCalledWith('profiles');
  });
});

describe('the frame without panels', () => {
  function Page() {
    return useStage() ? 'on stage' : 'small';
  }
  const frame = (props: Partial<ComponentProps<typeof WideFrame>> = {}) => (
    <WideFrame
      top="top"
      page={<Page />}
      isContainer
      over={null}
      onCloseOver={onCloseOver}
      cover={null}
      {...props}
    />
  );

  it('gives the page a stage', async () => {
    await render(frame());
    expect(host.querySelector('main')?.textContent).toBe('on stage');
  });

  it('puts the queue away with Escape and with a press beside it', async () => {
    await render(frame({ over: 'queue' }));
    expect(host.querySelector('aside')?.textContent).toBe('queue');
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await click(host.querySelector('aside')!.previousElementSibling!);
    expect(onCloseOver).toHaveBeenCalledTimes(2);
  });

  it('leaves nothing below the lyrics to reach', async () => {
    await render(frame({ cover: 'lyrics' }));
    expect(host.querySelector('main')!.closest('[inert]')).not.toBeNull();
  });
});
