import { describe, expect, it } from 'vitest';
import {
  buildPaletteFromHsl,
  fallbackPaletteForSeed,
  paletteFromRgbInt,
  type AccentPalette,
} from './extractColor';

type Rgb = [number, number, number];

function parseRgb(css: string): Rgb {
  const match = css.match(/^rgba?\((\d+), (\d+), (\d+)(?:, [\d.]+)?\)$/);
  if (!match) throw new Error(`not an rgb() color: ${css}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function lightness([r, g, b]: Rgb): number {
  return (Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255;
}

function expectWellFormed(palette: AccentPalette) {
  const accent = parseRgb(palette.accent);
  for (const channel of [...accent, ...parseRgb(palette.wash), ...parseRgb(palette.washMid)]) {
    expect(Number.isInteger(channel)).toBe(true);
    expect(channel).toBeGreaterThanOrEqual(0);
    expect(channel).toBeLessThanOrEqual(255);
  }
  // `soft` and `rgb` are the accent color with an alpha / as a bare tuple.
  expect(palette.soft).toBe(`rgba(${accent.join(', ')}, 0.2)`);
  expect(palette.rgb).toBe(accent.join(', '));
  expect(palette.wash).toMatch(/, 0\.62\)$/);
  expect(palette.washMid).toMatch(/, 0\.34\)$/);
}

describe('buildPaletteFromHsl', () => {
  it('produces the expected palette for pure red', () => {
    expect(buildPaletteFromHsl(0, 1, 0.5)).toEqual({
      accent: 'rgb(244, 52, 52)',
      soft: 'rgba(244, 52, 52, 0.2)',
      wash: 'rgba(136, 17, 17, 0.62)',
      washMid: 'rgba(68, 14, 14, 0.34)',
      rgb: '244, 52, 52',
    });
  });

  it.each([
    [0, 1, 0.5],
    [120, 0.4, 0.1],
    [240, 0.9, 0.95],
    [300, 0.05, 0.5],
    [359.9, 0, 0],
    [42, 1, 1],
  ])('builds a well-formed palette for hsl(%d, %d, %d)', (h, s, l) => {
    expectWellFormed(buildPaletteFromHsl(h, s, l));
  });

  it('keeps the accent in a legible lightness band regardless of input lightness', () => {
    for (const l of [0, 0.05, 0.3, 0.5, 0.63, 0.8, 1]) {
      const accentL = lightness(parseRgb(buildPaletteFromHsl(200, 0.7, l).accent));
      expect(accentL, `input l=${l}`).toBeGreaterThan(0.57);
      expect(accentL, `input l=${l}`).toBeLessThan(0.69);
    }
  });

  it('boosts weakly saturated hues to a vivid accent', () => {
    const [r, g, b] = parseRgb(buildPaletteFromHsl(120, 0.1, 0.5).accent);
    expect(g - Math.max(r, b)).toBeGreaterThan(100);
  });

  it('renders near-gray input as a light neutral accent', () => {
    const accent = parseRgb(buildPaletteFromHsl(200, 0.02, 0.5).accent);
    expect(Math.max(...accent) - Math.min(...accent)).toBeLessThanOrEqual(12);
    expect(lightness(accent)).toBeGreaterThan(0.7);
  });

  it('wraps hue values outside 0-360', () => {
    expect(buildPaletteFromHsl(480, 0.7, 0.5)).toEqual(buildPaletteFromHsl(120, 0.7, 0.5));
    expect(buildPaletteFromHsl(-240, 0.7, 0.5)).toEqual(buildPaletteFromHsl(120, 0.7, 0.5));
  });
});

describe('paletteFromRgbInt', () => {
  it('decodes 0xRRGGBB integers via HSL', () => {
    expect(paletteFromRgbInt(0xff0000)).toEqual(buildPaletteFromHsl(0, 1, 0.5));
    expect(paletteFromRgbInt(0x00ff00)).toEqual(buildPaletteFromHsl(120, 1, 0.5));
    expect(paletteFromRgbInt(0x0000ff)).toEqual(buildPaletteFromHsl(240, 1, 0.5));
  });

  it('treats grays as neutral', () => {
    expect(paletteFromRgbInt(0x808080)).toEqual(buildPaletteFromHsl(0, 0, 128 / 255));
    expect(paletteFromRgbInt(0x000000)).toEqual(buildPaletteFromHsl(0, 0, 0));
  });

  it('picks the right hue when red dominates but blue exceeds green', () => {
    const [r, g, b] = parseRgb(paletteFromRgbInt(0xff0080).accent);
    expect(r).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(g);
  });

  it('ignores alpha bits, including signed 32-bit ARGB values', () => {
    const rgbOnly = paletteFromRgbInt(0x1db954);
    expect(paletteFromRgbInt(0xff1db954)).toEqual(rgbOnly);
    expect(paletteFromRgbInt(0xff1db954 - 2 ** 32)).toEqual(rgbOnly);
  });
});

describe('fallbackPaletteForSeed', () => {
  const DEFAULT = fallbackPaletteForSeed(null);

  it('returns the brand default without a seed', () => {
    expect(DEFAULT).toEqual({
      accent: '#e88b5a',
      soft: 'rgba(232, 139, 90, 0.2)',
      wash: 'rgba(138, 66, 36, 0.55)',
      washMid: 'rgba(62, 30, 18, 0.28)',
      rgb: '232, 139, 90',
    });
    expect(fallbackPaletteForSeed(undefined)).toEqual(DEFAULT);
    expect(fallbackPaletteForSeed('')).toEqual(DEFAULT);
  });

  it('is deterministic for a given seed', () => {
    expect(fallbackPaletteForSeed('spotify:playlist:abc')).toEqual(
      fallbackPaletteForSeed('spotify:playlist:abc'),
    );
  });

  it.each(['spotify:collection', 'spotify:user:bob:collection', 'Liked Songs'])(
    'uses the liked-songs palette for %j',
    (seed) => {
      expect(fallbackPaletteForSeed(seed)).toEqual(buildPaletteFromHsl(256, 0.78, 0.64));
    },
  );

  it.each(['spotify:dj', ' DJ ', 'spotify:playlist:37i9dQZF1EYkqdzj48dyYq'])(
    'uses the DJ palette for %j',
    (seed) => {
      expect(fallbackPaletteForSeed(seed)).toEqual(buildPaletteFromHsl(224, 0.82, 0.62));
    },
  );

  it('spreads other seeds across a small fixed set of well-formed palettes', () => {
    const accents = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const palette = fallbackPaletteForSeed(`spotify:playlist:seed-${i}`);
      expectWellFormed(palette);
      accents.add(palette.accent);
    }
    expect(accents.size).toBeGreaterThan(1);
    expect(accents.size).toBeLessThanOrEqual(8);
    expect(accents.has(DEFAULT.accent)).toBe(false);
  });
});
