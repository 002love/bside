/* eslint-disable react-refresh/only-export-components -- a box of parts, not components */
import type { ReactNode } from 'react';
import type { GuestFace } from '@/components/party/guestFace';

/*
 * The parts a guest's face is put together from, on a board of 100 by 100. They all keep to the
 * same marks, so any of them go together: the top of the head is at 24, eyes at 38 and 62 across
 * and 53 down, ears at 23 and 77 across, the mouth at 70. Every shape gets the outline INK from
 * the drawing around it. To add a part, add it to its list.
 */
export const INK = '#15101b';
const WHITE = '#fffdf8';
const GOLD = '#ffc93c';
const PINK = '#ff7a93';
const LENS = '#2c2638';

type Part = (face: GuestFace) => ReactNode;
/** A line and nothing inside it. */
const line = (d: string, width?: number, color?: string) => (
  <path d={d} fill="none" strokeWidth={width} stroke={color} />
);
/** A shape without the outline. */
const flat = (d: string, color: string, opacity?: number) => (
  <path d={d} fill={color} stroke="none" opacity={opacity} />
);
const dot = (x: number, y: number, r: number, color: string) => (
  <circle cx={x} cy={y} r={r} fill={color} stroke="none" />
);
/** The same thing for both sides of the face, the second one mirrored. */
const both = (side: ReactNode) => (
  <>
    {side}
    <g transform="matrix(-1 0 0 1 100 0)">{side}</g>
  </>
);
/** A curly edge through the points. */
const curls = (r: number, ...points: [number, number][]) =>
  points.map(([x, y]) => `A${r} ${r} 0 0 1 ${x} ${y}`).join('');

export const HEADS = [
  // Round, square, pointed, long, with full cheeks.
  'M24 50C24 33 35 24 50 24S76 33 76 50C77 72 66 84 50 84S23 72 24 50Z',
  'M24 48C24 32 34 24 50 24S76 32 76 48V67C76 79 69 84 59 84H41C31 84 24 79 24 67Z',
  'M24 48C24 32 34 24 50 24S76 32 76 48C76 66 66 86 50 86S24 66 24 48Z',
  'M25 48C25 32 35 24 50 24S75 32 75 48V65C75 81 65 89 50 89S25 81 25 65Z',
  'M25 47C26 32 36 24 50 24S74 32 75 47C76 52 81 58 81 66C81 79 68 85 50 85S19 79 19 66C19 58 24 52 25 47Z',
];

export const EARS: Part[] = [
  () => both(<circle cx={22.5} cy={56} r={6.5} />),
  () => both(<circle cx={22.5} cy={56} r={6.5} />),
  () => both(<ellipse cx={21} cy={55} rx={8} ry={9.5} />),
  () => both(<path d="M28 46L9 39Q12 57 27 64Z" />),
];

export const NECK = <path d="M41 74V90Q50 97 59 90V74Z" />;
const SHIRT = 'M8 106C8 92 24 89 39 86Q50 97 61 86C76 89 92 92 92 106Z';
export const SHIRTS: Part[] = [
  ({ shirt }) => <path d={SHIRT} fill={shirt} />,
  ({ shirt }) => (
    <>
      <path d={SHIRT} fill={shirt} />
      {both(<path d="M39 85L30 90L42 99L50 93Z" fill={WHITE} />)}
    </>
  ),
  ({ shirt }) => (
    <>
      <path d={SHIRT} fill={shirt} />
      {both(
        <path d="M41 82C30 82 26 89 27 95C35 98 45 97 50 94C44 91 41 87 41 82Z" fill={shirt} />,
      )}
    </>
  ),
  ({ shirt }) => (
    <>
      <path d={SHIRT} fill={shirt} />
      {line('M36 88Q50 104 64 88', 3.5, GOLD)}
      {dot(50, 97, 3.5, GOLD)}
    </>
  ),
];

