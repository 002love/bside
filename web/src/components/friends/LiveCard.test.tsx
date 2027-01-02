// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BehindFullscreenProvider } from '@/hooks/behindFullscreen';
import type { LiveFriendItem } from '@/types/api';
import { LiveCard } from './LiveCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/headless', async (original) => ({
  ...(await original<object>()),
  useListenAlongState: () => ({ isFollowing: () => false, toggle: vi.fn() }),
  usePlayerState: () => ({ track: null, isPlaying: false, isPaused: false }),
}));

const STARTED = 1_000_000;
const maya = {
  user_uri: 'spotify:user:maya',
  user_name: 'maya',
  track_uri: 'spotify:track:frost',
  track_name: 'The Frost',
  all_artists: 'Mitski',
  cover_url: null,
  timestamp_ms: STARTED,
  duration_ms: 200_000,
} as unknown as LiveFriendItem;

let container: HTMLDivElement;
let root: Root;
const onOpenFriend = vi.fn();

const render = (friend: LiveFriendItem, now: number) =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <LiveCard
          friend={friend}
          avatarUrl={null}
          now={now}
          onOpenFriend={onOpenFriend}
          onContextMenu={() => {}}
        />
      </TooltipProvider>,
    ),
  );
const ringOffset = () =>
  container.querySelector<SVGCircleElement>('circle[stroke-dasharray="100"]')?.getAttribute('stroke-dashoffset');

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  onOpenFriend.mockReset();
});

it('says who is playing what and opens the friend', async () => {
  await render(maya, STARTED);
  expect(container.querySelector('h3')?.textContent).toBe('maya');
  expect([...container.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
    'The Frost',
    'Mitski',
  ]);
  await act(async () => container.querySelector<HTMLElement>('h3 button')?.click());
  expect(onOpenFriend).toHaveBeenCalledWith('spotify:user:maya');
});

it('fills the ring around the label as the song plays', async () => {
  await render(maya, STARTED + 50_000);
  expect(Number(ringOffset())).toBeCloseTo(75, 1);
  await render(maya, STARTED + 900_000);
  expect(Number(ringOffset())).toBeCloseTo(0, 1);
});

it('ticks its progress ring internally when no explicit clock is passed', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(STARTED + 20_000);
  try {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <LiveCard
            friend={maya}
            avatarUrl={null}
            onOpenFriend={onOpenFriend}
            onContextMenu={() => {}}
          />
        </TooltipProvider>,
      ),
    );
    expect(Number(ringOffset())).toBeCloseTo(90, 1);

    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(Number(ringOffset())).toBeCloseTo(80, 1);
  } finally {
    vi.useRealTimers();
  }
});

it('pauses its internal 1Hz live clock while behind fullscreen and snaps forward on reveal', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(STARTED + 20_000);
  try {
    const show = (behind: boolean) =>
      act(async () =>
        root.render(
          <BehindFullscreenProvider value={behind}>
            <TooltipProvider>
              <LiveCard
                friend={maya}
                avatarUrl={null}
                onOpenFriend={onOpenFriend}
                onContextMenu={() => {}}
              />
            </TooltipProvider>
          </BehindFullscreenProvider>,
        ),
      );

    await show(false);
    expect(Number(ringOffset())).toBeCloseTo(90, 1);

    await show(true);
    await act(async () => {
      vi.advanceTimersByTime(40_000);
    });
    // Frozen while behind fullscreen (no 1Hz ticks).
    expect(Number(ringOffset())).toBeCloseTo(90, 1);

    // Snaps straight to 60s elapsed (30% -> dashoffset 70) when revealed.
    await show(false);
    expect(Number(ringOffset())).toBeCloseTo(70, 1);
  } finally {
    vi.useRealTimers();
  }
});
