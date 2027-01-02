// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The desktop app on macOS runs this in the page, see `src-tauri/src/fullscreen.rs`. */
const SCRIPT = path.resolve(__dirname, '../../../src-tauri/src/fullscreen.js');

const invoke = vi.fn(async () => null);
const root = document.documentElement;
const leftByHand = () => (window as unknown as { __bsideLeftFullscreen: () => void }).__bsideLeftFullscreen();

function pressEscape() {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
}

beforeAll(() => {
  Object.assign(window, { __TAURI_INTERNALS__: { invoke } });
  window.eval(readFileSync(SCRIPT, 'utf8'));
});

beforeEach(async () => {
  await document.exitFullscreen();
  invoke.mockClear();
});

describe('fullscreen in the desktop app on macOS', () => {
  it('asks the app for the window and tells the page like a browser does', async () => {
    const onChange = vi.fn(() => document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    expect(document.fullscreenEnabled).toBe(true);

    await root.requestFullscreen();
    expect(onChange).toHaveLastReturnedWith(root);
    expect(invoke).toHaveBeenLastCalledWith('page_fullscreen', { on: true });

    await document.exitFullscreen();
    expect(onChange).toHaveLastReturnedWith(null);
    expect(invoke).toHaveBeenLastCalledWith('page_fullscreen', { on: false });
    expect(onChange).toHaveBeenCalledTimes(2);
    document.removeEventListener('fullscreenchange', onChange);
  });

  it('tells the page when the window left fullscreen by itself', async () => {
    await root.requestFullscreen();
    const onChange = vi.fn();
    document.addEventListener('fullscreenchange', onChange);
    leftByHand();
    leftByHand();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(document.fullscreenElement).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
    document.removeEventListener('fullscreenchange', onChange);
  });

  it('keeps Escape from macOS in fullscreen, but only after the page had it', async () => {
    const seen: boolean[] = [];
    const onKey = (event: KeyboardEvent) => void seen.push(event.defaultPrevented);
    window.addEventListener('keydown', onKey);
    expect(pressEscape().defaultPrevented).toBe(false);
    await root.requestFullscreen();
    expect(pressEscape().defaultPrevented).toBe(true);
    expect(seen).toEqual([false, false]);
    window.removeEventListener('keydown', onKey);
  });

  it('does not remove or re-add keydown listeners on non-Escape keys or outside fullscreen', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    pressEscape();
    expect(addSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();

    await root.requestFullscreen();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    expect(addSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();

    // Only Escape while in fullscreen refreshes the bubble-phase guard.
    expect(pressEscape().defaultPrevented).toBe(true);
    expect(addSpy).toHaveBeenCalledTimes(1);

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });
});