const eyeWhite = (x: number, r = 8.5) => <circle cx={x} cy={53} r={r} fill={WHITE} />;
const pupil = (x: number, y = 53, r = 4.6) => (
  <>
    {dot(x, y, r, INK)}
    {dot(x + 1.6, y - 1.7, 1.5, WHITE)}
  </>
);
const HEART = 'M0 7C-12 -1 -7 -9 0 -4C7 -9 12 -1 0 7Z';
const STAR = 'M0 -9L2.8 -3.2L9 -2.6L4.4 1.7L5.7 8L0 4.8L-5.7 8L-4.4 1.7L-9 -2.6L-2.8 -3.2Z';
/** For what the eyes do not mirror, such as where they look. */
const twice = (eye: (x: number) => ReactNode, left = 38) => (
  <>
    {eye(left)}
    {eye(100 - left)}
  </>
);
const at = (x: number, y: number, scale = 1) => `translate(${x} ${y})scale(${scale})`;

export const EYES: Part[] = [
  // Wide open.
  () =>
    twice((x) => (
      <>
        {eyeWhite(x)}
        {pupil(x)}
      </>
    )),
  // Looking away.
  () =>
    twice((x) => (
      <>
        {eyeWhite(x)}
        {pupil(x + 3.2, 54)}
      </>
    )),
  // Looking up.
  () =>
    twice((x) => (
      <>
        {eyeWhite(x)}
        {pupil(x - 1.5, 50)}
      </>
    )),
  // Buttons with a big shine.
  () =>
    twice((x) => (
      <>
        <ellipse cx={x} cy={53} rx={6.6} ry={7.8} fill={INK} stroke="none" />
        {dot(x + 2.2, 50, 2.6, WHITE)}
        {dot(x - 2, 56, 1.4, WHITE)}
      </>
    )),
  // Laughing.
  () => both(line('M31 55Q38 44 45 55', 4.5)),
  // Could not care less.
  ({ skin }) =>
    both(
      <>
        {eyeWhite(38)}
        {dot(38, 55.5, 4.4, INK)}
        <path d="M29.5 53A8.5 8.5 0 0 1 46.5 53Z" fill={skin} />
      </>,
    ),
  // A wink.
  () => (
    <>
      {eyeWhite(38)}
      {pupil(38)}
      {line('M55 55Q62 45 69 55', 4.5)}
    </>
  ),
  // Had one too many.
  () => (
    <>
      {eyeWhite(37, 10)}
      {pupil(39, 54, 4)}
      {eyeWhite(62, 6.5)}
      {pupil(60.5, 52, 3.2)}
    </>
  ),
  // Long lashes.
  () =>
    both(
      <>
        {line('M31 48L26.5 45.5M33.5 45.5L30.5 41.5')}
        {eyeWhite(38)}
        {pupil(38.5, 53, 5)}
      </>,
    ),
  // In love.
  () => twice((x) => <path d={HEART} transform={at(x, 53)} fill="#ff3d5e" />),
  // Fierce.
  ({ skin }) =>
    both(
      <>
        {eyeWhite(38)}
        {dot(39.5, 54.5, 4.2, INK)}
        <path d="M28.5 47L46 53.5L44 43L34 41Z" fill={skin} stroke="none" />
        {line('M29.5 47.5L46.5 53')}
      </>,
    ),
];
/** Only creatures have a single one. */
export const ONE_EYE: Part = () => (
  <>
    <circle cx={50} cy={50} r={13.5} fill={WHITE} />
    {dot(50, 51, 7.5, INK)}
    {dot(53, 48, 2.6, WHITE)}
  </>
);

export const BROWS: Part[] = [
  () => both(line('M31 41Q38 36 45 40')),
  () => both(line('M31 39.5H45')),
  () => both(line('M31 37L45 41.5')),
  () => both(line('M31 42L44 37')),
  () => line('M31 42H45M55 38Q62 31 69 37'),
  () => line('M31 40Q40 37 50 41Q60 37 69 40'),
];

