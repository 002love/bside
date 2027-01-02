// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The whole player is read while the test runs, which takes a while on a busy computer. */
const READING_MS = 20_000;
const invoke = vi.fn(async () => {});
const replace = vi.fn();
const open = async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => void (await import('./mini')));
};

beforeEach(() => {
  invoke.mockClear();
  replace.mockClear();
  localStorage.clear();
  window.__TAURI_INTERNALS__ = { invoke };
  vi.stubGlobal('location', { href: 'http://127.0.0.1/mini', pathname: '/mini', replace });
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
  vi.stubGlobal('fetch', async (url: string) =>
    url === '/api/password'
      ? Response.json({ available: false, enabled: false, unlocked: true })
      : Response.json({}, { status: 503 }),
  );
});
afterEach(() => {
  delete window.__bsideWindow;
  delete window.__TAURI_INTERNALS__;
  document.body.innerHTML = '';
});

it('shows the mini player in its own window, in the color of before, and has the window fit it', async () => {
  window.__bsideWindow = 'mini';
  localStorage.setItem('bside:accent', 'rgb(1, 2, 3)');
  localStorage.setItem('bside:mini', JSON.stringify({ preset: 'vinyl' }));
  await open();
  await vi.waitFor(
    () =>
      act(async () =>
        expect(document.querySelector<HTMLElement>('.mini-face')?.dataset.preset).toBe('vinyl'),
      ),
    READING_MS,
  );
  expect(document.querySelector('.mini-face')?.textContent).toContain('Nothing playing');
  expect(document.documentElement.style.getPropertyValue('--accent-ember')).toBe('rgb(1, 2, 3)');
  expect(invoke).toHaveBeenCalledWith(
    'mini_layout',
    expect.objectContaining({ preset: 'vinyl', width: 280, height: 280 }),
  );
  expect(replace).not.toHaveBeenCalled();

  const files = new Event('drop', { cancelable: true });
  Object.assign(files, { dataTransfer: { types: ['Files'] } });
  window.dispatchEvent(files);
  expect(files.defaultPrevented).toBe(true);
}, READING_MS);

it('leads to the dashboard in a browser, which has no window for it', async () => {
  await open();
  expect(replace).toHaveBeenCalledWith('/');
  expect(document.querySelector('.mini-face')).toBeNull();
}, READING_MS);
