// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VirtualList } from './VirtualList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = 50;
const VIEWPORT = 500;

let root: Root;
let scroller: HTMLDivElement;

const render = (count: number) =>
  act(async () =>
    root.render(
      <VirtualList
        items={Array.from({ length: count }, (_, i) => i)}
        rowHeight={ROW}
        getKey={(item) => item}
        renderRow={(item, index) => <span>{`${item}@${index}`}</span>}
      />,
    ),
  );

const rows = () => [...scroller.querySelectorAll('span')].map((el) => el.textContent);
const listHeight = () => {
  const list = scroller.firstElementChild as HTMLElement;
  return (
    parseFloat(list.style.paddingTop) + parseFloat(list.style.paddingBottom) + rows().length * ROW
  );
};

async function scrollTo(top: number) {
  await act(async () => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
  });
}

beforeEach(() => {
  scroller = document.createElement('div');
  scroller.style.overflowY = 'auto';
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: VIEWPORT });
  // jsdom has no layout: the list starts at the top of its scroller and moves up as it scrolls.
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  Object.defineProperty(HTMLDivElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ top: -scroller.scrollTop }) as DOMRect,
  });
  root = createRoot(scroller);
});

afterEach(async () => {
  await act(async () => root.unmount());
  scroller.remove();
  delete (HTMLDivElement.prototype as Partial<HTMLDivElement>).getBoundingClientRect;
});

describe('VirtualList', () => {
  it('renders only the rows near the viewport and keeps the height of all of them', async () => {
    await render(2000);
    expect(rows()[0]).toBe('0@0');
    expect(rows().length).toBeLessThan(40);
    expect(listHeight()).toBe(2000 * ROW);

    await scrollTo(50_000);
    expect(rows()).toContain('1000@1000');
    expect(rows()).toContain('1009@1009');
    expect(rows()).not.toContain('0@0');
    expect(rows().length).toBeLessThan(40);
    expect(listHeight()).toBe(2000 * ROW);
  });

  it('shows the rows that are left when the list gets shorter', async () => {
    await render(2000);
    await scrollTo(50_000);
    await render(3);
    await scrollTo(0);
    expect(rows()).toEqual(['0@0', '1@1', '2@2']);
    expect(listHeight()).toBe(3 * ROW);
  });
});
