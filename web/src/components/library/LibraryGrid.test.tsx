// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryGrid } from '@/components/library/LibraryGrid';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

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

describe('LibraryGrid', () => {
  it('keeps its measured column count when hidden to 0 width instead of falling back to window.innerWidth', async () => {
    let width = 560;
    const resizeCbs: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCbs.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    const notifyResize = () =>
      act(async () => {
        for (const cb of resizeCbs) cb([], {} as ResizeObserver);
      });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 });

    const items = Array.from({ length: 10 }, (_, i) => `item-${i}`);
    await act(async () =>
      root.render(
        <LibraryGrid
          items={items}
          getKey={(item) => item}
          renderTile={(item) => <span>{item}</span>}
        />,
      ),
    );

    const gridTemplate = () =>
      box.querySelector<HTMLElement>('.grid')?.style.gridTemplateColumns ?? '';
    expect(gridTemplate()).toContain('repeat(3,');

    // Ancestor applies content-visibility: hidden -> clientWidth drops to 0.
    width = 0;
    await notifyResize();
    expect(gridTemplate()).toContain('repeat(3,');

    // Revealed at a larger width -> updates to match.
    width = 960;
    await notifyResize();
    expect(gridTemplate()).toContain('repeat(5,');
  });
});
