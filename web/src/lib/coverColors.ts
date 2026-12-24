/**
 * The backgrounds of the player, from the pixels of a cover. Everything here works in OKLab, where
 * the same step looks equally large in every color, so a cover can get darker without another hue.
 * Unlike the accent, these colors are never made up: a grey cover stays grey.
 */

export type Rgb = [number, number, number];
type Lab = [number, number, number];

const toLinear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (c: number) => {
  const channel = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055;
  return Math.min(255, Math.max(0, Math.round(channel * 255)));
};
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function rgbToOklab(red: number, green: number, blue: number): Lab {
  const [r, g, b] = [toLinear(red), toLinear(green), toLinear(blue)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToRgb(L: number, a: number, b: number): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const HUES = 12;
/** Less than this is a tint nobody would call a color. */
const MIN_CHROMA = 0.035;
const GREY_CHROMA = 0.03;

/** Dark enough for white text, and no more colorful than what it was made of. */
export function toField([L, a, b]: Lab): Rgb {
  const chroma = Math.hypot(a, b);
  const lightness = clamp(L * 0.72, chroma < GREY_CHROMA ? 0.17 : 0.25, 0.36);
  const keep = chroma > 0.11 ? 0.11 / chroma : 1;
  return oklabToRgb(lightness, a * keep, b * keep);
}

/**
 * The one color a cover stands for. Its rim counts more than its middle, as that is mostly the
 * background of the picture, and colors that could be skin or wood count less. Null for a picture
 * with nothing in it.
 */
export function fieldFromPixels(data: Uint8ClampedArray): Rgb | null {
  const size = Math.round(Math.sqrt(data.length / 4));
  const hues = Array.from({ length: HUES }, () => ({ weight: 0, L: 0, a: 0, b: 0 }));
  const all = { weight: 0, L: 0, a: 0, b: 0 };
  let colored = 0;

  const add = (sum: typeof all, [L, a, b]: Lab, weight: number) => {
    sum.weight += weight;
    sum.L += L * weight;
    sum.a += a * weight;
    sum.b += b * weight;
  };

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 180) continue;
    const lab = rgbToOklab(data[i], data[i + 1], data[i + 2]);
    const [L, a, b] = lab;
    const chroma = Math.hypot(a, b);
    add(all, lab, 1);
    if (chroma < MIN_CHROMA || L < 0.18) continue;
    colored += 1;

    const x = (i / 4) % size;
    const y = Math.floor(i / 4 / size);
    const isRim = Math.min(x, y, size - 1 - x, size - 1 - y) < size * 0.12;
    const hue = ((Math.atan2(b, a) / (2 * Math.PI)) * HUES + HUES) % HUES;
    const isSkin = chroma < 0.1 && hue > 1 && hue < 2.8;
    const weight = (isRim ? 3 : 1) * (isSkin ? 0.4 : 1) * (0.05 + Math.min(chroma, 0.16) * 0.25);
    // Shared between the two nearest hues, so that a color between them does not lose to a third.
    const share = hue - Math.floor(hue);
    add(hues[Math.floor(hue)], lab, weight * (1 - share));
    add(hues[(Math.floor(hue) + 1) % HUES], lab, weight * share);
  }

  if (all.weight === 0) return null;
  const best = hues.reduce((a, b) => (b.weight > a.weight ? b : a));
  const { weight, L, a, b } = colored > all.weight * 0.16 ? best : all;
  return toField([L / weight, a / weight, b / weight]);
}

/** How far the colors of the cover run into each other, as a share of its width. */
const GLOW_BLUR = 0.11;
/** Blurring brings everything close to the average. This much further apart it looks like the cover again. */
const GLOW_CONTRAST = 1.7;

/**
 * The cover with nothing left but its light: `size` × `size` pixels, dark and without an edge, to
 * be stretched over the whole screen. Blurred here once, because blurring in CSS costs every frame.
 */
export function glowPixels(
  data: Uint8ClampedArray,
  sourceSize: number,
  size: number,
  /** The same light when it shines. */
  isBright = false,
): Uint8ClampedArray<ArrayBuffer> {
  // Red next to grey should glow red, not greyish: a pixel counts the more, the more color it has.
  const source = Array.from({ length: sourceSize * sourceSize }, (_, i) => {
    const [L, a, b] = rgbToOklab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    const say = 0.15 + Math.min(0.2, Math.hypot(a, b)) * 5;
    return [L * say, a * say, b * say, say];
  });

  // How much every pixel of the cover adds to each row (and column) of the glow.
  const weights = Array.from({ length: size }, (_, out) => {
    const center = ((out + 0.5) / size) * sourceSize - 0.5;
    return Array.from({ length: sourceSize }, (_unused, x) =>
      Math.exp(-(((x - center) / (sourceSize * GLOW_BLUR)) ** 2) / 2),
    );
  });
  const mix = (pick: (index: number) => number[], row: readonly number[]) => {
    const sum = [0, 0, 0, 0];
    row.forEach((weight, index) => pick(index).forEach((part, c) => (sum[c] += part * weight)));
    return sum;
  };
  const wide = Array.from({ length: sourceSize * size }, (_, i) => {
    const y = Math.floor(i / size);
    return mix((x) => source[y * sourceSize + x], weights[i % size]);
  });
  const blurred = Array.from({ length: size * size }, (_, i): Lab => {
    const [L, a, b, say] = mix((y) => wide[y * size + (i % size)], weights[Math.floor(i / size)]);
    return [L / say, a / say, b / say];
  });

  const mean = [0, 1, 2].map((c) => blurred.reduce((sum, lab) => sum + lab[c], 0) / blurred.length);
  const [low, middle, high] = isBright ? [0.22, 0.47, 0.6] : [0.14, 0.33, 0.43];
  const darken = Math.min(isBright ? 1.15 : 0.78, middle / Math.max(mean[0], 0.01));
  const out = new Uint8ClampedArray(size * size * 4);
  blurred.forEach((lab, i) => {
    const [L, a, b] = lab.map((part, c) => mean[c] + (part - mean[c]) * GLOW_CONTRAST);
    const chroma = Math.hypot(a, b);
    const most = isBright ? 0.19 : 0.14;
    const keep = chroma > most ? most / chroma : 1;
    out.set([...oklabToRgb(clamp(L * darken, low, high), a * keep, b * keep), 255], i * 4);
  });
  return out;
}

