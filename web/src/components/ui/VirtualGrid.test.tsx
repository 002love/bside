// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VirtualGrid } from './VirtualGrid';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE = 600;
const TALL = 120.5;
const LOW = 100.25;
const GAP = 20;

interface Item {
  id: number;
  isTall: boolean;
}

/** jsdom has no layout, so this is the one a browser makes of a grid with rows of two heights. */
let columns = 3;
let isHidden = false;
let observers: (() => void)[] = [];
let scroller: HTMLDivElement;
let root: Root;

const list = () => scroller.querySelector('ul')!;
const cells = () => [...list().querySelectorAll<HTMLElement>('[data-id]')];
const ids = () => cells().map((cell) => Number(cell.dataset.id));
const isRoom = (el: Element) => !el.hasAttribute('data-id');

/** Where every cell begins and ends, and how high all of it is. */
function layOut() {
  const places = new Map<Element, { top: number; height: number }>();
  let top = 0;
  let row: HTMLElement[] = [];
  const endRow = () => {
    if (!row.length) return;
    const height = row.some((cell) => cell.dataset.tall === 'true') ? TALL : LOW;
    row.forEach((cell) => places.set(cell, { top, height }));
    top += height + GAP;
    row = [];
  };
  for (const child of list().children as Iterable<HTMLElement>) {
    if (isRoom(child)) {
      endRow();
      const height = parseFloat(child.style.height);
      places.set(child, { top, height });
      top += height + GAP;
    } else {
      row.push(child);
      if (row.length === columns) endRow();
    }
  }
  endRow();
  return { places, height: top - GAP };
}

const items = (count: number, isTall: (id: number) => boolean = () => true): Item[] =>
  Array.from({ length: count }, (_, id) => ({ id, isTall: isTall(id) }));
const render = (all: Item[], allUpTo = 12) =>
  act(() =>
    root.render(
      <VirtualGrid
        items={all}
        allUpTo={allUpTo}
        overscanPx={0}
        className="grid"
        getKey={(item) => item.id}
        isTall={(item) => item.isTall}
        renderItem={(item, place) => (
          <li data-id={item.id} data-tall={item.isTall} {...place}>
            <button type="button" />
          </li>
        )}
      />,
    ),
  );
const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
const buttonOf = (id: number) => list().querySelector<HTMLElement>(`[data-id="${id}"] button`);
const scrollTo = async (top: number) => {
  scroller.scrollTop = top;
  scroller.dispatchEvent(new Event('scroll'));
  await frame();
};
/** Everything as it would be if all of it was there. */
const whole = (all: Item[]) => {
  const tops: number[] = [];
  let top = 0;
  for (let from = 0; from < all.length; from += columns) {
    const row = all.slice(from, from + columns);
    row.forEach(() => tops.push(top));
    top += (row.some((item) => item.isTall) ? TALL : LOW) + GAP;
  }
  return { tops, height: top - GAP };
};
const expectSamePlaces = (all: Item[]) => {
  const { places, height } = layOut();
  const { tops, height: full } = whole(all);
  for (const cell of cells()) expect(places.get(cell)!.top).toBe(tops[Number(cell.dataset.id)]);
  expect(height).toBe(full);
};
const expectPageFull = (all: Item[]) => {
  const { tops, height } = whole(all);
  const seen = all.filter(({ id }) => {
    const bottom = tops[id] + (all[id].isTall ? TALL : LOW);
    return bottom > scroller.scrollTop && tops[id] < Math.min(height, scroller.scrollTop + PAGE);
  });
  for (const { id } of seen) expect(ids()).toContain(id);
};

beforeEach(() => {
  columns = 3;
  isHidden = false;
  observers = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(run: () => void) {
        observers.push(run);
      }
      observe() {}
      disconnect() {}
    },
  );
  scroller = document.createElement('div');
  scroller.style.overflowY = 'auto';
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: PAGE });
  const styleOf = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) =>
    el instanceof HTMLUListElement
      ? ({
          display: 'grid',
          gridTemplateColumns: Array(columns).fill('100px').join(' '),
          rowGap: `${GAP}px`,
        } as CSSStyleDeclaration)
      : styleOf(el),
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (isHidden) return new DOMRect(0, 0, 0, 0);
    if (this === scroller) return new DOMRect(0, 0, 300, PAGE);
    const { places, height } = layOut();
    if (this.tagName === 'UL') return new DOMRect(0, -scroller.scrollTop, 300, height);
    const place = places.get(this)!;
    return new DOMRect(0, place.top - scroller.scrollTop, 100, place.height);
  });
  root = createRoot(scroller);
});

