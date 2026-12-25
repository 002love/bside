// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSidePanel, useSidePanel, type UseSidePanelResult } from './useSidePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('readSidePanel', () => {
  it('comes back as it was left', () => {
    expect(readSidePanel('open history')).toEqual({ isOpen: true, tab: 'history' });
    expect(readSidePanel('closed friends')).toEqual({ isOpen: false, tab: 'friends' });
  });

  it('starts closed, on the queue', () => {
    expect(readSidePanel(null)).toEqual({ isOpen: false, tab: 'queue' });
    expect(readSidePanel('open jam')).toEqual({ isOpen: false, tab: 'queue' });
  });
});

describe('useSidePanel', () => {
  let root: Root;
  let panel: UseSidePanelResult;

  interface Place {
    hasRoom: boolean;
    isCovered: boolean;
    isPageFull: boolean;
  }
  function Probe({ hasRoom, isCovered, isPageFull }: Place) {
    panel = useSidePanel(hasRoom, isCovered, isPageFull);
    return null;
  }
  const show = (hasRoom: boolean, isCovered = false, isPageFull = false) =>
    act(async () => root.render(createElement(Probe, { hasRoom, isCovered, isPageFull })));
  const saved = () => window.localStorage.getItem('bside:side-panel');

  beforeEach(() => {
    window.localStorage.clear();
    root = createRoot(document.createElement('div'));
  });
  afterEach(() => act(async () => root.unmount()));

  it('is remembered next to the page', async () => {
    await show(true);
    await act(async () => panel.toggle());
    await act(async () => panel.open('friends'));
    expect(panel).toMatchObject({ isOpen: true, tab: 'friends' });
    expect(saved()).toBe('open friends');
  });

  it('never opens by itself over the page', async () => {
    window.localStorage.setItem('bside:side-panel', 'open history');
    await show(false);
    expect(panel).toMatchObject({ isOpen: false, tab: 'history' });
    await act(async () => panel.toggle());
    expect(panel.isOpen).toBe(true);
    await act(async () => panel.close());
    expect(panel.isOpen).toBe(false);
    // Closing it there says nothing about the wide window.
    expect(saved()).toBe('open history');
  });

  it('remembers what was looked at over the page, but not that it was open', async () => {
    await show(false);
    await act(async () => panel.open('friends'));
    expect(panel).toMatchObject({ isOpen: true, tab: 'friends' });
    expect(saved()).toBe('closed friends');
  });

  it('opens over the fullscreen player and leaves the one next to the page alone', async () => {
    window.localStorage.setItem('bside:side-panel', 'open queue');
    await show(true);
    expect(panel).toMatchObject({ isOpen: true, isBeside: true, isOver: false });
    await show(true, true);
    // Its place stays, so that the page behind the player does not move.
    expect(panel).toMatchObject({ isOpen: false, isBeside: true, isOver: false });
    await act(async () => panel.toggle());
    expect(panel).toMatchObject({ isOpen: true, isOver: true });
    await act(async () => panel.close());
    await show(true);
    expect(panel).toMatchObject({ isOpen: true, isBeside: true, isOver: false });
  });

  it('does not come along into the fullscreen player and out of it', async () => {
    await show(false);
    await act(async () => panel.toggle());
    await show(false, true);
    expect(panel.isOpen).toBe(false);
    await act(async () => panel.toggle());
    await show(false);
    expect(panel.isOpen).toBe(false);
  });

  it('goes away when the room does, and is back with it', async () => {
    window.localStorage.setItem('bside:side-panel', 'open queue');
    await show(true);
    expect(panel.isOpen).toBe(true);
    await show(false);
    expect(panel.isOpen).toBe(false);
    await act(async () => panel.toggle());
    await show(true);
    await show(false);
    expect(panel.isOpen).toBe(false);
  });

  it('is not there on a page that takes the whole place, and is back after it', async () => {
    window.localStorage.setItem('bside:side-panel', 'open queue');
    await show(true, false, true);
    expect(panel).toMatchObject({ isOpen: false, isBeside: false, isOver: false });
    // The fullscreen player covers that page and has the panel as everywhere else.
    await show(true, true, true);
    await act(async () => panel.toggle());
    expect(panel).toMatchObject({ isOpen: true, isBeside: false, isOver: true });
    await show(true);
    expect(panel).toMatchObject({ isOpen: true, isBeside: true });
    expect(saved()).toBe('open queue');
  });
});
