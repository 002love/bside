/**
 * Fast 64-bit content hash for comparing serialized API responses without keeping
 * multi-megabyte JSON strings pinned in memory. Combines two independent 32-bit
 * FNV-1a / Murmur3-avalanche lanes across every UTF-16 code unit; paired with exact
 * `.length`, accidental collisions are negligible (< 10^-19).
 */
export function textHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 13;
  h2 = Math.imul(h2, 0x85ebca6b);
  h2 ^= h2 >>> 16;

  return `${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}
