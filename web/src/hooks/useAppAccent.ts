import { useEffect } from 'react';
import { extractPalette, luminance } from '@/lib/extractColor';

const STORAGE_KEY = 'bside:accent';
const RGB = /^rgb\((\d{1,3}), (\d{1,3}), (\d{1,3})\)$/;
/** From here on, black is easier to read than white on --heat-3 (a mix of 70% accent). */
const BRIGHT_ACCENT = 0.4;

function paint(accent: string) {
  const channels = RGB.exec(accent);
  if (!channels) return;
  const [, r, g, b] = channels.map(Number);
  const { style } = document.documentElement;
  style.setProperty('--accent-ember', accent);
  style.setProperty(
    '--heat-ink-3',
    luminance([r, g, b]) > BRIGHT_ACCENT ? 'var(--ink-on-accent)' : '#ffffff',
  );
}

/** Starts with the color the app was closed with. Call before the first render, so the default never flashes up. */
export function restoreAppAccent() {
  try {
    const accent = window.localStorage.getItem(STORAGE_KEY);
    if (accent) paint(accent);
  } catch {
    // Storage can be blocked: the default accent stays.
  }
}

const ACCENT_IDLE_TIMEOUT_MS = 120;

function scheduleAccentPaint(fn: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(() => fn(), { timeout: ACCENT_IDLE_TIMEOUT_MS });
    return () => window.cancelIdleCallback?.(id);
  }
  const id = window.requestAnimationFrame(() => fn());
  return () => window.cancelAnimationFrame(id);
}

/**
 * Gives the whole app the color of the cover in the player: switches, charts, bars, selected
 * things (`--accent-ember` and everything index.css derives from it). Without a cover, or when
 * it can't be read, the last color stays.
 */
export function useAppAccent(coverUrl: string | null | undefined) {
  useEffect(() => {
    if (!coverUrl) return;
    let active = true;
    let cancelScheduled: (() => void) | null = null;

    void extractPalette(coverUrl).then((palette) => {
      if (!active || !palette) return;
      cancelScheduled = scheduleAccentPaint(() => {
        if (!active) return;
        paint(palette.accent);
        try {
          window.localStorage.setItem(STORAGE_KEY, palette.accent);
        } catch {
          // Only this window keeps the color then.
        }
      });
    });

    return () => {
      active = false;
      cancelScheduled?.();
    };
  }, [coverUrl]);
}
