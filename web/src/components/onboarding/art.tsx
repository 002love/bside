import type { ReactNode } from 'react';

/**
 * Drawn sleeves and faces for the record people see before they sign in. They are made up on
 * purpose: real covers would need a download from someone else's server on the first screen.
 */

function Sleeve({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 100 100" className="block h-full w-full" aria-hidden="true">
      {children}
    </svg>
  );
}

const PETALS = [0, 45, 90, 135, 180, 225, 270, 315];
const DOT_STEPS = [0, 1, 2, 3, 4, 5, 6];

const NightBus = (
  <Sleeve>
    <rect width="100" height="100" fill="#1a2a78" />
    <circle cx="50" cy="56" r="30" fill="#ff6a3d" />
    {[58, 66, 74, 82].map((y, i) => (
      <rect key={y} x="0" y={y} width="100" height={2 + i * 1.4} fill="#1a2a78" />
    ))}
    <rect x="0" y="86" width="100" height="14" fill="#101a4d" />
  </Sleeve>
);

const RedRoom = (
  <Sleeve>
    <rect width="100" height="100" fill="#d92b3a" />
    {[92, 72, 52, 32, 12].map((r, i) => (
      <circle key={r} cx="0" cy="100" r={r} fill={i % 2 === 0 ? '#f6e9d2' : '#d92b3a'} />
    ))}
  </Sleeve>
);

const HalfMoons = (
  <Sleeve>
    <rect width="100" height="100" fill="#f1e6cf" />
    <path d="M10 48a20 20 0 0 1 40 0Z" fill="#16151a" />
    <path d="M50 48a20 20 0 0 0 40 0Z" fill="#e4572e" />
    <path d="M10 52a20 20 0 0 0 40 0Z" fill="#2c6e8f" />
    <path d="M50 90a20 20 0 0 1 40 0Z" fill="#16151a" />
    <rect x="10" y="12" width="80" height="4" fill="#16151a" />
  </Sleeve>
);

const Bloom = (
  <Sleeve>
    <rect width="100" height="100" fill="#0e5a49" />
    <g transform="translate(50 50)">
      {PETALS.map((angle) => (
        <ellipse key={angle} cx="0" cy="-23" rx="10.5" ry="18" fill="#ffb1c8" transform={`rotate(${angle})`} />
      ))}
      <circle r="11" fill="#ffd34e" />
    </g>
  </Sleeve>
);

const Crossing = (
  <Sleeve>
    <rect width="100" height="100" fill="#f6c21c" />
    {[-60, -36, -12, 12, 36, 60, 84].map((x) => (
      <path key={x} d={`M${x} 100 L${x + 60} 0 h12 L${x + 12} 100Z`} fill="#17150f" />
    ))}
    <circle cx="50" cy="50" r="21" fill="#f6c21c" />
    <circle cx="50" cy="50" r="13" fill="#e23d28" />
  </Sleeve>
);

const Tides = (
  <Sleeve>
    <rect width="100" height="100" fill="#c0adff" />
    {[18, 32, 46, 60, 74, 88].map((y, i) => (
      <path
        key={y}
        d={`M-5 ${y} C 15 ${y - 16}, 30 ${y + 14}, 50 ${y} S 85 ${y - 14}, 105 ${y} V${y + 7} C 85 ${y - 7}, 70 ${y + 21}, 50 ${y + 7} S 15 ${y - 9}, -5 ${y + 7}Z`}
        fill={i % 2 === 0 ? '#3a1f7a' : '#ff7d5c'}
      />
    ))}
  </Sleeve>
);

const Signal = (
  <Sleeve>
    <rect width="100" height="100" fill="#07202e" />
    {DOT_STEPS.map((row) =>
      DOT_STEPS.map((col) => (
        <circle
          key={`${row}-${col}`}
          cx={11 + col * 13}
          cy={11 + row * 13}
          r={1.2 + ((row + col) / 12) * 5}
          fill={row + col > 8 ? '#fff3d6' : '#4fd8e8'}
        />
      )),
    )}
  </Sleeve>
);

const Terrace = (
  <Sleeve>
    <rect width="100" height="100" fill="#ff8f6b" />
    <circle cx="70" cy="30" r="15" fill="#fff0d9" />
    <path d="M0 100V62L28 38l24 24 18-14 30 26v26Z" fill="#7a2348" />
    <path d="M0 100V80l24-14 26 18 22-10 28 14v12Z" fill="#2f1033" />
  </Sleeve>
);

type Hair = 'bob' | 'bun' | 'short' | 'curly' | 'long' | 'beanie' | 'fringe' | 'bald';

interface FaceProps {
  back: string;
  skin: string;
  hair: string;
  style: Hair;
  shirt: string;
  phones: string;
}

const HAIR_BEHIND: Partial<Record<Hair, ReactNode>> = {
  long: <path d="M16 31a16 17 0 0 1 32 0v21H16Z" />,
  bob: <path d="M16.5 31a15.5 17 0 0 1 31 0v9.5H16.5Z" />,
  bun: <circle cx="32" cy="10.5" r="6.5" />,
};

