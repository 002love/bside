// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { useEntryMenu } from '@/components/library/edit/folderMenu';
import type { Thing } from '@/components/library/useThingEntries';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const playerHook = vi.fn(() => ({
  track: null,
  isPlaying: false,
  isPaused: true,
  contextUri: null,
  play: vi.fn(),
  togglePlay: vi.fn(),
  queueAll: vi.fn(async () => null),
}));

vi.mock('@/headless', () => ({
  usePlayerState: () => playerHook(),
  useListenAlongState: () => ({ isFollowing: () => false, toggle: vi.fn() }),
}));

const ALBUM: Thing = {
  uri: 'spotify:album:1',
  name: 'Blonde',
  imageUrl: null,
  isKept: false,
};

let root: Root;
let box: HTMLElement;

function Host({ thing }: { thing: Thing }) {
  const { openAt, menu } = useEntryMenu();
  return (
    <>
      <button type="button" onContextMenu={(event) => openAt(event, thing)}>
        Open
      </button>
      {menu}
    </>
  );
}

const renderHost = (tick = 0) =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: null, refreshTick: tick, open: () => {}, showRebuilt: () => {} }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <Host thing={ALBUM} />
      </LibraryProvider>,
    ),
  );

beforeEach(() => {
  vi.useFakeTimers();
  playerHook.mockClear();
  const phone = { matches: true, addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal('matchMedia', () => phone);
  vi.stubGlobal('fetch', async () => Response.json({ entries: [], albums: [], artists: [] }));
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useEntryMenu on phones', () => {
  it('unmounts ThingContextMenu after the close exit animation completes', async () => {
    await renderHost(0);
    expect(playerHook).not.toHaveBeenCalled();

    await act(async () => {
      box
        .querySelector('button')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(playerHook).toHaveBeenCalled();

    const copyBtn = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('Copy link'),
    )!;
    await act(async () => copyBtn.click());

    // Wait for exit animation / fallback cleanup.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    playerHook.mockClear();

    // Re-rendering the host does not invoke ThingContextMenu hooks once unmounted.
    await renderHost(1);
    expect(playerHook).not.toHaveBeenCalled();
  });

  it('keeps a re-opened menu alive if opened before the prior exit finishes', async () => {
    await renderHost(0);
    const trigger = () =>
      act(async () => {
        box
          .querySelector('button')!
          .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });

    await trigger();
    const copyBtn = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('Copy link'),
    )!;
    await act(async () => copyBtn.click());

    // Re-open after 100ms (before the 400ms fallback elapses).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await trigger();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });
});