afterEach(() => {
  act(() => root.unmount());
  scroller.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('VirtualGrid', () => {
  it('has all of a small grid, and measures nothing', () => {
    render(items(12));
    expect(ids()).toHaveLength(12);
    expect([...list().children].some(isRoom)).toBe(false);
    expect(observers).toHaveLength(0);
  });

  it('has the rows on the page only, each where it would be with all of them', async () => {
    const all = items(301);
    render(all);
    expect(ids().length).toBeLessThan(30);
    expectSamePlaces(all);
    expectPageFull(all);
    for (const top of [90, 1_234, 7_000, 13_500, 14_000]) {
      await scrollTo(top);
      expect(ids().length).toBeLessThan(30);
      expectSamePlaces(all);
      expectPageFull(all);
    }
    expect(ids()).toContain(300);
    await scrollTo(0);
    expect(ids()[0]).toBe(0);
    expectSamePlaces(all);
  });

  it('knows that some rows are lower than others', async () => {
    const all = items(240, (id) => id % 7 === 0 || id > 200);
    render(all);
    for (const top of [0, 2_000, 5_000, 8_000]) {
      await scrollTo(top);
      expectSamePlaces(all);
      expectPageFull(all);
    }
  });

  it('grows out of a small grid without making the first ones again', () => {
    const all = items(100);
    render(all.slice(0, 12));
    const first = cells()[0];
    render(all);
    expect(cells()[0]).toBe(first);
    expectSamePlaces(all);
    expectPageFull(all);
  });

  it('fills the page at once when it grows while the page is scrolled', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    const all = items(200);
    render(all.slice(0, 60), 60);
    scroller.scrollTop = 1_500;
    render(all, 60);
    expectSamePlaces(all);
    expectPageFull(all);
  });

  it('follows the page when it gets wider', async () => {
    const all = items(300);
    render(all);
    await scrollTo(3_000);
    columns = 5;
    act(() => observers.forEach((run) => run()));
    await frame();
    await frame();
    expectSamePlaces(all);
    expectPageFull(all);
  });

  it('keeps rendering bounded when made on a hidden page, then virtualizes when shown', () => {
    const all = items(300);
    isHidden = true;
    render(all);
    expect(ids()).toHaveLength(12);
    isHidden = false;
    act(() => observers.forEach((run) => run()));
    expect(ids().length).toBeLessThan(30);
    expectSamePlaces(all);
    expectPageFull(all);
  });

  it('remembers the heights while nobody can see it', async () => {
    const all = items(300);
    render(all);
    await scrollTo(3_000);
    const before = ids();
    isHidden = true;
    act(() => observers.forEach((run) => run()));
    expect(ids()).toEqual(before);
  });

  it('keeps the one that has the focus, wherever the page goes', async () => {
    const all = items(301);
    render(all);
    const button = buttonOf(4)!;
    act(() => button.focus());
    for (const top of [2_008, 7_000, 14_000, 3_000, 0]) {
      await scrollTo(top);
      expect(document.activeElement).toBe(button);
      expect(ids().length).toBeLessThan(40);
      expectSamePlaces(all);
      expectPageFull(all);
    }
  });

  it('keeps the focus when the page goes up and away from it', async () => {
    const all = items(301);
    render(all);
    await scrollTo(7_000);
    const button = buttonOf(Math.max(...ids()))!;
    act(() => button.focus());
    for (const top of [6_879.5, 6_759, 6_518, 5_000, 0]) {
      await scrollTo(top);
      expect(document.activeElement).toBe(button);
      expectSamePlaces(all);
      expectPageFull(all);
    }
  });

  it('has those next to the one with the focus too, as Tab goes there', async () => {
    const all = items(301);
    render(all);
    act(() => buttonOf(5)!.focus());
    await scrollTo(7_000);
    expect(ids().slice(0, 9)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ids()[9]).toBeGreaterThan(100);
  });

  it('keeps the focus when it grows out of a small grid', () => {
    const all = items(200);
    render(all.slice(0, 60), 60);
    const button = buttonOf(1)!;
    act(() => button.focus());
    scroller.scrollTop = 1_500;
    render(all, 60);
    expect(ids()).not.toContain(10);
    expect(document.activeElement).toBe(button);
  });

  it('says which one of how many each is, unless all of them are there', async () => {
    const all = items(100);
    render(all.slice(0, 12));
    expect(list().querySelector('[aria-setsize], [aria-posinset]')).toBeNull();
    render(all);
    await scrollTo(2_000);
    expect(ids()[0]).toBeGreaterThan(0);
    for (const cell of cells()) {
      expect(cell.getAttribute('aria-posinset')).toBe(String(Number(cell.dataset.id) + 1));
      expect(cell.getAttribute('aria-setsize')).toBe('100');
    }
  });
});
