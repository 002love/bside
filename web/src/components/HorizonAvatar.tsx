import { avatarNumbers } from '@/lib/avatarNumbers';

// Ink, sky, paper and distant hills.
const PALETTES = [
  ['#303848', '#b7a4aa', '#eadac2', '#78697e'],
  ['#20393c', '#88a69a', '#e3d9b8', '#476864'],
  ['#462f35', '#c58669', '#ead4aa', '#92564b'],
  ['#373548', '#a79bae', '#e7d7be', '#615971'],
  ['#29374a', '#889fb2', '#e3d7c6', '#4c6275'],
  ['#303931', '#9ca383', '#e5d6b7', '#596652'],
] as const;

export function HorizonAvatar({ name }: { name: string }) {
  const part = avatarNumbers(name);
  const [ink, sky, paper, hills] = PALETTES[Math.floor(part(0) * PALETTES.length)];
  const slope = part(4) * 44 - 22;

  return (
    <svg
      className="horizon-avatar absolute inset-0 size-full rounded-full"
      viewBox="0 0 200 200"
      role="img"
      aria-label={name}
    >
      <rect width="200" height="200" fill={sky} />
      <circle cx={55 + part(1) * 90} cy={68 + part(2) * 22} r={29 + part(3) * 17} fill={paper} />
      {[hills, ink, paper, sky, ink, hills, ink].map((fill, i) => {
        const y = 86 + i * 13;
        const amplitude = (1 - i / 11) * 48;
        return (
          <path
            key={i}
            fill={fill}
            d={`M-5 ${y + slope} C65 ${y - amplitude} 122 ${y + amplitude} 205 ${y - slope} V210 H-5Z`}
          />
        );
      })}
      <circle cx="100" cy="100" r="93" fill="none" stroke={paper} strokeWidth="0.55" />
      <circle cx="100" cy="100" r="5" fill="#101013" stroke={paper} strokeWidth="2" />
    </svg>
  );
}
