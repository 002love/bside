// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SleepTimerPopover } from '@/components/SleepTimerPopover';
import type { UseSleepTimerResult } from '@/hooks/useSleepTimer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockIsPhone = false;

vi.mock('@/hooks/useIsPhone', () => ({
  useIsPhone: () => mockIsPhone,
}));

function makeSleepTimer(overrides: Partial<UseSleepTimerResult> = {}): UseSleepTimerResult {
  return {
    state: null,
    active: false,
    mode: null,
    remainingMs: null,
    pending: false,
    error: null,
    setDuration: vi.fn().mockResolvedValue({
      active: true,
      mode: 'duration',
      ends_at_ms: Date.now() + 15 * 60_000,
      remaining_ms: 15 * 60_000,
      duration_ms: 15 * 60_000,
      track_uri: null,
      track_name: null,
      updated_at_ms: Date.now(),
    }),
    setEndOfTrack: vi.fn().mockResolvedValue({
      active: true,
      mode: 'end_of_track',
      ends_at_ms: null,
      remaining_ms: null,
      duration_ms: null,
      track_uri: 'spotify:track:1',
      track_name: 'Midnight',
      updated_at_ms: Date.now(),
    }),
    cancel: vi.fn().mockResolvedValue({
      active: false,
      mode: null,
      ends_at_ms: null,
      remaining_ms: null,
      duration_ms: null,
      track_uri: null,
      track_name: null,
      updated_at_ms: Date.now(),
    }),
    clearError: vi.fn(),
    ...overrides,
  };
}

describe('SleepTimerPopover', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mockIsPhone = false;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders presets and custom input in desktop popover and triggers duration selection', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const anchorRef = createRef<HTMLButtonElement>();
    (anchorRef as { current: HTMLButtonElement | null }).current = anchor;

    const sleepTimer = makeSleepTimer();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <SleepTimerPopover
          open
          onClose={onClose}
          anchorRef={anchorRef}
          sideOffset={8}
          sleepTimer={sleepTimer}
          hasTrack
          accentColor="#c8b6ff"
        />,
      );
    });

    const dialog = document.body.querySelector('[role="dialog"][aria-label="Sleep timer"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.classList.contains('bside-popover')).toBe(true);

    const buttons = Array.from(dialog!.querySelectorAll('button'));
    const btn30 = buttons.find((b) => b.textContent?.includes('30 minutes'));
    expect(btn30).toBeDefined();

    await act(async () => {
      btn30!.click();
    });

    expect(sleepTimer.setDuration).toHaveBeenCalledWith(30);
    expect(onClose).toHaveBeenCalledTimes(1);
    anchor.remove();
  });

  it('shows active countdown and cancels timer when Cancel is clicked', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const anchorRef = createRef<HTMLButtonElement>();
    (anchorRef as { current: HTMLButtonElement | null }).current = anchor;

    const sleepTimer = makeSleepTimer({
      active: true,
      mode: 'duration',
      remainingMs: 14 * 60_000 + 32_000,
      state: {
        active: true,
        mode: 'duration',
        ends_at_ms: Date.now() + 14 * 60_000 + 32_000,
        remaining_ms: 14 * 60_000 + 32_000,
        duration_ms: 15 * 60_000,
        track_uri: null,
        track_name: null,
        updated_at_ms: Date.now(),
      },
    });
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <SleepTimerPopover
          open
          onClose={onClose}
          anchorRef={anchorRef}
          sideOffset={8}
          sleepTimer={sleepTimer}
          hasTrack
          accentColor="#c8b6ff"
        />,
      );
    });

    const dialog = document.body.querySelector('[role="dialog"][aria-label="Sleep timer"]')!;
    expect(dialog.textContent).toContain('14:32');

    const cancelBtn = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Cancel',
    );
    expect(cancelBtn).toBeDefined();

    await act(async () => {
      cancelBtn!.click();
    });

    expect(sleepTimer.cancel).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    anchor.remove();
  });

  it('renders inside Sheet on phones', async () => {
    mockIsPhone = true;
    const anchorRef = createRef<HTMLButtonElement>();
    const sleepTimer = makeSleepTimer();

    await act(async () => {
      root.render(
        <SleepTimerPopover
          open
          onClose={vi.fn()}
          anchorRef={anchorRef}
          sideOffset={8}
          sleepTimer={sleepTimer}
          hasTrack
          accentColor="#c8b6ff"
        />,
      );
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain('Sleep timer');
    expect(dialog!.textContent).toContain('End of track');
  });

  it('keeps typed minutes when it is closed and opened again', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const sleepTimer = makeSleepTimer();
    const show = (open: boolean) =>
      act(async () =>
        root.render(
          <SleepTimerPopover
            open={open}
            onClose={() => {}}
            anchorRef={{ current: anchor }}
            sideOffset={8}
            sleepTimer={sleepTimer}
            hasTrack
            accentColor="#c8b6ff"
          />,
        ),
      );
    const input = () =>
      document.body.querySelector<HTMLInputElement>('input[aria-label="Custom minutes"]');

    await show(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), '25');
      input()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await show(false);
    await show(true);
    expect(input()!.value).toBe('25');
    anchor.remove();
  });
});
