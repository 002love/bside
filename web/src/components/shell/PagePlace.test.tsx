// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PagePlace } from '@/components/shell/PagePlace';
import { VirtualList } from '@/components/ui/VirtualList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = 50;
const PAGE = 500;
const SONGS = Array.from({ length: 400 }, (_, index) => index);

let container: HTMLDivElement;
let style: HTMLStyleElement;
let root: Root;
let frames: (() => void)[];

/** One more visit, for which the same page is made anew, as the library does. */
const visit = (stepKey: string, subject?: string) =>
  act(() =>
    root.render(
      <PagePlace stepKey={stepKey} subject={subject}>
        <VirtualList
          key={stepKey + subject}
          items={SONGS}
          rowHeight={ROW}
          getKey={(song) => song}
          renderRow={(song) => <span>{song}</span>}
        />
      </PagePlace>,
    ),
  );
const scroller = () => container.firstElementChild as HTMLElement;
const songs = () => [...container.querySelectorAll('span')].map((el) => Number(el.textContent));
const runFrames = () =>
  act(() => {
    while (frames.length) frames.shift()!();
  });
const scrollTo = (top: number) => {
  scroller().scrollTop = top;
  scroller().dispatchEvent(new Event('scroll'));
  runFrames();
};
/** Without a frame in between, so this is what the first picture has. */
const expectPageFull = () => {
  const first = scroller().scrollTop / ROW;
  for (let song = first; song < first + PAGE / ROW; song++) expect(songs()).toContain(song);
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  style = document.createElement('style');
  style.textContent = '.overflow-y-auto { overflow-y: auto }';
  document.head.append(style);
  container = document.createElement('div');
  document.body.append(container);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(PAGE);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return new DOMRect(0, this === scroller() ? 0 : -scroller().scrollTop, 300, PAGE);
  });
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  style.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a long list on a page', () => {
  it('is there at once when the next page starts at the top', () => {
    visit('to the top, first');
    scrollTo(4_000);
    visit('to the top, second');
    expect(scroller().scrollTop).toBe(0);
    expectPageFull();
  });

  it('is there at once when somebody comes back to the middle of it', () => {
    visit('back, first');
    scrollTo(4_000);
    visit('back, second');
    runFrames();
    visit('back, first');
    expect(scroller().scrollTop).toBe(4_000);
    expectPageFull();
  });

  it('is there at once when the page is about something else', () => {
    visit('search', 'one');
    scrollTo(4_000);
    visit('search', 'two');
    expect(scroller().scrollTop).toBe(0);
    expectPageFull();
  });

  it('asks the browser for places once when the page is put there, and not while it scrolls', () => {
    visit('measured, first');
    scrollTo(4_000);
    const asked = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    asked.mockClear();
    scrollTo(4_500);
    scrollTo(5_000);
    expect(asked).not.toHaveBeenCalled();
  });
});
