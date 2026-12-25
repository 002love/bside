// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PanelFrame } from './PanelFrame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the edges of the side panels', () => {
  let host: HTMLDivElement;
  let root: Root;
  let renders = 0;

  function Page() {
    renders += 1;
    return null;
  }
  function App({ hasRoom }: { hasRoom: boolean }) {
    const [isStrip, setIsStrip] = useState(!hasRoom);
    return (
      <PanelFrame
        left="library"
        isLeftStrip={isStrip}
        onLeftStripChange={hasRoom ? setIsStrip : undefined}
        leftOver={null}
        onCloseLeft={() => {}}
        right="queue"
        rightOver={null}
        onCloseRight={() => {}}
        top={null}
        page={<Page />}
        isContainer
        cover={null}
      />
    );
  }

  const panel = (side: 'left' | 'right') =>
    host.querySelectorAll('aside')[side === 'left' ? 0 : 1] as HTMLElement;
  const edge = (label: string) =>
    host.querySelector<HTMLElement>(`[role="separator"][aria-label="${label}"]`)!;
  const library = () => edge('Width of the library');
  const queue = () => edge('Width of the queue');
  const frame = () => act(async () => new Promise<void>((done) => requestAnimationFrame(() => done())));
  const point = (el: HTMLElement, type: string, x: number) =>
    act(async () => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x }));
    });
  const drag = async (el: HTMLElement, from: number, ...to: number[]) => {
    await point(el, 'pointerdown', from);
    for (const x of to) {
      await point(el, 'pointermove', x);
      await frame();
    }
  };
  const press = (el: HTMLElement, key: string) =>
    act(async () => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  const show = (hasRoom = true) => act(async () => root.render(<App hasRoom={hasRoom} />));

  beforeEach(() => {
    window.localStorage.clear();
    Element.prototype.setPointerCapture = vi.fn();
    // jsdom has no layout: a panel is as wide as it was told, the window 1440.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.tagName === 'ASIDE' ? parseFloat(this.style.width) : 1440;
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    renders = 0;
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it('follow the pointer without a render, and are remembered at the end', async () => {
    await show();
    await drag(library(), 248, 300, 340);
    expect(panel('left').style.width).toBe('340px');
    expect(renders).toBe(1);
    expect(window.localStorage.getItem('bside:left-width')).toBeNull();
    await point(library(), 'pointerup', 340);
    expect(library().getAttribute('aria-valuenow')).toBe('340');
    expect(window.localStorage.getItem('bside:left-width')).toBe('340');
    // Nobody holds it any more.
    await point(library(), 'pointermove', 390);
    await frame();
    expect(panel('left').style.width).toBe('340px');
  });

  it('take the last place of the pointer even if no frame came after it', async () => {
    await show();
    await point(library(), 'pointerdown', 248);
    await point(library(), 'pointermove', 290);
    await point(library(), 'pointerup', 290);
    expect(panel('left').style.width).toBe('290px');
  });

  it('snap the library to the strip and open it again in the same drag', async () => {
    window.localStorage.setItem('bside:left-width', '300');
    await show();
    await drag(library(), 300, 150);
    expect(panel('left').style.width).toBe('72px');
    await point(library(), 'pointermove', 230);
    await frame();
    expect(panel('left').style.width).toBe('230px');
    await point(library(), 'pointerup', 230);
    expect(library().getAttribute('aria-valuenow')).toBe('230');
  });

  it('keep the width of the library while it is a strip', async () => {
    window.localStorage.setItem('bside:left-width', '300');
    await show();
    await drag(library(), 300, 100);
    await point(library(), 'pointerup', 100);
    expect(library().getAttribute('aria-valuenow')).toBe('72');
    expect(window.localStorage.getItem('bside:left-width')).toBe('300');
    await press(library(), 'ArrowRight');
    expect(panel('left').style.width).toBe('300px');
  });

  it('pull the queue to the left, as far as the page has room to give', async () => {
    window.localStorage.setItem('bside:left-width', '420');
    await show();
    await drag(queue(), 1200, 1150);
    expect(panel('right').style.width).toBe('286px');
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.tagName === 'ASIDE' ? parseFloat(this.style.width) : 1280;
    });
    await point(queue(), 'pointermove', 700);
    await point(queue(), 'pointerup', 700);
    expect(panel('right').style.width).toBe('380px');
    expect(window.localStorage.getItem('bside:right-width')).toBe('380');
  });

  it('go back to the usual width with a double click', async () => {
    window.localStorage.setItem('bside:left-width', '400');
    window.localStorage.setItem('bside:right-width', '400');
    await show();
    await point(library(), 'dblclick', 400);
    await point(queue(), 'dblclick', 400);
    expect(panel('left').style.width).toBe('248px');
    expect(panel('right').style.width).toBe('236px');
  });

  it('listen to the arrow keys', async () => {
    await show();
    await press(library(), 'ArrowRight');
    expect(library().getAttribute('aria-valuenow')).toBe('264');
    await press(queue(), 'ArrowRight');
    await press(queue(), 'ArrowRight');
    expect(queue().getAttribute('aria-valuenow')).toBe('220');
    for (let i = 0; i < 4; i += 1) await press(library(), 'ArrowLeft');
    expect(library().getAttribute('aria-valuenow')).toBe('200');
    await press(library(), 'ArrowLeft');
    expect(library().getAttribute('aria-valuenow')).toBe('72');
  });

  it('do nothing on a plain press', async () => {
    window.localStorage.setItem('bside:right-width', '300');
    await show();
    await point(queue(), 'pointerdown', 1000);
    await point(queue(), 'pointermove', 1001);
    await point(queue(), 'pointerup', 1001);
    expect(panel('right').style.width).toBe('300px');
  });

  it('are not there where only the strip has room', async () => {
    await show(false);
    expect(library()).toBeNull();
    expect(panel('left').style.width).toBe('72px');
  });
});

describe('a panel over the page', () => {
  let host: HTMLDivElement;
  let root: Root;
  const close = vi.fn();
  const escape = () =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });

  beforeEach(async () => {
    close.mockClear();
    window.localStorage.clear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root.render(
        <PanelFrame
          left={null}
          isLeftStrip={false}
          leftOver={null}
          onCloseLeft={() => {}}
          right={null}
          rightOver="queue"
          onCloseRight={close}
          top={null}
          page={null}
          isContainer
          cover={null}
        />,
      ),
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
  });

  it('goes away with Escape, also over the fullscreen player', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog" class="lyrics-fullscreen">');
    await escape();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('leaves Escape to whatever is open on top of it', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog">');
    await escape();
    document.body.lastElementChild!.outerHTML = '<div class="bside-popover">';
    await escape();
    expect(close).not.toHaveBeenCalled();
  });
});
