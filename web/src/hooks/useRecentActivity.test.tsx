// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRecentActivity } from './useRecentActivity';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const IDLE_MS = 3_000;

let host: HTMLDivElement;
let root: Root;

function Probe() {
  const active = useRecentActivity(IDLE_MS);
  return <div data-active={String(active)} />;
}

const isActive = () => host.firstElementChild?.getAttribute('data-active') === 'true';

function dispatchPointer(
  type: 'pointermove' | 'pointerdown' | 'pointerover',
  clientX: number,
  clientY: number,
  pointerType = 'mouse',
) {
  const event = new MouseEvent(type, { bubbles: true, clientX, clientY });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  window.dispatchEvent(event);
}

beforeEach(async () => {
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('useRecentActivity', () => {
  it('stays hidden when the browser reports pointermove at the same coordinates', async () => {
    expect(isActive()).toBe(true);

    await act(async () => dispatchPointer('pointermove', 240, 320));
    await act(async () => vi.advanceTimersByTime(IDLE_MS));
    expect(isActive()).toBe(false);

    // Lyrics moving under a stationary cursor trigger synthetic pointermove at the same spot.
    await act(async () => dispatchPointer('pointermove', 240, 320));
    expect(isActive()).toBe(false);

    // Real pointer movement wakes the chrome again.
    await act(async () => dispatchPointer('pointermove', 245, 320));
    expect(isActive()).toBe(true);
  });

  it('records the final pointer coordinates even inside the throttle window', async () => {
    await act(async () => dispatchPointer('pointermove', 100, 100));
    await act(async () => vi.advanceTimersByTime(50));
    await act(async () => dispatchPointer('pointermove', 200, 250));

    await act(async () => vi.advanceTimersByTime(IDLE_MS));
    expect(isActive()).toBe(false);

    await act(async () => dispatchPointer('pointermove', 200, 250));
    expect(isActive()).toBe(false);
  });

  it('seeds the pointer position from pointerover while active and from pointerdown', async () => {
    await act(async () => dispatchPointer('pointerover', 400, 300));
    await act(async () => vi.advanceTimersByTime(IDLE_MS));
    expect(isActive()).toBe(false);

    await act(async () => dispatchPointer('pointermove', 400, 300));
    expect(isActive()).toBe(false);

    await act(async () => dispatchPointer('pointerdown', 420, 310));
    expect(isActive()).toBe(true);

    await act(async () => vi.advanceTimersByTime(IDLE_MS));
    expect(isActive()).toBe(false);

    await act(async () => dispatchPointer('pointermove', 420, 310));
    expect(isActive()).toBe(false);
  });

  it('wakes on touch input without forgetting where the mouse cursor rests', async () => {
    await act(async () => dispatchPointer('pointermove', 240, 320, 'mouse'));
    await act(async () => vi.advanceTimersByTime(IDLE_MS));
    expect(isActive()).toBe(false);

    await act(async () => dispatchPointer('pointerdown', 50, 50, 'touch'));
    expect(isActive()).toBe(true);

    await act(async () => vi.advanceTimersByTime(IDLE_MS));
    expect(isActive()).toBe(false);

    await act(async () => dispatchPointer('pointermove', 240, 320, 'mouse'));
    expect(isActive()).toBe(false);
  });

  it('wakes on keyboard input', async () => {
    await act(async () => vi.advanceTimersByTime(IDLE_MS));
    expect(isActive()).toBe(false);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(isActive()).toBe(true);
  });
});
