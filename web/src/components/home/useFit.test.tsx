// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFit } from '@/components/home/useFit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

function FitProbe({ min, gap }: { min: number; gap: number }) {
  const [ref, count] = useFit<HTMLDivElement>(min, gap);
  return <div ref={ref} data-count={count} />;
}

beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useFit', () => {
  it('ignores 0-width ResizeObserver notifications when hidden (e.g. content-visibility: hidden)', async () => {
    let width = 600;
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
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 });

    await act(async () => root.render(<FitProbe min={200} gap={20} />));
    const el = box.querySelector<HTMLElement>('[data-count]')!;
    // floor((600 + 20) / (200 + 20)) = 2
    expect(el.dataset.count).toBe('2');

    // Container hides -> clientWidth becomes 0; must NOT fall back to window.innerWidth (7 columns).
    width = 0;
    await act(async () => resizeCb?.([], {} as ResizeObserver));
    expect(el.dataset.count).toBe('2');

    // Container becomes visible at a wider width -> updates cleanly.
    width = 900;
    await act(async () => resizeCb?.([], {} as ResizeObserver));
    expect(el.dataset.count).toBe('4');
  });
});
