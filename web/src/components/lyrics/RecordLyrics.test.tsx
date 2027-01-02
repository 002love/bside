// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordLyrics, type RecordSong } from './RecordLyrics';
import { DEFAULT_LYRICS_PREFS, updateLyricsPrefs } from '@/lib/lyricsPrefs';
import type { TrackLyrics } from '@/types/player';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LYRICS: TrackLyrics = {
  track_uri: 'spotify:track:one',
  sync_type: 'synced',
  cached: false,
  lines: [
    { start_time_ms: 8_000, end_time_ms: 11_000, text: 'Static fades' },
    { start_time_ms: 12_000, end_time_ms: 15_000, text: 'Hold the rhythm' },
    { start_time_ms: 40_000, text: 'After the solo' },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Element.prototype.scrollTo = () => {};
  updateLyricsPrefs({ ...DEFAULT_LYRICS_PREFS, look: 'record' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
});

const SONG = { uri: 'spotify:track:one', name: 'Borderline', artists: 'Tame Impala', coverUrl: null };

async function show(
  positionMs: number,
  lyrics: TrackLyrics | null = LYRICS,
  song: RecordSong = SONG,
  imageUrl: string | null = null,
) {
  await act(async () =>
    root.render(
      <RecordLyrics
        song={song}
        face={{ name: 'Robin', imageUrl }}
        progress={0.4}
        color="rgb(1, 2, 3)"
        lyrics={lyrics}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        positionMs={positionMs}
        isActivelyPlaying={false}
        isBuffering={false}
        canSeek
        onSeek={vi.fn()}
      />,
    ),
  );
}

const hero = () => [...container.querySelectorAll('.lyrics-record-word')].map((w) => w.textContent).join('');
const room = () => container.querySelector('.lyrics-record-room')!;
const wheel = () =>
  act(async () => void room().dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 80 })));

