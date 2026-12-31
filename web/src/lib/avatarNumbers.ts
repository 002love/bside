/** Every number a face needs, from the name alone. The same name gives the same ones on every phone. */
export function avatarNumbers(name: string) {
  let seed = 0x811c9dc5;
  // "Zoë" from a Mac and "zoë " from Android are one guest. The host also joins up spaces.
  const letters = name.trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase();
  for (const letter of letters) {
    seed = Math.imul(seed ^ (letter.codePointAt(0) ?? 0), 0x01000193);
  }
  // Each part mixes the seed with its own place, so that no two of them go together.
  return (part: number) => {
    let bits = (seed ^ Math.imul(part + 1, 0x9e3779b9)) >>> 0;
    bits = Math.imul(bits ^ (bits >>> 16), 0x85ebca6b);
    bits = Math.imul(bits ^ (bits >>> 13), 0xc2b2ae35);
    return ((bits ^ (bits >>> 16)) >>> 0) / 2 ** 32;
  };
}
