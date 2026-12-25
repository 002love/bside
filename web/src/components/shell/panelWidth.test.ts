// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  LEFT_WIDTH,
  RIGHT_WIDTH,
  leftFromDrag,
  readWidth,
  usePanelWidth,
  widthFromKey,
  widthWithin,
} from './panelWidth';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('widthWithin', () => {
  it('stays between the smallest and the largest', () => {
    expect(widthWithin(RIGHT_WIDTH, 300.4)).toBe(300);
    expect(widthWithin(RIGHT_WIDTH, 10)).toBe(220);
    expect(widthWithin(RIGHT_WIDTH, 900)).toBe(420);
  });

  it('leaves the page its room, but never gets smaller than it can be', () => {
    expect(widthWithin(RIGHT_WIDTH, 400, 380)).toBe(380);
    expect(widthWithin(RIGHT_WIDTH, 400, 100)).toBe(220);
  });
});

describe('leftFromDrag', () => {
  it('follows the pointer within the limits', () => {
    expect(leftFromDrag(310)).toEqual({ isStrip: false, width: 310 });
    expect(leftFromDrag(700)).toEqual({ isStrip: false, width: 420 });
  });

  it('holds on at the smallest width, then snaps to the strip of covers', () => {
    expect(leftFromDrag(180)).toEqual({ isStrip: false, width: 200 });
    expect(leftFromDrag(160)).toEqual({ isStrip: false, width: 200 });
    expect(leftFromDrag(159)).toEqual({ isStrip: true, width: 72 });
    expect(leftFromDrag(-40)).toEqual({ isStrip: true, width: 72 });
  });
});

describe('widthFromKey', () => {
  it('moves the edge the way the arrow points', () => {
    expect(widthFromKey('left', 248, 'ArrowRight')).toBe(264);
    expect(widthFromKey('left', 248, 'ArrowLeft')).toBe(232);
    expect(widthFromKey('right', 236, 'ArrowLeft')).toBe(252);
    expect(widthFromKey('right', 236, 'ArrowRight')).toBe(220);
  });

  it('means nothing for other keys', () => {
    expect(widthFromKey('left', 248, 'ArrowUp')).toBeNull();
    expect(widthFromKey('left', 248, 'Enter')).toBeNull();
  });
});

describe('readWidth', () => {
  it('comes back as it was left, within the limits', () => {
    expect(readWidth(LEFT_WIDTH, '333')).toBe(333);
    expect(readWidth(LEFT_WIDTH, '5000')).toBe(420);
  });

  it('is the usual one without a choice', () => {
    expect(readWidth(LEFT_WIDTH, null)).toBe(248);
    expect(readWidth(RIGHT_WIDTH, null)).toBe(236);
    expect(readWidth(RIGHT_WIDTH, 'wide')).toBe(236);
  });
});

describe('usePanelWidth', () => {
  beforeEach(() => window.localStorage.clear());

  it('is remembered on this computer', async () => {
    let state!: ReturnType<typeof usePanelWidth>;
    function Probe() {
      state = usePanelWidth(LEFT_WIDTH);
      return null;
    }
    const first = createRoot(document.createElement('div'));
    await act(async () => first.render(createElement(Probe)));
    expect(state[0]).toBe(248);
    await act(async () => state[1](301));
    expect(state[0]).toBe(301);
    await act(async () => first.unmount());

    const second = createRoot(document.createElement('div'));
    await act(async () => second.render(createElement(Probe)));
    expect(state[0]).toBe(301);
    await act(async () => second.unmount());
  });
});
