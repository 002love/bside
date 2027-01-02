// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoverBackdrop } from '@/components/lyrics/CoverBackdrop';
import { MoodStageContext, type MoodStageHandle } from '@/hooks/useMoodStage';
import type { AccentPalette } from '@/lib/extractColor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const palette = { field: 'rgb(20, 40, 160)' } as AccentPalette;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CoverBackdrop', () => {
  it('is black while the DJ speaks, whose picture is blue', async () => {
    const box = document.createElement('div');
    const root = createRoot(box);
    const field = async (songUri: string) => {
      await act(async () => root.render(<CoverBackdrop songUri={songUri} palette={palette} />));
      return (box.firstElementChild as HTMLElement).style.backgroundColor;
    };
    expect(await field('spotify:track:1')).toBe('rgb(20, 40, 160)');
    expect(await field('spotify:media:audio/voice')).toBe('var(--bg-canvas)');
    await act(async () => root.unmount());
  });

  it('uses 1/8 scale-[8] glow layers and only mounts flarePart inside a MoodStage', async () => {
    const box = document.createElement('div');
    const root = createRoot(box);

    await act(async () => root.render(<CoverBackdrop songUri="spotify:track:1" palette={palette} />));
    const scaled = box.querySelector<HTMLElement>('.origin-top-left');
    expect(scaled?.className).toContain('h-1/8');
    expect(scaled?.className).toContain('w-1/8');
    expect(scaled?.className).toContain('scale-[8]');
    expect(box.querySelector('.will-change-\\[opacity\\]')).toBeNull();

    const parts = new Map();
    const stage: MoodStageHandle = {
      parts,
      isMoving: false,
      hasRings: false,
      movesAnyway: false,
      invalidateLayout: () => {},
    };
    await act(async () =>
      root.render(
        <MoodStageContext value={stage}>
          <CoverBackdrop songUri="spotify:track:1" palette={palette} />
        </MoodStageContext>,
      ),
    );
    expect(box.querySelector('.will-change-\\[opacity\\]')).not.toBeNull();
    expect(parts.get('flare')?.size).toBe(1);

    await act(async () => root.unmount());
  });

  it('renders GlowGrain on a 1x-CSS canvas and skips zero-sized rects', async () => {
    const createPattern = vi.fn(() => ({}) as CanvasPattern);
    const clearRect = vi.fn();
    const fillRect = vi.fn();
    const fakeCtx = {
      createPattern,
      clearRect,
      fillRect,
      fillStyle: null as unknown,
    } as unknown as CanvasRenderingContext2D;

    let size = { width: 1440, height: 900 };
    let resizeCb: ResizeObserverCallback | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCb = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    // Simulate a loaded 128x128 tile image in jsdom and a scaled ancestor (1.02x) whose
    // getBoundingClientRect differs from untransformed CSS layout clientWidth/clientHeight.
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(128);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx);
    vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockImplementation(() => size.width);
    vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockImplementation(() => size.height);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      width: size.width * 1.02,
      height: size.height * 1.02,
      top: 0,
      left: 0,
      right: size.width * 1.02,
      bottom: size.height * 1.02,
      x: 0,
      y: 0,
      toJSON: () => {},
    }));
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });

    const box = document.createElement('div');
    const root = createRoot(box);
    await act(async () => root.render(<CoverBackdrop songUri="spotify:track:1" palette={palette} />));

    const canvas = box.querySelector<HTMLCanvasElement>('canvas.glow-grain')!;
    expect(canvas).not.toBeNull();
    // Strictly untransformed 1x CSS layout pixels (not scaled by devicePixelRatio or ancestor transform).
    expect(canvas.width).toBe(1440);
    expect(canvas.height).toBe(900);
    expect(createPattern).toHaveBeenCalledTimes(1);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 1440, 900);

    // Zero-sized layout box (e.g. display: none under software renderer) is skipped cleanly.
    fillRect.mockClear();
    size = { width: 0, height: 0 };
    await act(async () => resizeCb?.([], {} as ResizeObserver));
    expect(fillRect).not.toHaveBeenCalled();
    expect(canvas.width).toBe(1440);

    await act(async () => root.unmount());
  });
});
