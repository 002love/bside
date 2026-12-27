import { memo } from 'react';
import { distance, guestFace, type GuestFace } from '@/components/party/guestFace';
import * as parts from '@/components/party/guestFaceParts';
import { cn } from '@/lib/utils';

/** One of the options for a number in the span of `share` after `from`, and nothing outside of it. */
function pick<T>(options: readonly T[], number: number, share = 1, from = 0): T | undefined {
  return options[Math.floor(((number - from) / share) * options.length)];
}

/** Who somebody is at the party: a face of their own, drawn from their name. */
export const GuestAvatar = memo(function GuestAvatar({
  name,
  className,
  blinks = false,
}: {
  name: string;
  /** Its size. */
  className?: string;
  /** For a big one. */
  blinks?: boolean;
}) {
  const face = guestFace(name);
  return (
    <svg
      viewBox="0 0 100 100"
      aria-hidden="true"
      className={cn('block shrink-0 rounded-full', className)}
      style={{ backgroundColor: face.background }}
      stroke={parts.INK}
      strokeWidth={3.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={face.skin}
    >
      <Face face={face} blinks={blinks} />
    </svg>
  );
});

/** Puts the parts on each other, and keeps those apart that would get in each other's way. */
function Face({ face, blinks }: { face: GuestFace; blinks: boolean }) {
  const hairdo = pick(parts.HAIRDOS, face.hairdo)!;
  const oneEye = face.isCreature && face.eyes < 0.35;
  const hat = pick(parts.HATS, face.top, 0.2);
  const headphones = face.top >= 0.2 && face.top < 0.36;
  const topper = hairdo.isTall ? undefined : pick(parts.TOPPERS, face.top, 0.24, 0.36);
  const flower = face.top > 0.94;
  const clear = oneEye ? undefined : pick(parts.CLEAR_GLASSES, face.glasses, 0.14);
  const dark = oneEye ? undefined : pick(parts.DARK_GLASSES, face.glasses, 0.24, 0.14);
  const beard = pick(parts.BEARDS, face.beard, 0.18);
  const isTash = beard === parts.BEARDS[0];
  const eyes = oneEye ? parts.ONE_EYE : pick(parts.EYES, face.eyes);

  return (
    <>
      {!(hat && hairdo.isTall) && hairdo.back?.(face)}
      {parts.NECK}
      {pick(parts.SHIRTS, face.print)?.(face)}
      {pick(parts.EARS, face.ears)?.(face)}
      <path d={pick(parts.HEADS, face.head)} />
      {!dark && pick(parts.CHEEKS, face.cheeks, 0.5)?.(face)}
      {!isTash && beard?.(face)}
      {pick(parts.MOUTHS, face.mouth)?.(face)}
      {isTash && beard(face)}
      {!dark && (
        <g className={cn(blinks && 'guest-face-blink')} style={{ transformOrigin: '50px 53px' }}>
          {eyes?.(face)}
        </g>
      )}
      {hat ? hairdo.hidesUnderHat && parts.TEMPLES(face) : hairdo.front?.(face)}
      {!oneEye && !hat && !dark && (
        // Hair that would not show on the skin leaves the eyebrows black.
        <g
          stroke={distance(face.hair, face.skin) > 260 ? face.hair : undefined}
          strokeWidth={4.5}
          transform={clear ? 'translate(0 -4)' : undefined}
        >
          {pick(parts.BROWS, face.brows)?.(face)}
        </g>
      )}
      {(clear ?? dark)?.(face)}
      {!oneEye && pick(parts.NOSES, face.nose)?.(face)}
      {hat?.(face)}
      {topper?.(face)}
      {flower && parts.FLOWER}
      {headphones ? parts.HEADPHONES(face) : pick(parts.EARRINGS, face.earring, 0.25)?.(face)}
    </>
  );
}
