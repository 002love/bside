import { describe, expect, it } from 'vitest';
import {
  describeOffset,
  msToShare,
  shareToMs,
  snapOffset,
  snapThreshold,
  stepThreshold,
} from './syncStage';

describe('the scale', () => {
  it('goes from the middle to a minute at the edge, the same on both sides', () => {
    expect(msToShare(0)).toBe(0);
    expect(msToShare(60_000)).toBeCloseTo(1);
    expect(msToShare(-5000)).toBeCloseTo(-msToShare(5000));
  });

  it('comes back from a place to its time', () => {
    for (const ms of [-5000, -250, 0, 500, 5000, 60_000]) {
      expect(shareToMs(msToShare(ms))).toBeCloseTo(ms);
    }
  });
});

describe('snapping', () => {
  it('keeps the start in quarters of a second and in range', () => {
    expect(snapOffset(610)).toBe(500);
    expect(Object.is(snapOffset(-90), 0)).toBe(true);
    expect(snapOffset(-9000)).toBe(-5000);
    expect(snapOffset(99_000)).toBe(10_000);
  });

  it('uses bigger steps the further apart', () => {
    expect(snapThreshold(4700)).toBe(4500);
    expect(snapThreshold(12_400)).toBe(12_000);
    expect(snapThreshold(43_000)).toBe(45_000);
    expect(snapThreshold(200)).toBe(1500);
  });

  it('gets from one end to the other with the arrow keys', () => {
    let ms = 1500;
    const up = [ms];
    while (ms < 60_000) up.push((ms = stepThreshold(ms, 1)));
    const down = [ms];
    while (ms > 1500) down.push((ms = stepThreshold(ms, -1)));
    expect(up).toEqual(down.reverse());
    expect(stepThreshold(60_000, 1)).toBe(60_000);
    expect(stepThreshold(1500, -1)).toBe(1500);
  });
});

describe('describeOffset', () => {
  it('says who is ahead', () => {
    expect(describeOffset(0)).toBe('You start together');
    expect(describeOffset(500)).toBe('You start ½ s ahead');
    expect(describeOffset(1250)).toBe('You start 1¼ s ahead');
    expect(describeOffset(-2000)).toBe('You start 2 s behind');
    expect(describeOffset(300)).toBe('You start 0.3 s ahead');
  });
});
