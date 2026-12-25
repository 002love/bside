import { describe, expect, it } from 'vitest';
import { edgeSpeed } from '@/components/library/songDrag';

describe('edgeSpeed', () => {
  const speed = (y: number) => edgeSpeed(y, 100, 700);

  it('scrolls near the edges only, faster the closer it gets', () => {
    expect([speed(181), speed(400), speed(619)]).toEqual([0, 0, 0]);
    expect(speed(170)).toBeLessThan(0);
    expect(speed(110)).toBeLessThan(speed(170));
    expect(speed(630)).toBeGreaterThan(0);
    expect(speed(690)).toBeGreaterThan(speed(630));
  });

  it('gets no faster beyond the edge', () => {
    expect(speed(5000)).toBe(speed(700));
    expect(speed(-5000)).toBe(speed(100));
  });
});