export const NOSES: Part[] = [
  () => line('M47 62Q50 65 53 62', 3),
  () => line('M51 55Q56 62 49 62.5', 3),
  ({ skin }) => <ellipse cx={50} cy={61} rx={5.5} ry={4.2} fill={skin} strokeWidth={3} />,
  () => dot(47.8, 61.5, 1.5, INK),
];

const GRIN = 'M36 67Q50 70 64 67C64 77 58 81 50 81S36 77 36 67Z';
export const MOUTHS: Part[] = [
  () => line('M39 69Q50 79 61 69', 4),
  // Laughing out loud.
  () => (
    <>
      <path d={GRIN} fill="#8c1d3b" />
      {flat('M42 77.5Q50 71 58 77.5Q50 81 42 77.5Z', PINK)}
      {flat('M38.5 69Q50 71.5 61.5 69L61 72.5Q50 74.5 39 72.5Z', WHITE)}
    </>
  ),
  // All teeth.
  () => (
    <>
      <path d={GRIN} fill={WHITE} />
      {line('M43.5 69V79M50 69.5V80M56.5 69V79', 1.8)}
    </>
  ),
  // One of them gold.
  () => (
    <>
      <path d={GRIN} fill={WHITE} />
      {flat('M50 71H57V77.5L50 78.5Z', GOLD)}
      {line('M43.5 69V79M50 69.5V80M57 69V79', 1.8)}
    </>
  ),
  // Tongue out.
  () => (
    <>
      <path d="M46 72V78A5.5 5.5 0 0 0 57 78V71Z" fill={PINK} />
      {line('M38 69Q50 77 62 69', 4)}
      {line('M51.5 75.5V78', 2)}
    </>
  ),
  // Oh!
  () => <ellipse cx={50} cy={72} rx={5.5} ry={6.5} fill="#8c1d3b" />,
  () => line('M41 72Q54 75 62 67', 4),
  // Oops.
  () => (
    <>
      <rect x={36} y={66.5} width={28} height={10.5} rx={5.2} fill={WHITE} />
      {line('M43 67V76.5M50 67V76.5M57 67V76.5M37 71.7H63', 1.8)}
    </>
  ),
  // Lipstick.
  () => (
    <>
      <path d="M38 71Q44 65 50 68Q56 65 62 71Q56 79 50 79T38 71Z" fill="#f03a5f" />
      {line('M40 71Q50 74 60 71', 2)}
    </>
  ),
  // A vampire at heart.
  () => (
    <>
      <path d="M41.5 70L44 77.5L47.5 72ZM58.5 70L56 77.5L52.5 72Z" fill={WHITE} strokeWidth={2} />
      {line('M37 69Q50 76 63 69', 4)}
    </>
  ),
  // Bubble gum.
  () => (
    <>
      <circle cx={52} cy={74} r={10} fill="#ff8fc4" />
      {line('M47 71Q48.5 68 51.5 67.5', 2.5, WHITE)}
    </>
  ),
  // Like a cat.
  () => line('M39 68Q41 75 46 74T50 69Q50 73 54 74T61 68', 3.5),
];