const HAIR_FRONT: Partial<Record<Hair, ReactNode>> = {
  long: <path d="M19 30c0-10 5-15 13-15s13 5 13 15c-5-1-9-4-11-8-3 5-8 8-15 8Z" />,
  bob: <path d="M18.5 30c0-9 5-14.5 13.5-14.5S45.5 21 45.5 30l-3-6h-21Z" />,
  bun: <path d="M19 29c0-9 5-14 13-14s13 5 13 14c-3-5-8-7-13-7s-10 2-13 7Z" />,
  short: <path d="M19 28c-1-9 5-14 13-14s15 4 13 14l-3-5c-6 1-13 0-18-2Z" />,
  curly: (
    <g>
      {[[20, 24], [23, 17.5], [29, 14], [36, 14], [41.5, 17.5], [44, 24]].map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="5.2" />
      ))}
    </g>
  ),
  fringe: <path d="M18.5 32c-1-11 5-17 13.5-17s14.5 6 13.5 17l-2.5-5.5H21Z" />,
};

function Face({ back, skin, hair, style, shirt, phones }: FaceProps) {
  return (
    <svg viewBox="0 0 64 64" className="block h-full w-full" aria-hidden="true">
      <rect width="64" height="64" fill={back} />
      <g fill={hair}>{HAIR_BEHIND[style]}</g>
      <path d="M10 66c0-13 9-18 22-18s22 5 22 18Z" fill={shirt} />
      <path d="M27 40h10v9a5 5 0 0 1-10 0Z" fill={skin} />
      <circle cx="32" cy="31" r="13" fill={skin} />
      <g fill={hair}>{HAIR_FRONT[style]}</g>
      {style === 'beanie' && (
        <g>
          <path d="M18.5 27c0-9 5.5-14.5 13.5-14.5S45.5 18 45.5 27Z" fill={hair} />
          <rect x="17" y="23.5" width="30" height="5.5" rx="2.7" fill={shirt} />
        </g>
      )}
      <path d="M17.5 31C16 6 48 6 46.5 31" fill="none" stroke={phones} strokeWidth="2.8" />
      <rect x="14.5" y="27" width="6" height="11" rx="3" fill={phones} />
      <rect x="43.5" y="27" width="6" height="11" rx="3" fill={phones} />
      <g fill="none" stroke="#1b1420" strokeWidth="1.7" strokeLinecap="round">
        <path d="M24.8 32.5c1 1.3 3 1.3 4 0" />
        <path d="M35.2 32.5c1 1.3 3 1.3 4 0" />
        <path d="M29 37.8c1.6 1.7 4.4 1.7 6 0" />
      </g>
    </svg>
  );
}

export interface SampleFriend {
  name: string;
  track: string;
  sleeve: ReactNode;
  face: ReactNode;
}

export const SAMPLE_FRIENDS: SampleFriend[] = [
  {
    name: 'Mira',
    track: 'Night Bus',
    sleeve: NightBus,
    face: <Face back="#ffb9a3" skin="#f3c7a6" hair="#4a1f2f" style="bob" shirt="#2d3da1" phones="#fff4e3" />,
  },
  {
    name: 'Theo',
    track: 'Red Room',
    sleeve: RedRoom,
    face: <Face back="#a9d5c8" skin="#8b5a3c" hair="#1c1417" style="short" shirt="#f0c33c" phones="#d92b3a" />,
  },
  {
    name: 'June',
    track: 'Slow Bloom',
    sleeve: Bloom,
    face: <Face back="#ffd98a" skin="#e2a67e" hair="#e2603c" style="bun" shirt="#0e5a49" phones="#23202b" />,
  },
  {
    name: 'Oskar',
    track: 'Half Moons',
    sleeve: HalfMoons,
    face: <Face back="#b9c7ff" skin="#f1c9ae" hair="#c9502e" style="beanie" shirt="#23202b" phones="#ffe08a" />,
  },
  {
    name: 'Ines',
    track: 'Tides',
    sleeve: Tides,
    face: <Face back="#ff9e85" skin="#a96c47" hair="#1a1216" style="curly" shirt="#c0adff" phones="#fff4e3" />,
  },
  {
    name: 'Ravi',
    track: 'Crossing',
    sleeve: Crossing,
    face: <Face back="#8fd3e8" skin="#7a4a30" hair="#15101a" style="fringe" shirt="#e23d28" phones="#f6c21c" />,
  },
  {
    name: 'Lou',
    track: 'Signal',
    sleeve: Signal,
    face: <Face back="#d7c4ff" skin="#f6d3bb" hair="#2b2450" style="long" shirt="#4fd8e8" phones="#ff7d5c" />,
  },
  {
    name: 'Sam',
    track: 'Terrace',
    sleeve: Terrace,
    face: <Face back="#c8e08d" skin="#c98a62" hair="#7a2348" style="bald" shirt="#7a2348" phones="#23202b" />,
  },
];
