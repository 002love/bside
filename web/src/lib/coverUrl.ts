export type CoverUrlVariant = 'sample' | 'thumb' | 'full';

/** Spotify 640x640 album/track cover CDN URL. */
const SPOTIFY_ALBUM_640_RE = /^https:\/\/i\.scdn\.co\/image\/ab67616d0000b273([0-9a-f]+)$/;

/** Any Spotify CDN image hash that serves CORS `anonymous` headers. */
const SPOTIFY_CORS_IMAGE_RE =
  /^https:\/\/(?:i\.scdn\.co\/image\/ab67[0-9a-f]+|image-cdn-(?:ak|fa)\.spotifycdn\.com\/image\/[0-9a-f]+|mosaic\.scdn\.co\/\d+\/[0-9a-f]+)$/;

const SPOTIFY_ALBUM_64_PREFIX = 'ab67616d00004851';
const SPOTIFY_ALBUM_300_PREFIX = 'ab67616d00001e02';

/** Max CSS dimension (px) for which the 300x300 thumb stays >= 3x HiDPI crisp. */
const THUMB_MAX_CSS_PX = 96;

const DIMENSION_TOKEN_RE = /^(?:[^:[\]]+:)*(w|h|size|inset(?:-[xy])?)-(.+)$/;
const NUMERIC_SCALE_RE = /^(\d+(?:\.\d+)?)$/;
const ARBITRARY_PX_RE = /^\[(\d+(?:\.\d+)?)px\]$/;

/**
 * Rewrites Spotify 640x640 album/cover CDN URLs (`ab67616d0000b273...`) to a smaller
 * size variant when requested:
 * - `'sample'`: 64x64 (`ab67616d00004851`) for canvas color extraction (100x fewer pixels)
 * - `'thumb'`: 300x300 (`ab67616d00001e02`) for small thumbnails <= 96px CSS (4.5x fewer pixels, crisp at 3x HiDPI)
 * - `'full'`: original URL unchanged
 *
 * Non-matching URLs (local, relay, custom, avatars, playlists, non-640 Spotify URLs)
 * and empty/nullish values are returned verbatim.
 */
export function spotifyCoverUrl(url: string, variant: CoverUrlVariant): string;
export function spotifyCoverUrl(
  url: string | null | undefined,
  variant: CoverUrlVariant,
): string | null | undefined;
export function spotifyCoverUrl(
  url: string | null | undefined,
  variant: CoverUrlVariant,
): string | null | undefined {
  if (!url || variant === 'full') return url;
  const match = SPOTIFY_ALBUM_640_RE.exec(url);
  if (!match) return url;
  const prefix = variant === 'sample' ? SPOTIFY_ALBUM_64_PREFIX : SPOTIFY_ALBUM_300_PREFIX;
  return `https://i.scdn.co/image/${prefix}${match[1]}`;
}

/**
 * Whether `url` is a real Spotify CDN hash on `i.scdn.co` that serves CORS headers
 * (`Access-Control-Allow-Origin: *`), so canvas pixel reads can fetch with CORS on the
 * first attempt instead of failing with `SecurityError` on a non-CORS copy.
 */
export function isSpotifyCorsImage(url: string): boolean {
  return SPOTIFY_CORS_IMAGE_RE.test(url);
}

function parseSmallPx(value: string): number | null {
  const scaleMatch = NUMERIC_SCALE_RE.exec(value);
  if (scaleMatch) {
    const px = Number(scaleMatch[1]) * 4;
    return px > 0 && px <= THUMB_MAX_CSS_PX ? px : null;
  }
  const pxMatch = ARBITRARY_PX_RE.exec(value);
  if (pxMatch) {
    const px = Number(pxMatch[1]);
    return px > 0 && px <= THUMB_MAX_CSS_PX ? px : null;
  }
  return null;
}

/**
 * Conservatively checks whether a Tailwind `className` guarantees an explicit small
 * thumbnail box (`<= 96px` on both axes across all responsive/container variants).
 * Returns `false` for `w-full`, `h-full`, `inset-*`, unknown/fluid units, or sizes > 96px.
 */
export function isThumbClassName(className: string | null | undefined): boolean {
  if (!className) return false;
  let hasSmallWidth = false;
  let hasSmallHeight = false;

  for (const token of className.trim().split(/\s+/)) {
    const match = DIMENSION_TOKEN_RE.exec(token);
    if (!match) continue;
    const [, prop, value] = match;
    if (prop.startsWith('inset')) return false;

    const px = parseSmallPx(value);
    if (px === null) return false;

    if (prop === 'w') hasSmallWidth = true;
    else if (prop === 'h') hasSmallHeight = true;
    else {
      hasSmallWidth = true;
      hasSmallHeight = true;
    }
  }

  return hasSmallWidth && hasSmallHeight;
}