const TASH = 'M50 65C43 60 38 67 31 63C32 73 45 74 50 69C55 74 68 73 69 63C62 67 57 60 50 65Z';
export const BEARDS: Part[] = [
  ({ hair }) => <path d={TASH} fill={hair} />,
  // A full one, and the skin around the mouth.
  ({ hair, skin }) => (
    <>
      <path
        d="M23 52C27 62 35 62 41 60Q50 57 59 60C65 62 73 62 77 52C81 78 70 95 50 95S19 78 23 52Z"
        fill={hair}
      />
      <ellipse cx={50} cy={72.5} rx={18} ry={10} fill={skin} strokeWidth={2.5} />
    </>
  ),
  ({ hair }) => (
    <path d="M33 75Q36 83 43 82Q50 79 57 82Q64 83 67 75Q69 89 50 97Q31 89 33 75Z" fill={hair} />
  ),
];
export const CHEEKS: Part[] = [
  () =>
    both(<ellipse cx={30} cy={65} rx={5} ry={3.6} fill="#ff4d6d" stroke="none" opacity={0.5} />),
  () =>
    both(
      <>
        {dot(28, 63, 1.5, INK)}
        {dot(32.5, 66.5, 1.5, INK)}
        {dot(33.5, 61.5, 1.5, INK)}
      </>,
    ),
  // A plaster.
  () => (
    <g transform="translate(2 -2.5)rotate(-28 69 66)">
      <rect x={62} y={63} width={14} height={6.5} rx={3.2} fill="#ffd9b8" strokeWidth={2.2} />
      {flat('M66.5 64H71.5V68.5H66.5Z', '#e8a878')}
    </g>
  ),
  // Painted for the festival.
  () => <path d={STAR} transform={at(70, 64, 0.7)} fill={GOLD} strokeWidth={3.4} />,
  ({ accent }) => both(line('M26 62L33 64M26.5 67L33 68', 3, accent)),
];

