// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IconSwap } from './IconSwap';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const show = (id: string) =>
  act(() =>
    root.render(
      <IconSwap id={id}>
        <i>{id}</i>
      </IconSwap>,
    ),
  );
const icons = () =>
  [...host.children].map((el) => `${el.textContent} ${el.classList.contains('opacity-0') ? 'off' : 'on'}`);
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

it('shows one icon at rest and both only while they change places', () => {
  show('idle');
  expect(icons()).toEqual(['idle on']);
  show('pending');
  expect(icons()).toEqual(['idle off', 'pending on']);
  wait(100);
  show('added');
  expect(icons()).toEqual(['idle off', 'pending off', 'added on']);
  wait(150);
  expect(icons()).toEqual(['pending off', 'added on']);
  wait(100);
  expect(icons()).toEqual(['added on']);
  expect(vi.getTimerCount()).toBe(0);
});

it('turns an icon around that is on its way out', () => {
  show('idle');
  const [idle] = host.children;
  show('pending');
  wait(100);
  show('idle');
  expect(icons()).toEqual(['idle on', 'pending off']);
  wait(250);
  expect([...host.children]).toEqual([idle]);
});

it('fades a new icon in from nothing, but not the first one', () => {
  const seen: string[] = [];
  const measure = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    seen.push(`${this.textContent} ${this.style.opacity}`);
    return 0;
  });
  show('idle');
  expect(seen).toEqual([]);
  show('pending');
  expect(seen).toEqual(['pending 0']);
  expect((host.children[1] as HTMLElement).style.opacity).toBe('');
  measure.mockRestore();
});
