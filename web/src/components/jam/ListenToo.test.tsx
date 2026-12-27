// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListenToo } from './ListenToo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const go = vi.fn<(address: string) => void>();

const render = (onListen?: () => void) =>
  act(async () =>
    root.render(<ListenToo people={[{ id: 0, name: 'Maya' }]} onListen={onListen} go={go} />),
  );
const button = (text: string) =>
  [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
const click = (text: string) => act(async () => button(text)!.click());

beforeEach(() => {
  go.mockReset();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/p/ABCD2345?utm=x');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('hearing a Jam from its page in the browser', () => {
  it('says that nothing plays here, and leads back to the own bside', async () => {
    const onListen = vi.fn();
    await render(onListen);
    expect(container.textContent).toContain('Maya is listening.');
    expect(container.textContent).toContain('Music doesn’t play on this page.');
    await click('Listen in bside');
    expect(onListen).toHaveBeenCalledOnce();
  });

  it('does not offer phones an app they cannot have, but a bside at home', async () => {
    await render();
    expect(button('Listen in bside')).toBeUndefined();
    expect(container.textContent).toContain('on a computer with bside');
    await click('I use bside in a browser');
    await act(async () => {
      const input = container.querySelector('input')!;
      const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
      set!.call(input, 'nas.local:8787');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Open');
    const link = encodeURIComponent(`${window.location.origin}/p/ABCD2345`);
    expect(go).toHaveBeenCalledWith(`http://nas.local:8787/jam?link=${link}`);
    await click('Listen in bside');
    expect(go).toHaveBeenCalledTimes(2);
    await click('Opens nas.local:8787. Change');
    await click('Forget it');
    expect(button('Listen in bside')).toBeUndefined();
    expect(window.localStorage.getItem('bside:own-dashboard')).toBeNull();
  });
});