type Hairdo = {
  /** Behind the head. */
  back?: Part;
  front?: Part;
  /** Nothing can be put on top of it. */
  isTall?: boolean;
  hidesUnderHat?: boolean;
};
const CAP = 'M21 52C17 29 32 17 50 17S83 29 79 52';
export const HAIRDOS: Hairdo[] = [
  // Short.
  {
    hidesUnderHat: true,
    front: ({ hair }) => (
      <path d={`${CAP}L74 50C74 42 71 37 66 35H34C29 37 26 42 26 50Z`} fill={hair} />
    ),
  },
  // Parted on the side.
  {
    hidesUnderHat: true,
    front: ({ hair }) => (
      <path
        d="M21 52C15 27 32 13 50 15C70 11 86 27 79 52C76 46 74 41 71 37C57 40 43 36 36 28C35 38 27 42 26 50Z"
        fill={hair}
      />
    ),
  },
  // Spikes.
  {
    hidesUnderHat: true,
    isTall: true,
    front: ({ hair }) => (
      <path
        d="M22 51L13 38L23 35L18 20L32 23L35 8L47 17L58 5L63 18L78 13L76 27L88 32L78 51C74 43 70 39 65 37L57 40L50 36L43 40L35 37C30 39 26 43 22 51Z"
        fill={hair}
      />
    ),
  },
  // Curls all around.
  {
    hidesUnderHat: true,
    front: ({ hair }) => (
      <path
        d={`M17 63${curls(9.5, [11, 49], [14, 33], [26, 20], [41, 12], [59, 12], [74, 20], [86, 33], [89, 49], [83, 63])}L76 56C76 46 72 40 66 37${curls(9, [50, 35], [34, 37])}C28 40 24 46 24 56Z`}
        fill={hair}
      />
    ),
  },
  // Long, parted in the middle.
  {
    hidesUnderHat: true,
    back: ({ hair }) => <path d="M20 46C20 24 32 17 50 17S80 24 80 46L88 96H12Z" fill={hair} />,
    front: ({ hair }) => (
      <path
        d="M50 16C29 15 16 28 19 64C28 58 27 46 34 40C43 36 48 30 50 24C52 30 57 36 66 40C73 46 72 58 81 64C84 28 71 15 50 16Z"
        fill={hair}
      />
    ),
  },
  // A bob with a fringe.
  {
    hidesUnderHat: true,
    back: ({ hair }) => (
      <path d="M50 16C24 16 18 34 15 74Q26 82 50 80Q74 82 85 74C82 34 76 16 50 16Z" fill={hair} />
    ),
    front: ({ hair }) => (
      <>
        <path
          d="M50 15C26 15 17 32 17 62Q22 65 27 62L28 39Q50 34 72 39L73 62Q78 65 83 62C83 32 74 15 50 15Z"
          fill={hair}
        />
        {line('M42 25V34M57 24V33', 2.5)}
      </>
    ),
  },
  // Mohawk.
  {
    hidesUnderHat: true,
    isTall: true,
    front: ({ hair }) => (
      <path
        d="M40 37C33 26 32 14 36 5L44 11L50 2L56 11L64 5C68 14 67 26 60 37Q50 42 40 37Z"
        fill={hair}
      />
    ),
  },
  // A bun on top.
  {
    hidesUnderHat: true,
    isTall: true,
    back: ({ hair }) => <circle cx={50} cy={13} r={10.5} fill={hair} />,
    front: ({ hair }) => (
      <>
        <path d={`${CAP}C75 42 66 34 50 34S25 42 21 52Z`} fill={hair} />
        {line('M43 21Q50 25 57 21', 3)}
      </>
    ),
  },
  // Two buns.
  {
    hidesUnderHat: true,
    isTall: true,
    back: ({ hair }) => both(<circle cx={24} cy={19} r={11.5} fill={hair} />),
    front: ({ hair }) => <path d={`${CAP}C77 42 62 38 50 26C38 38 23 42 21 52Z`} fill={hair} />,
  },
  // Pigtails.
  {
    hidesUnderHat: true,
    back: ({ hair }) =>
      both(<path d="M23 60C8 54 4 66 8 76Q10 84 5 90Q20 94 24 80Q27 70 23 60Z" fill={hair} />),
    front: ({ hair, accent }) => (
      <>
        <path d={`${CAP}C74 46 73 40 70 36C56 40 42 36 37 27C36 38 27 42 21 52Z`} fill={hair} />
        {both(<circle cx={20} cy={62} r={4.5} fill={accent} />)}
      </>
    ),
  },
  // Dreadlocks.
  {
    hidesUnderHat: true,
    back: ({ hair }) => (
      <path
        d={`M20 40L13 78${curls(6, [24, 81])}L50 70L76 81${curls(6, [87, 78])}L80 40Z`}
        fill={hair}
      />
    ),
    front: ({ hair }) => (
      <>
        <path
          d="M50 15C28 15 16 28 14 62Q18 68 23 62L25 50Q30 53 33 48L35 38Q40 42 44 37Q50 41 56 37Q60 42 65 38L67 48Q70 53 75 50L77 62Q82 68 86 62C84 28 72 15 50 15Z"
          fill={hair}
        />
        {both(line('M44 37Q43 28 47 21M33 48Q29 38 36 26', 2.5))}
      </>
    ),
  },
  // A quiff.
  {
    hidesUnderHat: true,
    isTall: true,
    front: ({ hair }) => (
      <>
        <path
          d="M22 51C20 42 21 36 25 33C13 18 32 5 48 8C68 1 91 12 80 30C80 38 80 45 78 51C75 45 74 40 71 37C56 42 40 40 30 36C27 40 26 45 22 51Z"
          fill={hair}
        />
        {line('M37 28C52 33 68 30 70 19', 2.5)}
      </>
    ),
  },
  // Bald, but proud of it.
  { front: () => line('M35 34Q38 29 44 28.5', 3.5, WHITE) },
  // The last one standing.
  { front: () => line('M50 24C43 13 57 6 58 15C58 20 51 18 52 12', 3) },
];
/** What still shows of the hair under a hat. */
export const TEMPLES: Part = ({ hair }) =>
  both(<path d="M22 40V58Q26 59 28 54L31 40Z" fill={hair} />);

