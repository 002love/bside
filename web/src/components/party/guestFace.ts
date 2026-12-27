/** Every number a face needs, from the name alone. The same name gives the same ones on every phone. */
function numbersOf(name: string) {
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

/** Once around the rainbow. */
export const BACKGROUNDS = [
  '#ff5f57',
  '#ff8a3d',
  '#ffb32e',
  '#ffdf4d',
  '#b4e34f',
  '#4fcf78',
  '#2cc7ac',
  '#4cc9f0',
  '#4d8dff',
  '#7b70ff',
  '#b574ff',
  '#f06bd6',
  '#ff8db8',
];
const PEOPLE = [
  '#ffe1cc',
  '#fbcfa8',
  '#eeb68a',
  '#d99e6c',
  '#bf8153',
  '#a0653f',
  '#855035',
  '#6d412d',
];
const CREATURES = ['#8fe0a0', '#8cc8ff', '#c9a9ff', '#ffa3cb'];
const HAIR = [
  '#2b2333',
  '#2b2333',
  '#6e4029',
  '#a85a32',
  '#f0793a',
  '#f8d067',
  '#ece9f2',
  '#ff6fae',
  '#27c4b4',
  '#4b7dff',
  '#8d5cf0',
  '#e53e4d',
];
const ACCENTS = [
  '#ff4d6d',
  '#ff9d2e',
  '#ffd93d',
  '#37d67a',
  '#22c3e6',
  '#4a7dff',
  '#a463ff',
  '#ff7ac6',
  '#f7f4ff',
  '#38304a',
];

/** How far two colors are apart, roughly as the eye sees it. */
export function distance(a: string, b: string): number {
  const [from, to] = [a, b].map((hex) => parseInt(hex.slice(1), 16));
  const part = (shift: number) => ((from >> shift) & 255) - ((to >> shift) & 255);
  return Math.sqrt(2 * part(16) ** 2 + 4 * part(8) ** 2 + 3 * part(0) ** 2);
}

const pick = <T>(options: readonly T[], number: number) =>
  options[Math.floor(number * options.length)];
/** A color that can be told from the ones it touches. */
const pickApart = (options: readonly string[], number: number, ...touching: string[]) =>
  pick(
    options.filter((color) => touching.every((other) => distance(color, other) > 170)),
    number,
  );

/** What a face is put together from: colors, and a number from 0 to 1 for each part. */
export function guestFace(name: string) {
  const number = numbersOf(name);
  const background = pick(BACKGROUNDS, number(0));
  const isCreature = number(1) < 0.2;
  const skin = pickApart(isCreature ? CREATURES : PEOPLE, number(2), background);
  const hair = pickApart(HAIR, number(3), background, skin);
  return {
    background,
    isCreature,
    skin,
    hair,
    accent: pickApart(ACCENTS, number(4), background, hair, skin),
    shirt: pickApart(ACCENTS, number(5), background, skin),
    head: number(6),
    ears: number(7),
    eyes: number(8),
    brows: number(9),
    nose: number(10),
    mouth: number(11),
    hairdo: number(12),
    top: number(13),
    glasses: number(14),
    beard: number(15),
    cheeks: number(16),
    earring: number(17),
    print: number(18),
  };
}
export type GuestFace = ReturnType<typeof guestFace>;
