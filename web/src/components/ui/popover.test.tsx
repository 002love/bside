// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PopoverSurface } from './popover';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('lets the time selector own its portaled options and the first Escape', async () => {
  const box = document.createElement('div');
  const anchor = document.createElement('button');
  const list = document.createElement('div');
  list.id = 'periods';
  list.role = 'listbox';
  const option = document.createElement('div');
  list.append(option);
  document.body.append(box, anchor, list);
  const close = vi.fn();
  const root = createRoot(box);
  const render = (expanded: boolean) =>
    act(async () => root.render(
      <PopoverSurface open onClose={close} anchorRef={{ current: anchor }}>
        <button type="button" role="combobox" aria-controls={list.id} aria-expanded={expanded}>
          Time range
        </button>
      </PopoverSurface>,
    ));
  const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  try {
    await render(true);
    option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    escape();
    expect(close).not.toHaveBeenCalled();
    await render(false);
    escape();
    expect(close).toHaveBeenCalledOnce();
    box.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    box.remove();
    anchor.remove();
    list.remove();
  }
});
