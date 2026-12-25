// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SPACE_PLAYS, useSpaceKey } from './useSpaceKey';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const onSpace = vi.fn();
let root: Root;
let host: HTMLDivElement;

function Page() {
  useSpaceKey(onSpace, true);
  return (
    <>
      <button type="button">Next</button>
      <input />
    </>
  );
}

const space = (target: Element, type = 'keydown') => {
  const event = new KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};
const next = () => host.querySelector('button')!;

beforeEach(async () => {
  onSpace.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Page />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it('pauses after a click with the mouse, and the button is not pressed again', () => {
  next().dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(space(next())).toBe(true);
  expect(space(next(), 'keyup')).toBe(true);
  expect(onSpace).toHaveBeenCalledTimes(1);
});

it('presses the button one has gone to with Tab', () => {
  next().dispatchEvent(new Event('pointerdown', { bubbles: true }));
  next().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  expect(space(next())).toBe(false);
  expect(onSpace).not.toHaveBeenCalled();
});

it('leaves fields and dialogs alone, but not one with nothing to press', () => {
  space(host.querySelector('input')!);
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  space(document.body);
  expect(onSpace).not.toHaveBeenCalled();
  dialog.setAttribute(SPACE_PLAYS, '');
  space(document.body);
  expect(onSpace).toHaveBeenCalledTimes(1);
});
