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

  it('recovers from 0x0 initial layout without caching MAX_SHRINKS and isolates cache by room size and place', async () => {
    let wordsW = 0;
    let wordsH = 0;
    let roomW = 0;
    let roomH = 0;
    let fitThresholdEm = 0.65;
    let heightReads = 0;
    let resizeCb: ResizeObserverCallback | null = null;

    const origResizeObserver = globalThis.ResizeObserver;
    const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const origScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');

    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCb = cb;
        }
        observe() {}
        disconnect() {
          resizeCb = null;
        }
      },
    );
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains('lyrics-record-words')) return wordsW;
        if (this.classList.contains('lyrics-record-room')) return roomW;
        return wordsW;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains('lyrics-record-words')) return wordsH;
        if (this.classList.contains('lyrics-record-room')) return roomH;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.tagName === 'P' && this.style.fontSize) {
          heightReads += 1;
          const em = parseFloat(this.style.fontSize);
          return em <= fitThresholdEm ? 250 : 600;
        }
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get: () => wordsW,
    });

    const oneLineLyrics: TrackLyrics = {
      ...LYRICS,
      lines: [{ start_time_ms: 8_000, text: 'A long hero line whose --hero depends on the room' }],
    };
    const renderWithPlace = async (place: string) => {
      await act(async () =>
        root.render(
          <RecordLyrics
            song={SONG}
            face={{ name: 'Robin', imageUrl: null }}
            progress={0.4}
            color="rgb(1, 2, 3)"
            lyrics={oneLineLyrics}
            loading={false}
            error={null}
            onRetry={vi.fn()}
            positionMs={9_000}
            isActivelyPlaying={false}
            isBuffering={false}
            canSeek
            onSeek={vi.fn()}
            place={place}
          />,
        ),
      );
    };

    try {
      // 1. Mount while words box is unmeasured (0x0): skips shrink search & never caches MAX_SHRINKS.
      await renderWithPlace('cover');
      expect(heightReads).toBe(0);

      // 2. Layout finishes to 484x576 inside 1280x800 room and ResizeObserver notifies: Hero fits cleanly.
      wordsW = 484;
      wordsH = 576;
      roomW = 1280;
      roomH = 800;
      fitThresholdEm = 0.65;
      await act(async () => resizeCb?.([], {} as ResizeObserver));
      const p = () => container.querySelector<HTMLParagraphElement>('.lyrics-record-words p')!;
      const fittedAt1280 = parseFloat(p().style.fontSize);
      expect(heightReads).toBeGreaterThan(0);
      expect(fittedAt1280).toBeLessThanOrEqual(0.65);
      expect(fittedAt1280 / 0.88).toBeGreaterThan(0.65);

      // 3. Same words box (484x576), DIFFERENT enclosing .lyrics-record-room (1440x900 -> larger --hero):
      // must miss cache and re-measure to the tighter fit!
      heightReads = 0;
      roomW = 1440;
      roomH = 900;
      fitThresholdEm = 0.45;
      await act(async () => resizeCb?.([], {} as ResizeObserver));
      const fittedAt1440 = parseFloat(p().style.fontSize);
      expect(heightReads).toBeGreaterThan(0);
      expect(fittedAt1440).toBeLessThanOrEqual(0.45);
      expect(fittedAt1440).toBeLessThan(fittedAt1280);

      // 4. Same words box and room dimensions, DIFFERENT `place` ('split beside'): must miss cache and re-measure.
      heightReads = 0;
      fitThresholdEm = 0.35;
      await renderWithPlace('split beside');
      const fittedBeside = parseFloat(p().style.fontSize);
      expect(heightReads).toBeGreaterThan(0);
      expect(fittedBeside).toBeLessThanOrEqual(0.35);
      expect(fittedBeside).toBeLessThan(fittedAt1440);
    } finally {
      if (origResizeObserver) vi.stubGlobal('ResizeObserver', origResizeObserver);
      else vi.unstubAllGlobals();
      if (origClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth);
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
      if (origScrollWidth) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', origScrollWidth);
    }
  });

  it('snaps straight to the live line when returning from scroll browsing after crossing a cue with no new server report', async () => {
    vi.useFakeTimers();
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 1_200 });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 400 });

    // 3s spacing stays under LyricsView's 5s RETURN_AFTER_MS auto-return while crossing a cue during browsing.
    const threeLines: TrackLyrics = {
      track_uri: 'spotify:track:browse-resume',
      sync_type: 'synced',
      cached: false,
      lines: [
        { start_time_ms: 5_000, text: 'Line alpha' },
        { start_time_ms: 8_000, text: 'Line beta' },
        { start_time_ms: 11_000, text: 'Line gamma' },
      ],
    };

    try {
      const anchorAt = performance.now();
      await act(async () =>
        root.render(
          <RecordLyrics
            song={{ ...SONG, uri: threeLines.track_uri }}
            face={{ name: 'Robin', imageUrl: null }}
            progress={0.1}
            color="rgb(1, 2, 3)"
            lyrics={threeLines}
            loading={false}
            error={null}
            onRetry={vi.fn()}
            positionMs={6_000}
            positionAt={anchorAt}
            isActivelyPlaying
            isBuffering={false}
            canSeek
            onSeek={vi.fn()}
          />,
        ),
      );
      expect(hero()).toBe('Line alpha');

      // Advance +3s (to 9s) so RecordLyrics's own cue timer populates ticked -> Line beta.
      await act(async () => vi.advanceTimersByTime(3_000));
      expect(hero()).toContain('Line beta');

      // Scroll to open full LyricsView (`showsText = true`, pausing RecordLyrics's own useSungLine).
      await wheel();
      expect(container.querySelector('.lyrics-scroll')).not.toBeNull();

      // Advance +3s (to 12s -> Line gamma, still < 5s RETURN_AFTER_MS) with NO new server report.
      await act(async () => vi.advanceTimersByTime(3_000));

      // Click "Back to the song": RecordLyrics resumes (`showsText = false`) directly at Line gamma
      // without ever mounting a stale Line beta <Hero> even for one commit.
      const addedHeroTexts: string[] = [];
      const collect = (records: MutationRecord[]) => {
        for (const { addedNodes } of records) {
          for (const node of addedNodes) {
            if (!(node instanceof Element)) continue;
            const p = node.matches('p[aria-live="off"]')
              ? node
              : node.querySelector('p[aria-live="off"]');
            if (p?.textContent) addedHeroTexts.push(p.textContent);
          }
        }
      };
      const observer = new MutationObserver(collect);
      observer.observe(container.querySelector('.lyrics-record-words')!, {
        childList: true,
        subtree: true,
      });
      const backBtn = [...container.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Back to the song'),
      )!;
      try {
        await act(async () => backBtn.click());
        collect(observer.takeRecords());
      } finally {
        observer.disconnect();
      }
      expect(addedHeroTexts).toEqual(['Line gamma']);
    } finally {
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      vi.useRealTimers();
    }
  });

  it('passes render-fresh clock to Hero SungText so paused seeks and mid-syllable resumes never read lagged refs', async () => {
    vi.useFakeTimers();
    const syllableLyrics: TrackLyrics = {
      track_uri: 'spotify:track:record-syllables',
      sync_type: 'synced',
      cached: false,
      lines: [
        {
          start_time_ms: 1_000,
          text: 'Hello world',
          syllables: [
            { start_time_ms: 1_000, end_time_ms: 1_500, text: 'Hel' },
            { start_time_ms: 1_500, end_time_ms: 2_000, text: 'lo ' },
            { start_time_ms: 2_000, end_time_ms: 2_600, text: 'world' },
          ],
        },
      ],
    };

    const nextFrames: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => nextFrames.push(frame));
    vi.stubGlobal('cancelAnimationFrame', () => {
      nextFrames.length = 0;
    });

    const renderRecord = async (positionMs: number, positionAt: number, isActivelyPlaying: boolean) => {
      await act(async () =>
        root.render(
          <RecordLyrics
            song={{ ...SONG, uri: syllableLyrics.track_uri }}
            face={{ name: 'Robin', imageUrl: null }}
            progress={0.1}
            color="rgb(1, 2, 3)"
            lyrics={syllableLyrics}
            loading={false}
            error={null}
            onRetry={vi.fn()}
            positionMs={positionMs}
            positionAt={positionAt}
            isActivelyPlaying={isActivelyPlaying}
            isBuffering={false}
            canSeek
            onSeek={vi.fn()}
          />,
        ),
      );
    };

    const spans = () => [...container.querySelectorAll<HTMLSpanElement>('.lyrics-record-word > span')];
    const places = () => spans().map((s) => s.style.backgroundPositionX);
    const transitions = () => spans().map((s) => s.style.transition);

    try {
      const t0 = performance.now();
      // Paused at 1_140 (+110 = 1_250 => 50% through "Hel" [1000, 1500]).
      await renderRecord(1_140, t0, false);
      expect(places()).toEqual(['50%', '100%', '100%']);

      // Same-line seek while paused to 1_590 (+110 = 1_700 => 40% through "lo " [1500, 2000]).
      await renderRecord(1_590, t0, false);
      expect(places()).toEqual(['0%', '60%', '100%']);
      expect(transitions()).toEqual(['', '', '']);

      // Resume after +200ms elapsed from t0 with pos=1_390 -> live 1_590 (+110 = 1_700 => 40%, restMs=300ms).
      await renderRecord(1_390, t0, false);
      await act(async () => vi.advanceTimersByTime(200));
      nextFrames.length = 0;
      await renderRecord(1_390, t0, true);
      expect(places()).toEqual(['0%', '60%', '100%']);
      await act(async () => nextFrames.splice(0).forEach((frame) => frame(performance.now())));
      expect(places()).toEqual(['0%', '0%', '100%']);
      expect(transitions()[1]).toBe('background-position-x 300ms linear');
    } finally {
      vi.stubGlobal('requestAnimationFrame', origRaf);
      vi.stubGlobal('cancelAnimationFrame', origCancel);
      vi.useRealTimers();
    }
  });
});
