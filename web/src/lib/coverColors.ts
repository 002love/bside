/**
 * The backgrounds of the player, from the pixels of a cover. Everything here works in OKLab, where
 * the same step looks equally large in every color, so a cover can get darker without another hue.
 * Unlike the accent, these colors are never made up: a grey cover stays grey.
 */

export type Rgb = [number, number, number];
type Lab = [number, number, number];

const toLinearSlow = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const TO_LINEAR_LUT = Float64Array.from({ length: 256 }, (_, channel) => toLinearSlow(channel));
const toLinear = (channel: number) =>
  channel >= 0 && channel <= 255 && (channel | 0) === channel
    ? TO_LINEAR_LUT[channel]
    : toLinearSlow(channel);

const fromLinear = (c: number) => {
  const channel = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055;
  return Math.min(255, Math.max(0, Math.round(channel * 255)));
};
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function rgbToOklab(red: number, green: number, blue: number): Lab {
  const r = toLinear(red);
  const g = toLinear(green);
  const b = toLinear(blue);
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

/** Pre-converted OKLab pixel buffer shared across field, glow blur, and lamp extraction. */
export interface OklabPixels {
  /** Flat `count * 3` float64 OKLab triplets `[L, a, b, ...]` (exact IEEE-754 parity with `rgbToOklab`). */
  lab: Float64Array;
  /** Original RGBA pixel buffer (for alpha gating and RGB consumers). */
  rgba: Uint8ClampedArray;
  /** Total pixel count (`rgba.length / 4`). */
  count: number;
}

/** Converts an RGBA pixel buffer to OKLab once so field, blur, and lamps share a single pass. */
export function pixelsToOklab(data: Uint8ClampedArray): OklabPixels {
  const count = data.length >> 2;
  const lab = new Float64Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const p = i * 4;
    const r = TO_LINEAR_LUT[data[p]];
    const g = TO_LINEAR_LUT[data[p + 1]];
    const b = TO_LINEAR_LUT[data[p + 2]];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const lp = i * 3;
    lab[lp] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    lab[lp + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    lab[lp + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  }
  return { lab, rgba: data, count };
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
 * The one color a cover stands for, computed from pre-converted `OklabPixels`.
 */
export function fieldFromOklab(oklab: OklabPixels): Rgb | null {
  const { lab, rgba, count } = oklab;
  const size = Math.round(Math.sqrt(count));
  const hues = Array.from({ length: HUES }, () => ({ weight: 0, L: 0, a: 0, b: 0 }));
  const all = { weight: 0, L: 0, a: 0, b: 0 };
  let colored = 0;

  const add = (sum: typeof all, L: number, a: number, b: number, weight: number) => {
    sum.weight += weight;
    sum.L += L * weight;
    sum.a += a * weight;
    sum.b += b * weight;
  };

  for (let i = 0; i < count; i += 1) {
    if (rgba[i * 4 + 3] < 180) continue;
    const lp = i * 3;
    const L = lab[lp];
    const a = lab[lp + 1];
    const b = lab[lp + 2];
    const chroma = Math.hypot(a, b);
    add(all, L, a, b, 1);
    if (chroma < MIN_CHROMA || L < 0.18) continue;
    colored += 1;

    const x = i % size;
    const y = Math.floor(i / size);
    const isRim = Math.min(x, y, size - 1 - x, size - 1 - y) < size * 0.12;
    const hue = ((Math.atan2(b, a) / (2 * Math.PI)) * HUES + HUES) % HUES;
    const isSkin = chroma < 0.1 && hue > 1 && hue < 2.8;
    const weight = (isRim ? 3 : 1) * (isSkin ? 0.4 : 1) * (0.05 + Math.min(chroma, 0.16) * 0.25);
    // Shared between the two nearest hues, so that a color between them does not lose to a third.
    const share = hue - Math.floor(hue);
    add(hues[Math.floor(hue)], L, a, b, weight * (1 - share));
    add(hues[(Math.floor(hue) + 1) % HUES], L, a, b, weight * share);
  }

  if (all.weight === 0) return null;
  const best = hues.reduce((a, b) => (b.weight > a.weight ? b : a));
  const { weight, L, a, b } = colored > all.weight * 0.16 ? best : all;
  return toField([L / weight, a / weight, b / weight]);
}

/**
 * The one color a cover stands for. Its rim counts more than its middle, as that is mostly the
 * background of the picture, and colors that could be skin or wood count less. Null for a picture
 * with nothing in it.
 */
export function fieldFromPixels(data: Uint8ClampedArray): Rgb | null {
  return fieldFromOklab(pixelsToOklab(data));
}

/** How far the colors of the cover run into each other, as a share of its width. */
const GLOW_BLUR = 0.11;
/** Blurring brings everything close to the average. This much further apart it looks like the cover again. */
const GLOW_CONTRAST = 1.7;

/** Bounded LRU of precomputed flat Gaussian weights tables keyed by `${sourceSize}:${size}`. */
export const WEIGHT_TABLE_CACHE_LIMIT = 16;
const weightTableCache = new Map<string, Float32Array>();

/** Number of cached Gaussian weight tables (for tests). */
export function weightTableCacheSize(): number {
  return weightTableCache.size;
}

function getGlowWeights(sourceSize: number, size: number): Float32Array {
  const key = `${sourceSize}:${size}`;
  let table = weightTableCache.get(key);
  if (table) {
    weightTableCache.delete(key);
    weightTableCache.set(key, table);
    return table;
  }
  table = new Float32Array(size * sourceSize);
  const invSigma = 1 / (sourceSize * GLOW_BLUR);
  for (let out = 0; out < size; out += 1) {
    const center = ((out + 0.5) / size) * sourceSize - 0.5;
    const rowOff = out * sourceSize;
    for (let x = 0; x < sourceSize; x += 1) {
      const d = (x - center) * invSigma;
      table[rowOff + x] = Math.exp(-0.5 * d * d);
    }
  }
  weightTableCache.set(key, table);
  while (weightTableCache.size > WEIGHT_TABLE_CACHE_LIMIT) {
    const oldest = weightTableCache.keys().next().value;
    if (oldest === undefined) break;
    weightTableCache.delete(oldest);
  }
  return table;
}

export interface BlurredCoverOklab {
  /** Flat `size * size * 3` OKLab triplets `[L, a, b, ...]`. */
  lab: Float32Array;
  meanL: number;
  meanA: number;
  meanB: number;
  size: number;
}

/**
 * Separable Gaussian blur of pre-converted `OklabPixels` into a flat `Float32Array`, shared
 * between dark and bright glow variants without re-converting RGB to OKLab.
 */
export function blurCoverFromOklab(
  oklab: OklabPixels,
  sourceSize: number,
  size: number,
): BlurredCoverOklab {
  const srcCount = sourceSize * sourceSize;
  const source = new Float32Array(srcCount * 4);
  const { lab: srcLab } = oklab;
  for (let i = 0; i < srcCount; i += 1) {
    const lp = i * 3;
    const L = srcLab[lp];
    const a = srcLab[lp + 1];
    const b = srcLab[lp + 2];
    const say = 0.15 + Math.min(0.2, Math.hypot(a, b)) * 5;
    const p = i * 4;
    source[p] = L * say;
    source[p + 1] = a * say;
    source[p + 2] = b * say;
    source[p + 3] = say;
  }

  const weights = getGlowWeights(sourceSize, size);
  const wide = new Float32Array(sourceSize * size * 4);

  // Horizontal pass: sourceSize x sourceSize -> sourceSize x size
  for (let y = 0; y < sourceSize; y += 1) {
    const srcRow = y * sourceSize;
    const wideRow = y * size;
    for (let ox = 0; ox < size; ox += 1) {
      const wRow = ox * sourceSize;
      let sL = 0;
      let sA = 0;
      let sB = 0;
      let sW = 0;
      for (let x = 0; x < sourceSize; x += 1) {
        const w = weights[wRow + x];
        const sp = (srcRow + x) * 4;
        sL += source[sp] * w;
        sA += source[sp + 1] * w;
        sB += source[sp + 2] * w;
        sW += source[sp + 3] * w;
      }
      const wp = (wideRow + ox) * 4;
      wide[wp] = sL;
      wide[wp + 1] = sA;
      wide[wp + 2] = sB;
      wide[wp + 3] = sW;
    }
  }

  // Vertical pass: sourceSize x size -> size x size (normalized OKLab)
  const outCount = size * size;
  const lab = new Float32Array(outCount * 3);
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;

  for (let oy = 0; oy < size; oy += 1) {
    const wRow = oy * sourceSize;
    const outRow = oy * size;
    for (let ox = 0; ox < size; ox += 1) {
      let sL = 0;
      let sA = 0;
      let sB = 0;
      let sW = 0;
      for (let y = 0; y < sourceSize; y += 1) {
        const w = weights[wRow + y];
        const wp = (y * size + ox) * 4;
        sL += wide[wp] * w;
        sA += wide[wp + 1] * w;
        sB += wide[wp + 2] * w;
        sW += wide[wp + 3] * w;
      }
      const invSay = 1 / sW;
      const L = sL * invSay;
      const a = sA * invSay;
      const b = sB * invSay;
      const lp = (outRow + ox) * 3;
      lab[lp] = L;
      lab[lp + 1] = a;
      lab[lp + 2] = b;
      sumL += L;
      sumA += a;
      sumB += b;
    }
  }

  return {
    lab,
    meanL: sumL / outCount,
    meanA: sumA / outCount,
    meanB: sumB / outCount,
    size,
  };
}

/**
 * Separable Gaussian blur of `data` in OKLab into a flat `Float32Array`, shared between dark and
 * bright glow variants so a cover is only blurred once.
 */
export function blurCoverOklab(
  data: Uint8ClampedArray,
  sourceSize: number,
  size: number,
): BlurredCoverOklab {
  return blurCoverFromOklab(pixelsToOklab(data), sourceSize, size);
}

/** Tone-maps a pre-blurred OKLab cover into RGBA pixels for dark or bright glow. */
export function renderGlowFromBlur(
  blurred: BlurredCoverOklab,
  isBright = false,
): Uint8ClampedArray<ArrayBuffer> {
  const { lab, meanL, meanA, meanB, size } = blurred;
  const [low, middle, high] = isBright ? [0.22, 0.47, 0.6] : [0.14, 0.33, 0.43];
  const darken = Math.min(isBright ? 1.15 : 0.78, middle / Math.max(meanL, 0.01));
  const most = isBright ? 0.19 : 0.14;
  const count = size * size;
  const out = new Uint8ClampedArray(count * 4);

  for (let i = 0; i < count; i += 1) {
    const lp = i * 3;
    const L = meanL + (lab[lp] - meanL) * GLOW_CONTRAST;
    const a = meanA + (lab[lp + 1] - meanA) * GLOW_CONTRAST;
    const b = meanB + (lab[lp + 2] - meanB) * GLOW_CONTRAST;
    const chroma = Math.hypot(a, b);
    const keep = chroma > most ? most / chroma : 1;
    const [r, g, bl] = oklabToRgb(clamp(L * darken, low, high), a * keep, b * keep);
    const op = i * 4;
    out[op] = r;
    out[op + 1] = g;
    out[op + 2] = bl;
    out[op + 3] = 255;
  }
  return out;
}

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
  return renderGlowFromBlur(blurCoverOklab(data, sourceSize, size), isBright);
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
 * The colors of the lamps around the player, computed from pre-converted `OklabPixels`.
 */
export function lampColorsFromOklab(oklab: OklabPixels, count = 4): Rgb[] {
  const { lab, rgba, count: pixelCount } = oklab;
  const sums = Array.from({ length: HUES }, () => ({ share: 0, weight: 0, L: 0, a: 0, b: 0 }));
  const grey = { weight: 0, L: 0, a: 0, b: 0 };
  let seen = 0;
  let colored = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    if (rgba[i * 4 + 3] < 180) continue;
    seen += 1;
    const lp = i * 3;
    const L = lab[lp];
    const a = lab[lp + 1];
    const b = lab[lp + 2];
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
    const entry: Lab = [L / weight, a / weight, b / weight];
    const hue = ((Math.atan2(entry[2], entry[1]) / (2 * Math.PI)) * HUES + HUES) % HUES;
    const isNew = found.every((other) => {
      const apart = Math.abs(other.hue - hue);
      return Math.min(apart, HUES - apart) >= LAMPS_APART;
    });
    if (isNew) found.push({ lab: entry, hue });
  }
  const main: Lab[] = found.map(({ lab: entry }) => entry);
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

/**
 * The colors of the lamps around the player: those the cover is made of, the one there is most of
 * first. A cover with fewer colors than lamps gets some of them twice, once lighter and once darker.
 */
export function lampColors(data: Uint8ClampedArray, count = 4): Rgb[] {
  return lampColorsFromOklab(pixelsToOklab(data), count);
}
