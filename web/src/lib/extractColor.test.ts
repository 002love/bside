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

  it('keep the accent readable as text in every hue, also in blue and violet', () => {
    const light = (channel: number) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (r: number, g: number, b: number) =>
      0.2126 * light(r) + 0.7152 * light(g) + 0.0722 * light(b);
    const raised = luminance(0x1b, 0x1b, 0x21); // --surface-raised, the lightest thing it stands on
    for (let hue = 0; hue < 360; hue += 10) {
      const [r, g, b] = buildPaletteFromHsl(hue, 0.9, 0.3).rgb.split(', ').map(Number);
      expect((luminance(r, g, b) + 0.05) / (raised + 0.05), `hue ${hue}`).toBeGreaterThan(4.5);
    }
  });

  it("read Spotify's colors with or without alpha, also as signed 32-bit numbers", () => {
    const rgbOnly = paletteFromRgbInt(0x1db954);
    expect(paletteFromRgbInt(0xff1db954)).toEqual(rgbOnly);
    expect(paletteFromRgbInt(0xff1db954 - 2 ** 32)).toEqual(rgbOnly);
  });
});
