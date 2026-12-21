import { describe, expect, it } from 'vitest';
import { buildPaletteFromHsl, paletteFromRgbInt } from './extractColor';

describe('cover palettes', () => {
  it('keep the accent legible for black, white and everything between', () => {
    for (const l of [0, 0.05, 0.3, 0.5, 0.63, 0.8, 1]) {
      const channels = buildPaletteFromHsl(200, 0.7, l).rgb.split(', ').map(Number);
      const lightness = (Math.max(...channels) + Math.min(...channels)) / 2 / 255;
      expect(lightness, `input l=${l}`).toBeGreaterThan(0.57);
      expect(lightness, `input l=${l}`).toBeLessThan(0.69);
    }
  });

  it("read Spotify's colors with or without alpha, also as signed 32-bit numbers", () => {
    const rgbOnly = paletteFromRgbInt(0x1db954);
    expect(paletteFromRgbInt(0xff1db954)).toEqual(rgbOnly);
    expect(paletteFromRgbInt(0xff1db954 - 2 ** 32)).toEqual(rgbOnly);
  });
});
