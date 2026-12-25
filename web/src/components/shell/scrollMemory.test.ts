// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keepScroll } from './scrollMemory';

/** A scroller whose content can grow, because jsdom lays nothing out. */
function makeScroller(room: number) {
  const el = document.createElement('div');
  el.append(document.createElement('div'));
  let top = 0;
  const state = { room };
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, state.room));
      el.dispatchEvent(new Event('scroll'));
    },
  });
  return { el, state };
}

let grow: () => void;

beforeEach(() => {
  grow = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        grow = callback;
      }
      observe() {}
      disconnect() {
        grow = () => {};
      }
    },
  );
});

let nth = 0;
const step = () => `step ${(nth += 1)}`;

describe('keepScroll', () => {
  it('starts a new page at the top', () => {
    const { el } = makeScroller(1000);
    el.scrollTop = 400;
    keepScroll(el, step());
    expect(el.scrollTop).toBe(0);
  });

  it('brings back where a page was left', () => {
    const { el } = makeScroller(1000);
    const [list, album] = [step(), step()];
    const leave = keepScroll(el, list);
    el.scrollTop = 640;
    leave();
    const leaveAlbum = keepScroll(el, album);
    expect(el.scrollTop).toBe(0);
    leaveAlbum();
    keepScroll(el, list);
    expect(el.scrollTop).toBe(640);
  });

  it('waits for content that arrives later', () => {
    const page = step();
    const before = makeScroller(1000);
    const leave = keepScroll(before.el, page);
    before.el.scrollTop = 640;
    leave();

    const { el, state } = makeScroller(0);
    keepScroll(el, page);
    expect(el.scrollTop).toBe(0);
    state.room = 300;
    grow();
    expect(el.scrollTop).toBe(300);
    state.room = 1000;
    grow();
    expect(el.scrollTop).toBe(640);
    // From here on it is up to the person again.
    el.scrollTop = 100;
    grow();
    expect(el.scrollTop).toBe(100);
  });

  it('does not lose the place if one leaves before the content is there', () => {
    const page = step();
    const before = makeScroller(1000);
    const leave = keepScroll(before.el, page);
    before.el.scrollTop = 640;
    leave();
    keepScroll(makeScroller(200).el, page)();
    const { el } = makeScroller(1000);
    keepScroll(el, page);
    expect(el.scrollTop).toBe(640);
  });

  it('stops waiting as soon as somebody scrolls', () => {
    const page = step();
    const before = makeScroller(1000);
    const leave = keepScroll(before.el, page);
    before.el.scrollTop = 640;
    leave();

    const { el, state } = makeScroller(200);
    keepScroll(el, page);
    el.dispatchEvent(new Event('wheel'));
    el.scrollTop = 50;
    state.room = 1000;
    grow();
    expect(el.scrollTop).toBe(50);
  });
});
