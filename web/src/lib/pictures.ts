const SPOTIFY_PICTURE = /^https:\/\/(?:i\.scdn\.co|mosaic\.scdn\.co|[\w-]+(?:\.[\w-]+)*\.spotifycdn\.com)\//;

/** Whether this page comes from the bside on the same computer, whose disk is right here. */
export function isOnThisComputer(host: string = globalThis.location?.hostname ?? ''): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/**
 * Where to load a picture from. On its own computer bside keeps covers and photos on the disk, so
 * they are there at once and without the internet. From anywhere else they come from Spotify, which
 * is closer than a bside at home.
 */
export function pictureUrl(url: string, isHere: boolean = isOnThisComputer()): string {
  if (!isHere || !SPOTIFY_PICTURE.test(url)) return url;
  return `/api/picture?url=${encodeURIComponent(url)}`;
}
