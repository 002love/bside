// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

beforeAll(() => {
  const script = path.resolve(__dirname, '../../../src-tauri/src/autoscroll.js');
  window.eval(readFileSync(script, 'utf8'));
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  window.dispatchEvent(new Event('blur'));
  document.body.replaceChildren();
  vi.useRealTimers();
});

// jsdom does not lay out the contents of a panel.
function panel(parent = document.body, horizontal = false) {
  const el = document.createElement('div');
  el.style.overflowY = horizontal ? 'hidden' : 'auto';
  el.style.overflowX = horizontal ? 'auto' : 'hidden';
  Object.defineProperties(el, {
    scrollHeight: { value: 3000 },
    scrollWidth: { value: 3000 },
    clientHeight: { value: 300 },
    clientWidth: { value: 300 },
  });
  parent.append(el);
  return el;
}

function press(target: Element, button = 1) {
  const event = new MouseEvent('mousedown', { button, bubbles: true, cancelable: true, clientY: 100 });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function move(clientY: number, clientX = 0, buttons = 4, button = 0) {
  window.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY, buttons, button }));
  vi.advanceTimersByTime(160);
}

describe('holding the middle mouse button in the desktop app', () => {
  it('scrolls the nearest panel continuously, with a quiet center and faster movement farther away', () => {
    const page = panel();
    const list = panel(page);
    const row = document.createElement('button');
    list.append(row);
    expect(press(row)).toBe(true);
    move(104);
    expect(list.scrollTop).toBe(0);
    move(130);
    const slow = list.scrollTop;
    expect(slow).toBeGreaterThan(0);
    row.remove(); // virtual list
    vi.advanceTimersByTime(160);
    const continued = list.scrollTop;
    expect(continued).toBeGreaterThan(slow);
    move(190);
    const far = list.scrollTop;
    expect(far - continued).toBeGreaterThan(slow);
    move(70);
    expect(list.scrollTop).toBeLessThan(far);
    expect(page.scrollTop).toBe(0);
  });

  it('accumulates slow motion and pauses when the mouse returns to the starting point', () => {
    const list = panel();
    press(list);
    move(109);
    const top = list.scrollTop;
    expect(top).toBeGreaterThan(0);
    move(100);
    expect(list.scrollTop).toBe(top);
  });

  it('accepts a middle drag reported by WKWebView even with an empty buttons mask', () => {
    const list = panel();
    press(list);
    move(150, 0, 0, 1);
    expect(list.scrollTop).toBeGreaterThan(0);
  });

  it('scrolls a horizontal row and its page on their respective axes', () => {
    const page = panel();
    const row = panel(page, true);
    press(row);
    move(150, 50);
    expect(row.scrollLeft).toBeGreaterThan(0);
    expect(row.scrollTop).toBe(0);
    expect(page.scrollTop).toBeGreaterThan(0);
    expect(page.scrollLeft).toBe(0);
  });

  it('leaves other buttons, links, editable fields and areas without overflow alone', () => {
    const list = panel();
    list.innerHTML = '<a href="/"><span></span></a><input><textarea></textarea><div contenteditable></div>';
    for (const el of list.querySelectorAll('*')) expect(press(el)).toBe(false);
    expect(press(list, 0)).toBe(false);
    expect(press(list, 2)).toBe(false);
    expect(press(document.body)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['mouseup', 'blur', 'pointercancel', 'Escape', 'lost button', 'removed panel'])(
    'stops and clears the marker on %s',
    (reason) => {
      const list = panel();
      press(list);
      move(160);
      const top = list.scrollTop;
      expect(top).toBeGreaterThan(0);
      if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      else if (reason === 'lost button') move(190, 0, 0);
      else if (reason === 'removed panel') list.remove();
      else window.dispatchEvent(new Event(reason));
      move(200);
      expect(list.scrollTop).toBe(top);
      expect(vi.getTimerCount()).toBe(0);
      expect(document.querySelector('[aria-hidden]')).toBeNull();
    },
  );
});