export const HATS: Part[] = [
  // Baseball cap.
  ({ accent }) => (
    <>
      <path d="M20 40C19 21 33 12 50 12S81 21 80 40Z" fill={accent} />
      {line('M36 36Q35 21 48 12M64 36Q65 21 52 12', 2.5)}
      <circle cx={50} cy={11.5} r={3} fill={accent} />
      <path d="M18 40C32 31 68 31 82 40Q86 46 78 45Q50 37 22 45Q14 46 18 40Z" fill={accent} />
    </>
  ),
  // Beanie.
  ({ accent }) => (
    <>
      <circle cx={50} cy={10} r={7.5} fill={WHITE} />
      <path d="M21 36C21 21 34 14 50 14S79 21 79 36Z" fill={accent} />
      <rect x={18} y={30} width={64} height={12} rx={6} fill={accent} />
      {line('M34 31V41M45 31V41M55 31V41M66 31V41', 2.5)}
    </>
  ),
  // Bucket hat.
  ({ accent }) => (
    <>
      <path d="M27 34L32 15Q50 10 68 15L73 34Z" fill={accent} />
      <path d="M26 29Q50 24 74 29L89 43Q50 33 11 43Z" fill={accent} />
    </>
  ),
  // Cowboy.
  ({ accent }) => (
    <>
      <path d="M27 35C28 18 32 9 41 10Q50 15 59 10C68 9 72 18 73 35Z" fill={accent} />
      <path d="M28 25Q50 30 72 25L73 36H27Z" fill={GOLD} />
      <path d="M6 27C16 38 32 33 50 34S84 38 94 27C93 42 76 44 50 43S7 42 6 27Z" fill={accent} />
    </>
  ),
];

export const HEADPHONES: Part = ({ accent }) => (
  <>
    {line('M18 52C12 5 88 5 82 52', 9.5)}
    {line('M18 52C12 5 88 5 82 52', 3.5, accent)}
    {both(<rect x={9} y={43} width={15} height={25} rx={7} fill={accent} />)}
    {both(line('M14.5 51V59', 3, WHITE))}
  </>
);
/** Goes on over the hair, if that is not a tower itself. */
export const TOPPERS: Part[] = [
  // Party hat.
  ({ accent }) => (
    <>
      <path d="M50 6L68 31Q50 38 32 31Z" fill={accent} />
      {line('M44 15L60 21M38 23L64 32', 3, WHITE)}
      <path d="M50 6L68 31Q50 38 32 31Z" fill="none" />
      <circle cx={50} cy={7} r={5.5} fill={WHITE} />
    </>
  ),
  () => (
    <>
      <path d="M29 31L25 9L38 18L50 5L62 18L75 9L71 31Q50 26 29 31Z" fill={GOLD} />
      {dot(50, 21.5, 3.2, '#ff4d6d')}
      {both(dot(37, 23.5, 2.3, '#4cc9f0'))}
    </>
  ),
  // Cat ears.
  ({ accent }) => (
    <>
      {line('M21 42C22 24 34 17 50 17S78 24 79 42', 7)}
      {both(
        <>
          <path d="M22 33L20 6L43 18Z" fill={accent} />
          {flat('M26 26L25 14L35 19Z', WHITE, 0.75)}
        </>,
      )}
      {line('M21 42C22 24 34 17 50 17S78 24 79 42', 2.5, accent)}
    </>
  ),
  // Stars on springs.
  () => (
    <>
      {both(line('M43 26Q31 24 30 12', 3))}
      {both(<path d={STAR} transform={at(29, 11, 0.9)} fill={GOLD} />)}
    </>
  ),
  // Sweatband.
  ({ accent }) => (
    <>
      <path d="M21 44Q20 37 23 31Q50 21 77 31Q80 37 79 44Q50 33 21 44Z" fill={accent} />
      {line('M22.5 38Q50 27.5 77.5 38', 2.5, WHITE)}
    </>
  ),
];
/** Tucked in at the side, so it suits any hair. */
export const FLOWER = (
  <>
    <path d={`M71 27${curls(5, [73, 19], [81, 19], [84, 27], [77, 32], [71, 27])}Z`} fill={WHITE} />
    <circle cx={77} cy={25} r={3.2} fill={GOLD} strokeWidth={2.5} />
  </>
);

