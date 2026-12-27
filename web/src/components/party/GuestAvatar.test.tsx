import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GuestAvatar } from './GuestAvatar';
import { distance, guestFace } from './guestFace';

const draw = (name: string, className?: string) =>
  renderToStaticMarkup(<GuestAvatar name={name} className={className} />);
const LETTERS = [...'абвгдежзиклмнопрстуфхцчшэюяabcdefghijklmnopqrstuvwxyz0123456789🎉🦄👑😀🐸'];
const NAMES = [...LETTERS, ...LETTERS.flatMap((a) => LETTERS.map((b) => a + b))];

describe('Guest faces', () => {
  it('gives the same name the same face, however it is typed', () => {
    expect(draw('Sonya')).toBe(draw('  sonYA '));
    expect(draw('Mr  Wolf')).toBe(draw('mr wolf'));
    expect(draw('Zoë')).toBe(draw('Zoe\u0308'));
    expect(draw('ЛЁВА')).toBe(draw('лёва'));
    expect(draw('Sonya')).not.toBe(draw('Sonia'));
  });

  it('spreads even the shortest names evenly over every part', () => {
    const faces = NAMES.map(guestFace);
    const first = faces[0];
    for (const [part, value] of Object.entries(first)) {
      if (typeof value !== 'number') continue;
      const tenths = Array<number>(10).fill(0);
      for (const face of faces) tenths[Math.floor(Number(face[part as 'eyes']) * 10)]++;
      expect(Math.min(...tenths), part).toBeGreaterThan(faces.length / 10 / 1.35);
      expect(Math.max(...tenths), part).toBeLessThan((faces.length / 10) * 1.35);
    }
    expect(new Set(LETTERS.map((name) => draw(name))).size).toBe(LETTERS.length);
  });

  it('always finds colors that can be told apart', () => {
    for (const { background, skin, hair, accent, shirt } of NAMES.map(guestFace)) {
      for (const [a, b] of [
        [background, skin],
        [background, hair],
        [skin, hair],
        [background, accent],
        [hair, accent],
        [background, shirt],
      ]) {
        expect(distance(a, b)).toBeGreaterThan(170);
      }
    }
  });

  it('draws whole faces at every size on the page', () => {
    for (const name of NAMES) expect(draw(name)).not.toMatch(/NaN|undefined/);
    for (const size of ['size-5', 'size-6', 'size-28']) {
      expect(draw('Sam', size)).toMatch(new RegExp(`^<svg [^>]*class="[^"]*${size}"`));
    }
    expect(draw('')).toContain('<svg');
  });
});
