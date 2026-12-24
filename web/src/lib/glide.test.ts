// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { glide } from './glide';

afterEach(() => vi.unstubAllGlobals());

function line() {
  const el = document.createElement('div');
  Object.defineProperty(el, 'offsetHeight', { value: 40 });
  const animate = vi.fn();
  el.animate = animate;
  return { el, animate };
}

describe('glide', () => {
  it('starts every line where it was, the lower ones later', () => {
    const [one, two] = [line(), line()];
    glide(
      [
        { el: one.el, from: 200, to: 140, order: 0 },
        { el: two.el, from: 260, to: 200, order: 1 },
      ],
      600,
    );
    expect(one.animate.mock.calls[0][0][0]).toEqual({ translate: '0 60px' });
    expect(one.animate.mock.calls[0][1].delay).toBe(0);
    expect(two.animate.mock.calls[0][1].delay).toBeGreaterThan(0);
  });

  it('leaves lines alone that nobody sees or that stay where they are', () => {
    const [below, still] = [line(), line()];
    glide(
      [
        { el: below.el, from: 1_260, to: 1_200, order: 9 },
        { el: still.el, from: 100, to: 100, order: 0 },
      ],
      600,
    );
    expect(below.animate).not.toHaveBeenCalled();
    expect(still.animate).not.toHaveBeenCalled();
  });

  it('does not move anything for those who asked for less motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { el, animate } = line();
    glide([{ el, from: 200, to: 140, order: 0 }], 600);
    expect(animate).not.toHaveBeenCalled();
  });

  it('completes all DOM reads before calling el.animate on any line', () => {
    const events: string[] = [];
    const make = (label: string) => {
      const el = document.createElement('div');
      Object.defineProperty(el, 'offsetHeight', {
        get: () => {
          events.push(`read:${label}`);
          return 40;
        },
      });
      el.animate = vi.fn(() => {
        events.push(`write:${label}`);
        return {} as Animation;
      });
      return el;
    };
    glide(
      [
        { el: make('a'), from: 200, to: 140, order: 0 },
        { el: make('b'), from: 260, to: 200, order: 1 },
        { el: make('c'), from: 320, to: 260, order: 2 },
      ],
      600,
    );
    expect(events).toEqual(['read:a', 'read:b', 'read:c', 'write:a', 'write:b', 'write:c']);
  });
});
