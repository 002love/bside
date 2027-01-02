import { describe, expect, it } from 'vitest';
import {
  WEIGHT_TABLE_CACHE_LIMIT,
  blurCoverFromOklab,
  blurCoverOklab,
  fieldFromOklab,
  fieldFromPixels,
  glowPixels,
  lampColors,
  lampColorsFromOklab,
  oklabToRgb,
  pixelsToOklab,
  rgbToOklab,
  weightTableCacheSize,
} from './coverColors';

type Rgb = [number, number, number];

/** A square picture, painted by a function of its place. */
function picture(size: number, paint: (x: number, y: number) => Rgb): Uint8ClampedArray {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) data.set([...paint(x, y), 255], (y * size + x) * 4);
  }
  return data;
}

const chroma = (rgb: Rgb) => {
  const [, a, b] = rgbToOklab(...rgb);
  return Math.hypot(a, b);
};
const hue = (rgb: Rgb) => {
  const [, a, b] = rgbToOklab(...rgb);
  return (Math.atan2(b, a) * 180) / Math.PI;
};

describe('fieldFromPixels', () => {
  it('leaves a grey cover grey', () => {
    const field = fieldFromPixels(picture(24, (x) => [x * 10, x * 10, x * 10]))!;
    expect(chroma(field)).toBeLessThan(0.01);
  });

  it('keeps the hue of the cover and is dark enough for white text', () => {
    for (const paint of [[200, 60, 40], [240, 220, 60], [40, 90, 200], [250, 180, 210]] as Rgb[]) {
      const field = fieldFromPixels(picture(24, () => paint))!;
      expect(Math.abs(hue(field) - hue(paint)), `hue of ${paint}`).toBeLessThan(8);
      expect(rgbToOklab(...field)[0], `lightness of ${paint}`).toBeLessThan(0.4);
      expect(rgbToOklab(...field)[0], `lightness of ${paint}`).toBeGreaterThan(0.2);
    }
  });

  it('takes the background of a portrait, not the skin', () => {
    const field = fieldFromPixels(
      picture(24, (x, y) =>
        x > 6 && x < 18 && y > 6 && y < 18 ? [214, 170, 140] : [40, 110, 120],
      ),
    )!;
    expect(field[2]).toBeGreaterThan(field[0]);
  });

  it('has nothing to say about an empty picture', () => {
    expect(fieldFromPixels(new Uint8ClampedArray(24 * 24 * 4))).toBeNull();
  });
});

describe('glowPixels', () => {
  const half = picture(24, (x) => (x < 12 ? [230, 60, 40] : [40, 80, 220]));

  it('keeps the colors where they were and has no edges', () => {
    const size = 64;
    const glow = glowPixels(half, 24, size);
    const at = (x: number): Rgb => {
      const i = (32 * size + x) * 4;
      return [glow[i], glow[i + 1], glow[i + 2]];
    };
    expect(at(1)[0]).toBeGreaterThan(at(1)[2]);
    expect(at(62)[2]).toBeGreaterThan(at(62)[0]);
    for (let x = 1; x < size; x += 1) {
      const step = Math.max(...at(x).map((c, i) => Math.abs(c - at(x - 1)[i])));
      expect(step, `at ${x}`).toBeLessThan(20);
    }
  });

  it('never gets so light that white text is lost', () => {
    const glow = glowPixels(picture(24, () => [255, 252, 240]), 24, 16);
    expect(rgbToOklab(glow[0], glow[1], glow[2])[0]).toBeLessThan(0.45);
  });

  it('does not invent color for a grey cover', () => {
    const cover = picture(24, (x) => [x * 10, x * 10, x * 10]);
    for (const bright of [false, true]) {
      const glow = glowPixels(cover, 24, 16, bright);
      expect(chroma([glow[0], glow[1], glow[2]])).toBeLessThan(0.012);
    }
  });

  it('brightens the same colors on a drop and keeps white text readable', () => {
    const normal = glowPixels(half, 24, 16);
    const bright = glowPixels(half, 24, 16, true);
    for (const i of [0, 60]) {
      const [before] = rgbToOklab(normal[i], normal[i + 1], normal[i + 2]);
      const [after] = rgbToOklab(bright[i], bright[i + 1], bright[i + 2]);
      expect(after).toBeGreaterThan(before);
      expect(after).toBeLessThan(0.61);
    }
    expect(bright[0]).toBeGreaterThan(bright[2]);
    expect(bright[60]).toBeLessThan(bright[62]);
  });
});