/** Glasses that leave the eyes to be seen, then ones that do not. */
export const CLEAR_GLASSES: Part[] = [
  ({ accent }) => (
    <>
      {both(
        <>
          <circle cx={36.5} cy={53} r={12} fill="none" strokeWidth={6.5} />
          <circle cx={36.5} cy={53} r={12} fill="none" strokeWidth={2.5} stroke={accent} />
        </>,
      )}
    </>
  ),
  // Patch.
  () => (
    <>
      {line('M24 40L77 47', 3)}
      <path d="M51 44Q62 41 73 46.5Q73 63 62 63.5Q51 62 51 44Z" fill={LENS} />
    </>
  ),
];
const bridge = 'M46 50H54M26 50L20 48M74 50L80 48';
export const DARK_GLASSES: Part[] = [
  // The classic.
  () => (
    <>
      {line(bridge, 4)}
      {both(
        <>
          <path d="M24 45H48L47 55Q45 63 36 63T25 55Z" fill={LENS} />
          {line('M31 57L38 49', 3.5, WHITE)}
        </>,
      )}
    </>
  ),
  // Round and tinted.
  ({ accent }) => (
    <>
      {line(bridge)}
      {both(<circle cx={37} cy={53} r={11.5} fill={accent} />)}
      {line('M31 53Q32 47.5 37 46.5M57 53Q58 47.5 63 46.5', 3, WHITE)}
    </>
  ),
  // Stars.
  () => (
    <>
      {line(bridge)}
      {both(<path d={STAR} transform={at(37, 53, 1.55)} fill={GOLD} strokeWidth={2.3} />)}
    </>
  ),
  // Hearts.
  () => (
    <>
      {line(bridge)}
      {twice(
        (x) => (
          <path d={HEART} transform={at(x, 53.5, 1.45)} fill="#ff4d7d" strokeWidth={2.4} />
        ),
        37,
      )}
      {line('M30.5 51Q31 48 34 48M56.5 51Q57 48 60 48', 2.5, WHITE)}
    </>
  ),
  // Shutters.
  ({ accent }) => (
    <>
      {line(bridge)}
      {both(
        <>
          <rect x={25} y={43.5} width={23} height={19} rx={6} fill={accent} />
          {line('M27 49.8H46M27 56H46', 3)}
        </>,
      )}
    </>
  ),
  // Ski goggles.
  ({ accent }) => (
    <>
      {line('M20 52H80', 9)}
      <path
        d="M37 41H63Q77 41 77 53Q77 65 66 65Q58 65 55 61Q50 58 45 61Q42 65 34 65Q23 65 23 53Q23 41 37 41Z"
        fill={accent}
      />
      {line('M32 55L40 47M39 56L45 50', 3.5, WHITE)}
    </>
  ),
  // For the 3D film.
  () => (
    <>
      {line('M22 49H78', 4)}
      <path d="M23 43H77V60Q77 63 74 63H57L50 56L43 63H26Q23 63 23 60Z" fill={WHITE} />
      <path d="M28 47.5H45V54L41 58.5H28Z" fill="#ff3d5e" strokeWidth={2} />
      <path d="M72 47.5H55V54L59 58.5H72Z" fill="#35b8f5" strokeWidth={2} />
    </>
  ),
];

export const EARRINGS: Part[] = [
  () => both(<circle cx={21} cy={69} r={5} fill="none" stroke={GOLD} strokeWidth={3} />),
  () => dot(21, 62.5, 3, WHITE),
  // Records.
  () =>
    both(
      <>
        <circle cx={20} cy={71} r={6.5} fill={LENS} />
        {dot(20, 71, 2.6, '#ff4d6d')}
      </>,
    ),
];
