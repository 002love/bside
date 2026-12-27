// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { whatIsOnTop } from '@/lib/onTop';
import { NowPlayingSide } from './NowPlayingSide';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the queue in the fullscreen player', () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();
  /** The view below, which closes with the same key. */
  const onBelow = vi.fn();

  const show = (open: boolean, isQuiet = false) =>
    act(async () =>
      root.render(
        <NowPlayingSide open={open} isQuiet={isQuiet} onClose={onClose}>
          <button type="button">A song</button>
        </NowPlayingSide>,
      ),
    );
  const pressEscape = () =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
  const side = () => host.querySelector<HTMLElement>('aside');

  beforeEach(() => {
    vi.clearAllMocks();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    window.addEventListener('keydown', onBelow);
  });
  afterEach(async () => {
    window.removeEventListener('keydown', onBelow);
    await act(async () => root.unmount());
    document.body.replaceChildren();
  });

  it('goes with Escape before the view below it', async () => {
    await show(false);
    expect(side()).toBeNull();
    await pressEscape();
    expect(onClose).not.toHaveBeenCalled();
    expect(onBelow).toHaveBeenCalledOnce();

    await show(true);
    await pressEscape();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onBelow).toHaveBeenCalledOnce();
  });

  it('leaves Escape to a menu on top of it', async () => {
    await show(true);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.append(menu);
    await pressEscape();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('is part of the view, so the keys of the view still work', async () => {
    await show(true);
    expect(side()).not.toBeNull();
    expect(whatIsOnTop()).toBeNull();
  });

  it('says when nobody has moved for a while', async () => {
    await show(true);
    expect(side()!.dataset.quiet).toBeUndefined();
    await show(true, true);
    expect(side()!.dataset.quiet).toBe('true');
    expect(side()!.textContent).toBe('A song');
  });
});
