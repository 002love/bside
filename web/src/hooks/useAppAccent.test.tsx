// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPaletteFromHsl, type AccentPalette } from '@/lib/extractColor';
import { restoreAppAccent, useAppAccent } from './useAppAccent';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GREEN = buildPaletteFromHsl(120, 0.6, 0.5);
const BLUE = buildPaletteFromHsl(220, 0.6, 0.5);
const pending = new Map<string, (palette: AccentPalette | null) => void>();

vi.mock('@/lib/extractColor', async (original) => ({
  ...(await original<typeof import('@/lib/extractColor')>()),
  extractPalette: (url: string) =>
    new Promise<AccentPalette | null>((resolve) => pending.set(url, resolve)),
}));

const shown = () => document.documentElement.style.getPropertyValue('--accent-ember');

function Probe({ cover }: { cover: string | null }) {
  useAppAccent(cover);
  return null;
}

let root: Root;
const play = (cover: string | null) => act(async () => root.render(<Probe cover={cover} />));
const extracted = (cover: string, palette: AccentPalette | null) =>
  act(async () => {
    pending.get(cover)?.(palette);
    await Promise.resolve();
    vi.runAllTimers();
  });

describe('useAppAccent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    root = createRoot(document.createElement('div'));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('style');
    window.localStorage.clear();
    pending.clear();
  });

  it('leaves the default color until something plays', async () => {
    await play(null);
    expect(shown()).toBe('');
  });

  it('takes the color of the cover and keeps it when the player is empty', async () => {
    await play('a.jpg');
    await extracted('a.jpg', GREEN);
    expect(shown()).toBe(GREEN.accent);
    await play(null);
    expect(shown()).toBe(GREEN.accent);
  });

  it('keeps the last color when a cover has none', async () => {
    await play('a.jpg');
    await extracted('a.jpg', GREEN);
    await play('broken.jpg');
    await extracted('broken.jpg', null);
    expect(shown()).toBe(GREEN.accent);
  });

  it('ignores a slow cover once the next track is on', async () => {
    await play('slow.jpg');
    await play('b.jpg');
    await extracted('b.jpg', BLUE);
    await extracted('slow.jpg', GREEN);
    expect(shown()).toBe(BLUE.accent);
  });

  it('starts with the color of last time', async () => {
    await play('b.jpg');
    await extracted('b.jpg', BLUE);
    document.documentElement.removeAttribute('style');
    restoreAppAccent();
    expect(shown()).toBe(BLUE.accent);
  });

  it('writes on strong squares in the ink that can be read on them', async () => {
    const ink = () => document.documentElement.style.getPropertyValue('--heat-ink-3');
    await play('yellow.jpg');
    await extracted('yellow.jpg', buildPaletteFromHsl(55, 0.8, 0.5));
    expect(ink()).toBe('var(--ink-on-accent)');
    await play('b.jpg');
    await extracted('b.jpg', BLUE);
    expect(ink()).toBe('#ffffff');
  });

  it('does not put anything but a color into the page', () => {
    window.localStorage.setItem('bside:accent', 'url(https://example.com)');
    restoreAppAccent();
    expect(shown()).toBe('');
  });

  it('defers :root accent writes via requestIdleCallback and cancels stale pending writes', async () => {
    const callbacks = new Map<number, IdleRequestCallback>();
    let nextId = 1;
    const cancelSpy = vi.fn((id: number) => {
      callbacks.delete(id);
    });
    vi.stubGlobal('requestIdleCallback', (cb: IdleRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelIdleCallback', cancelSpy);

    await play('a.jpg');
    await act(async () => {
      pending.get('a.jpg')?.(GREEN);
      await Promise.resolve();
    });
    // Not written synchronously — deferred until browser idle
    expect(shown()).toBe('');

    // Switching covers cancels the queued idle write
    await play('b.jpg');
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.get('b.jpg')?.(BLUE);
      await Promise.resolve();
    });
    expect(shown()).toBe('');

    await act(async () => {
      for (const cb of callbacks.values()) {
        cb({ didTimeout: false, timeRemaining: () => 50 });
      }
    });
    expect(shown()).toBe(BLUE.accent);
  });
});