describe('oklab', () => {
  it('goes there and back', () => {
    for (const rgb of [[0, 0, 0], [255, 255, 255], [12, 200, 99], [180, 20, 240]] as Rgb[]) {
      oklabToRgb(...rgbToOklab(...rgb)).forEach((channel, i) =>
        expect(Math.abs(channel - rgb[i])).toBeLessThan(1.5),
      );
    }
  });
});

describe('lampColors', () => {
  const light = (rgb: Rgb) => rgbToOklab(...rgb)[0];

  it('has a lamp for each color the cover is made of, the largest first', () => {
    const lamps = lampColors(
      picture(48, (x) => (x < 24 ? [30, 70, 200] : x < 38 ? [200, 40, 40] : [10, 10, 12])),
    );
    expect(lamps).toHaveLength(4);
    expect(Math.abs(hue(lamps[0]) - hue([30, 70, 200]))).toBeLessThan(12);
    expect(Math.abs(hue(lamps[1]) - hue([200, 40, 40]))).toBeLessThan(12);
    // The other two are these again, a little lighter or darker.
    expect(Math.abs(hue(lamps[2]) - hue(lamps[0]))).toBeLessThan(12);
    expect(light(lamps[2])).not.toBeCloseTo(light(lamps[0]), 2);
  });

  it('shines even for a dark cover, like its strongest color', () => {
    const lamps = lampColors(picture(48, (x) => (x % 8 === 0 ? [120, 20, 140] : [14, 8, 16])));
    for (const lamp of lamps) expect(light(lamp)).toBeGreaterThan(0.45);
    expect(chroma(lamps[0])).toBeGreaterThan(0.1);
  });

  it('stays grey for a grey cover, and shows a small strong color too', () => {
    for (const lamp of lampColors(picture(48, (x) => [x * 5, x * 5, x * 5]))) {
      expect(chroma(lamp)).toBeLessThan(0.01);
    }
    const sticker = lampColors(
      picture(48, (x, y) => (x < 10 && y < 10 ? [220, 20, 20] : [120, 120, 120])),
    );
    expect(chroma(sticker[0])).toBeLessThan(0.02);
    expect(chroma(sticker[1])).toBeGreaterThan(0.15);
  });

  it('turns yellow to amber, as a dim yellow would be olive', () => {
    const [lamp] = lampColors(picture(48, () => [232, 200, 64]));
    expect(hue(lamp)).toBeLessThan(80);
    expect(hue(lamp)).toBeGreaterThan(55);
    const [green] = lampColors(picture(48, () => [40, 180, 80]));
    expect(Math.abs(hue(green) - hue([40, 180, 80]))).toBeLessThan(3);
  });

  it('has a light even for a black or an empty picture', () => {
    expect(lampColors(picture(8, () => [0, 0, 0]))).toHaveLength(4);
    expect(lampColors(new Uint8ClampedArray(64))).toHaveLength(4);
  });
});

describe('shared single-pass OKLab and bounded weight table cache', () => {
  it('produces identical outputs from shared pixelsToOklab across field, blur, and lamps', () => {
    const sample = picture(24, (x, y) => [
      (x * 11) % 256,
      (y * 9 + 40) % 256,
      ((x + y) * 7 + 80) % 256,
    ]);
    const oklab = pixelsToOklab(sample);

    expect(fieldFromOklab(oklab)).toEqual(fieldFromPixels(sample));
    expect(blurCoverFromOklab(oklab, 24, 32)).toEqual(blurCoverOklab(sample, 24, 32));
    expect(lampColorsFromOklab(oklab)).toEqual(lampColors(sample));
  });

  it('bounds weightTableCache to WEIGHT_TABLE_CACHE_LIMIT entries', () => {
    const sample = picture(8, () => [120, 80, 200]);
    for (let size = 4; size < 4 + WEIGHT_TABLE_CACHE_LIMIT + 12; size += 1) {
      blurCoverOklab(sample, 8, size);
    }
    expect(weightTableCacheSize()).toBeLessThanOrEqual(WEIGHT_TABLE_CACHE_LIMIT);
  });
});