/** How much of a cover has to be in a color for it to have a lamp. A strong one needs less. */
const MIN_LAMP_SHARE = 0.02;
/** So many hues apart (of twelve), or it is the same light. */
const LAMPS_APART = 0.9;

/** Where yellow is on the circle of hues, and how far around it a light is turned to amber. */
const YELLOW = 1.62;
const YELLOW_WIDTH = 0.6;
const AMBER_TURN = 0.42;

/** Bright enough to shine in the dark, and no more colorful than what it was made of. */
function toLamp([L, a, b]: Lab, lift: number): Rgb {
  const chroma = Math.hypot(a, b);
  const strength = Math.min(chroma, 0.21);
  // Yellow is a bright color. A dim yellow light looks olive, so it is a little brighter than the
  // others and turns to amber, like a lamp that is turned down.
  const hue = Math.atan2(b, a);
  const yellow = Math.max(0, Math.sin(hue)) * clamp(chroma / 0.1, 0, 1);
  const lightness = clamp(L, 0.56 + 0.14 * yellow, 0.7 + 0.1 * yellow);
  const past = Math.max(0, 1 - Math.abs(hue - YELLOW) / YELLOW_WIDTH);
  const turned = hue - AMBER_TURN * past * clamp(chroma / 0.06, 0, 1);
  return oklabToRgb(lightness + lift, Math.cos(turned) * strength, Math.sin(turned) * strength);
}

/**
 * The colors of the lamps around the player: those the cover is made of, the one there is most of
 * first. A cover with fewer colors than lamps gets some of them twice, once lighter and once darker.
 */
export function lampColors(data: Uint8ClampedArray, count = 4): Rgb[] {
  const sums = Array.from({ length: HUES }, () => ({ share: 0, weight: 0, L: 0, a: 0, b: 0 }));
  const grey = { weight: 0, L: 0, a: 0, b: 0 };
  let seen = 0;
  let colored = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 180) continue;
    seen += 1;
    const [L, a, b] = rgbToOklab(data[i], data[i + 1], data[i + 2]);
    if (L < 0.18) continue;
    const chroma = Math.hypot(a, b);
    if (chroma < MIN_CHROMA) {
      grey.weight += L;
      grey.L += L * L;
      grey.a += a * L;
      grey.b += b * L;
      continue;
    }
    colored += 1;
    const hue = ((Math.atan2(b, a) / (2 * Math.PI)) * HUES + HUES) % HUES;
    const sum = sums[Math.floor(hue)];
    // A lamp shines like the strongest pixels of its color and not like their shadows.
    const weight = chroma ** 2 * L;
    sum.share += 0.3 + Math.min(chroma, 0.2) * 9;
    sum.weight += weight;
    sum.L += L * weight;
    sum.a += a * weight;
    sum.b += b * weight;
  }

  const found: { lab: Lab; hue: number }[] = [];
  for (const { share, weight, L, a, b } of sums.sort((x, y) => y.share - x.share)) {
    if (found.length === count || weight === 0 || share < seen * MIN_LAMP_SHARE) break;
    const lab: Lab = [L / weight, a / weight, b / weight];
    const hue = ((Math.atan2(lab[2], lab[1]) / (2 * Math.PI)) * HUES + HUES) % HUES;
    const isNew = found.every((other) => {
      const apart = Math.abs(other.hue - hue);
      return Math.min(apart, HUES - apart) >= LAMPS_APART;
    });
    if (isNew) found.push({ lab, hue });
  }
  const main: Lab[] = found.map(({ lab }) => lab);
  // A grey cover with a small red sticker shines grey, with a little red.
  if (grey.weight > 0 && main.length < count && colored < seen * 0.12) {
    main.unshift([grey.L / grey.weight, grey.a / grey.weight, grey.b / grey.weight]);
  }
  if (main.length === 0) main.push([0.5, 0, 0]);
  return Array.from({ length: count }, (_, index) => {
    const round = Math.floor(index / main.length);
    return toLamp(main[index % main.length], [0, 0.07, -0.08, 0.12][round % 4]);
  });
}
