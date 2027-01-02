// @vitest-environment jsdom
import { act, useMemo, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualWindow } from './useVirtualWindow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

function WindowProbe({
  count,
  rowHeight,
  overscanPx = 0,
}: {
  count: number;
  rowHeight: number;
  overscanPx?: number;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const layout = useMemo(() => ({ count, rowHeight }), [count, rowHeight]);
  const { start, end } = useVirtualWindow(listRef, layout, overscanPx);
  return (
    <div ref={listRef} data-testid="list" data-range={`${start}:${end}`} />
  );
}

const nextFrame = () =>
  act(async () => {
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
  });

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useVirtualWindow', () => {
  it('caches list offset relative to scroller and skips getBoundingClientRect during scroll', async () => {
    host.style.overflowY = 'auto';
    Object.defineProperty(host, 'clientHeight', { configurable: true, value: 300 });

    let offsetBelowScrollerTop = 250;
    const scrollerTop = 40;
    const scrollerRect = vi.fn(() => ({ top: scrollerTop }) as DOMRect);
    host.getBoundingClientRect = scrollerRect;

    let resizeCallback: ResizeObserverCallback | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCallback = cb;
        }
        observe() {}
        disconnect() {}
      },
    );

    await act(async () => {
      root.render(
        <div>
          <div data-testid="header" />
          <WindowProbe count={100} rowHeight={50} overscanPx={0} />
        </div>,
      );
    });

    const listEl = host.querySelector('[data-testid="list"]') as HTMLDivElement;
    const listRect = vi.fn(
      () => ({ top: scrollerTop + offsetBelowScrollerTop - host.scrollTop }) as DOMRect,
    );
    listEl.getBoundingClientRect = listRect;

    await nextFrame();
    expect(listEl.dataset.range).toBe('0:1');
    scrollerRect.mockClear();
    listRect.mockClear();

    // Scroll 500px down -> 250px into the list -> rows [5, 11).
    await act(async () => {
      host.scrollTop = 500;
      host.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });
    expect(listEl.dataset.range).toBe('5:11');
    expect(scrollerRect).not.toHaveBeenCalled();
    expect(listRect).not.toHaveBeenCalled();

    // Header above the list grows by 150px; ResizeObserver refreshes cachedOffsetTop once.
    offsetBelowScrollerTop = 400;
    await act(async () => {
      resizeCallback?.([], {} as ResizeObserver);
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });
    expect(scrollerRect).toHaveBeenCalledTimes(1);
    expect(listRect).toHaveBeenCalledTimes(1);
    // At scrollTop 500 with offset 400 -> 100px into list -> rows [2, 8).
    expect(listEl.dataset.range).toBe('2:8');
  });

  it('refreshes cached offset on window resize when scrolling the window', async () => {
    let offsetInDoc = 200;
    let scrollY = 0;
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 300 });

    await act(async () => {
      root.render(<WindowProbe count={100} rowHeight={50} overscanPx={0} />);
    });

    const listEl = host.querySelector('[data-testid="list"]') as HTMLDivElement;
    const listRect = vi.fn(() => ({ top: offsetInDoc - scrollY }) as DOMRect);
    listEl.getBoundingClientRect = listRect;

    await nextFrame();
    listRect.mockClear();

    await act(async () => {
      scrollY = 400;
      window.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });
    // 400 - 200 = 200px into list -> rows [4, 10)
    expect(listEl.dataset.range).toBe('4:10');
    expect(listRect).not.toHaveBeenCalled();

    offsetInDoc = 100;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });
    // 400 - 100 = 300px into list -> rows [6, 12)
    expect(listEl.dataset.range).toBe('6:12');
    expect(listRect).toHaveBeenCalledTimes(1);
  });

  it('knows what is on the page before the first picture, also in the middle of a list', async () => {
    host.style.overflowY = 'auto';
    Object.defineProperty(host, 'clientHeight', { configurable: true, value: 300 });
    host.scrollTop = 1_000;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return { top: this === host ? 0 : -host.scrollTop } as DOMRect;
    });
    // No frame ever comes.
    vi.stubGlobal('requestAnimationFrame', () => 1);
    const range = () => host.querySelector<HTMLElement>('[data-testid="list"]')!.dataset.range;

    act(() => root.render(<WindowProbe count={0} rowHeight={50} />));
    expect(range()).toBe('0:0');
    act(() => root.render(<WindowProbe count={100} rowHeight={50} />));
    expect(range()).toBe('20:26');
  });

  it('preserves scrolled range when container collapses to 0x0 (e.g. content-visibility: hidden)', async () => {
    host.style.overflowY = 'auto';
    let scrollerWidth = 800;
    let scrollerHeight = 300;
    let listWidth = 800;
    Object.defineProperty(host, 'clientWidth', { configurable: true, get: () => scrollerWidth });
    Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => scrollerHeight });

    let resizeCallback: ResizeObserverCallback | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCallback = cb;
        }
        observe() {}
        disconnect() {}
      },
    );

    const scrollerTop = 40;
    const offsetBelowScrollerTop = 250;
    host.getBoundingClientRect = vi.fn(() => ({ top: scrollerTop }) as DOMRect);

    await act(async () => {
      root.render(<WindowProbe count={100} rowHeight={50} overscanPx={0} />);
    });

    const listEl = host.querySelector('[data-testid="list"]') as HTMLDivElement;
    Object.defineProperty(listEl, 'clientWidth', { configurable: true, get: () => listWidth });
    listEl.getBoundingClientRect = vi.fn(
      () => ({ top: scrollerTop + offsetBelowScrollerTop - host.scrollTop }) as DOMRect,
    );

    await nextFrame();
    await act(async () => {
      host.scrollTop = 500;
      host.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });
    expect(listEl.dataset.range).toBe('5:11');

    // Simulate content-visibility: hidden collapsing layout to 0x0 and reporting top=0.
    scrollerWidth = 0;
    scrollerHeight = 0;
    listWidth = 0;
    host.getBoundingClientRect = vi.fn(() => ({ top: 0 }) as DOMRect);
    listEl.getBoundingClientRect = vi.fn(() => ({ top: 0 }) as DOMRect);

    await act(async () => {
      resizeCallback?.(
        [{ target: listEl, contentRect: { width: 0, height: 0 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
      window.dispatchEvent(new Event('resize'));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });
    // Must keep the scrolled range [5:11] rather than collapsing to [0:6]!
    expect(listEl.dataset.range).toBe('5:11');
  });
});