describe('RecordLyrics', () => {
  it('sizes the progress ring from the label before scaling it around the center', async () => {
    await show(9_000);
    const ring = container.querySelector('.lyrics-record-face > svg')!;
    expect(ring.classList.contains('inset-0')).toBe(true);
    expect(ring.classList.contains('size-full')).toBe(true);
  });

  it.each([null, 'https://example.com/missing.jpg'])(
    'shows the generated avatar inside the spinning label when the photo is unavailable (%s)',
    async (imageUrl) => {
      await show(9_000, LYRICS, SONG, imageUrl);
      const label = container.querySelector('.lyrics-record-spin')!;
      if (imageUrl) {
        const photo = label.querySelector(':scope > img.absolute.inset-0')!;
        act(() => void photo.dispatchEvent(new Event('error')));
      }
      expect(label.querySelector('svg[role="img"]')?.getAttribute('aria-label')).toBe('Robin');
    },
  );

  it('shows the line being sung and the one after it', async () => {
    await show(9_000);
    expect(hero()).toBe('Static fades');
    expect(container.textContent).toContain('Hold the rhythm');
    expect(container.textContent).not.toContain('After the solo');
  });

  it("has bside's own cover for what the DJ says", async () => {
    const clip = { ...SONG, uri: 'spotify:media:0000000000000000000000', coverUrl: 'https://example.com/dj.png' };
    await show(0, null, clip);
    expect(container.querySelector('svg.dj-orb')).not.toBeNull();
    expect(container.innerHTML).not.toContain('dj.png');
    await show(0, null, { ...SONG, coverUrl: 'https://example.com/song.jpg' });
    expect(container.querySelector('svg.dj-orb')).toBeNull();
  });

  it('lets a line leave from its place without touching the styles of the page', async () => {
    const places = { offsetTop: 40, offsetLeft: 6 };
    const before = Object.keys(places).map(
      (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)!] as const,
    );
    for (const [name, value] of Object.entries(places)) {
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
    }
    const added: string[] = [];
    const observer = new MutationObserver((changes) => {
      for (const { addedNodes } of changes) added.push(...[...addedNodes].map((node) => node.nodeName));
    });
    observer.observe(document.head, { childList: true });

    try {
      await show(9_000);
      const leaving = container.querySelector('.lyrics-record-word')!.closest('div')!;
      expect(leaving.style.position).toBe('');
      await show(13_000);
      expect(hero()).toContain('Hold the rhythm');
      expect(leaving.isConnected).toBe(true);
      expect(leaving.style.position).toBe('absolute');
      expect([leaving.style.top, leaving.style.left]).toEqual(['40px', '6px']);
      // WebKit paints everything on the page again when a <style> goes, a few times for every line.
      expect(added).toEqual([]);

      // Somebody goes back while it is still leaving.
      await show(9_000);
      expect(leaving.isConnected).toBe(true);
      expect(leaving.style.position).toBe('');
    } finally {
      observer.disconnect();
      for (const [name, descriptor] of before) {
        Object.defineProperty(HTMLElement.prototype, name, descriptor);
      }
    }
  });

  it('brings the record in while nobody sings', async () => {
    await show(13_000);
    expect(room().hasAttribute('data-break')).toBe(false);
    await show(20_000);
    expect(room().hasAttribute('data-break')).toBe(true);
  });

  it('shows the whole text to somebody who scrolls', async () => {
    await show(9_000);
    await wheel();
    expect(container.querySelectorAll('.lyrics-scroll button')).toHaveLength(3);
    // The next song begins with its line again.
    await show(9_000, {
      ...LYRICS,
      track_uri: 'spotify:track:two',
      lines: [{ start_time_ms: 1_000, text: 'Another song' }],
    });
    expect(hero()).toContain('Another song');
  });

  it('shows lyrics without times as a text', async () => {
    await show(9_000, {
      ...LYRICS,
      sync_type: 'unsynced',
      lines: [{ start_time_ms: null, text: 'One' }, { start_time_ms: null, text: 'Two' }],
    });
    expect(container.querySelector('.lyrics-scroll')?.textContent).toContain('OneTwo');
    expect(room().hasAttribute('data-break')).toBe(false);
  });

  it('says that there are no lyrics', async () => {
    await show(9_000, null);
    expect(container.textContent).toContain('No lyrics for this one');
  });

  it('fits overflowing hero lines with binary search in at most 5 layout checks', async () => {
    let heightReads = 0;
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const origScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
    const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');

    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('lyrics-record-words') ? 500 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.tagName === 'P' && this.style.fontSize) {
          heightReads += 1;
          // Fit only when fontSize <= 0.45em (step 7 of 0.88^k from base scale 1.0).
          const em = parseFloat(this.style.fontSize);
          return em <= 0.45 ? 300 : 600;
        }
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => 200 });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 200 });

    try {
      await show(9_000, {
        ...LYRICS,
        lines: [{ start_time_ms: 8_000, text: 'A long line that needs several shrink steps' }],
      });
      const p = container.querySelector<HTMLParagraphElement>('.lyrics-record-words p')!;
      const fitted = parseFloat(p.style.fontSize);
      // Must fit (<= 0.45em), while one step larger would overflow (> 0.45em).
      expect(fitted).toBeLessThanOrEqual(0.45);
      expect(fitted / 0.88).toBeGreaterThan(0.45);
      // Binary search instead of linear scan (step 7 would have taken 8 checks linearly).
      expect(heightReads).toBeLessThanOrEqual(5);

      // Revisiting the exact same chorus line at the same container size hits the font-fit cache
      // with zero additional layout measurements while applying the identical fitted fontSize.
      const repeatedLyrics: TrackLyrics = {
        ...LYRICS,
        lines: [
          { start_time_ms: 8_000, text: 'A long line that needs several shrink steps' },
          { start_time_ms: 14_000, text: 'Short bridge' },
          { start_time_ms: 20_000, text: 'A long line that needs several shrink steps' },
        ],
      };
      await show(9_000, repeatedLyrics);
      await show(15_000, repeatedLyrics);
      heightReads = 0;
      await show(21_000, repeatedLyrics);
      expect(heightReads).toBe(0);
      expect(parseFloat(container.querySelector<HTMLParagraphElement>('.lyrics-record-words p')!.style.fontSize)).toBe(
        fitted,
      );
    } finally {
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
      if (origScrollWidth) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', origScrollWidth);
      if (origClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth);
    }
  });

  it('keeps a single lifted ResizeObserver across lyric line changes', async () => {
    let createdObservers = 0;
    const origResizeObserver = globalThis.ResizeObserver;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor() {
          createdObservers += 1;
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      await show(9_000);
      expect(createdObservers).toBe(1);
      await show(13_000);
      await show(41_000);
      expect(createdObservers).toBe(1);
    } finally {
      if (origResizeObserver) vi.stubGlobal('ResizeObserver', origResizeObserver);
      else vi.unstubAllGlobals();
    }
  });
});
