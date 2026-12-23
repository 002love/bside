// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListenToo } from './ListenToo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let link: string;

const render = () =>
  act(async () =>
    root.render(<ListenToo people={[{ id: 0, name: 'Maya' }]} accent="rgb(200, 180, 255)" />),
  );
const listen = () =>
  [...container.querySelectorAll('a')].find((el) => el.textContent === 'Listen in bside');
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
const click = (el: HTMLElement | null | undefined) => act(async () => el!.click());
const type = (text: string) =>
  act(async () => {
    const input = container.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const usePointer = (kind: 'fine' | 'coarse') =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes(kind) }));

beforeEach(() => {
  usePointer('fine');
  window.localStorage.clear();
  window.history.replaceState(null, '', '/p/ABCD2345?utm=x');
  link = `${window.location.origin}/p/ABCD2345`;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('the way into an own bside', () => {
  it('leads to the desktop app, and says what to do if there is none', async () => {
    await render();
    const url = new URL(listen()!.href);
    expect(url.protocol).toBe('bside:');
    expect(url.searchParams.get('link')).toBe(link);
    expect(container.textContent).not.toContain('Nothing opened?');
    listen()!.addEventListener('click', (event) => event.preventDefault());
    await click(listen());
    expect(container.textContent).toContain('Nothing opened?');
  });

  it('leads to a bside in the browser once its address is known', async () => {
    window.localStorage.setItem('bside:own-dashboard', 'http://nas.local:8787');
    await render();
    expect(listen()!.href).toBe(
      `http://nas.local:8787/jam?link=${encodeURIComponent(link)}`,
    );
    await click(button('Opens nas.local:8787. Change'));
    await click(button('Use the desktop app'));
    expect(listen()!.href).toMatch(/^bside:/);
    expect(window.localStorage.getItem('bside:own-dashboard')).toBeNull();
  });

  it('does not remember what is no address', async () => {
    await render();
    await click(button('I use bside in a browser'));
    expect(container.querySelector('input')!.value).toBe('http://localhost:8787');
    await type('my bside');
    await click(button('Open'));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(window.localStorage.getItem('bside:own-dashboard')).toBeNull();
  });

  it('does not offer phones an app they cannot have', async () => {
    usePointer('coarse');
    await render();
    expect(listen()).toBeUndefined();
    expect(container.textContent).toContain('on a computer with bside');
    expect(button('I use bside in a browser')).toBeDefined();
  });
});
