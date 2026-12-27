import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { JamFace } from '@/components/jam/JamFace';
import { SongRecord } from '@/components/jam/JamRecord';
import { guestAngles } from '@/components/jam/rim';
import { useMatches } from '@/components/jam/useMatches';
import { EASE_SMOOTH_OUT, SPRING_SMOOTH } from '@/components/ui/motion';
import { cn } from '@/lib/utils';
import type { JamLook } from '@/types/jam';

const GROUND = '#121217';
const RECORD = 230;
const FACE = 72;
/** More people than this are a number. */
const MOST_FACES = 5;

/** The record of the Jam somebody is asked into, with a free place for them. */
export function JoinStage({
  look,
  accent,
  ownName,
  ownImageUrl = null,
  isIn = false,
}: {
  look: JamLook | null;
  accent: string;
  /** Null while nobody knows who they are. */
  ownName: string | null;
  ownImageUrl?: string | null;
  /** They joined: the place is theirs. */
  isIn?: boolean;
}) {
  // On low windows everything a bit smaller, so that the buttons stay on screen.
  const scale = useMatches('(max-height: 780px)') ? 0.8 : 1;
  const face = FACE * scale;
  const people = look?.status === 'open' ? look.people : [];
  const more = people.length > MOST_FACES ? people.length - MOST_FACES : 0;
  const shown = people.slice(0, MOST_FACES);
  const angles = guestAngles(shown.length + (more > 0 ? 1 : 0));
  const song =
    look?.status === 'open'
      ? look
      : { track: null, is_playing: false, position_ms: 0, position_timestamp_ms: 0 };

  return (
    <div aria-hidden="true" className="relative w-full" style={{ height: 352 * scale }}>
      <div
        className="absolute left-1/2 -translate-x-1/2"
        style={{
          top: 70 * scale,
          width: RECORD * scale,
        }}
      >
        <SongRecord
          song={song}
          accent={accent}
          labelSize={52}
          className="rounded-full shadow-[0_24px_50px_rgba(0,0,0,0.5)]"
        />
      </div>
      <AnimatePresence>
        {shown.map((person, index) => (
          <Place key={`${index}-${person.name}`} angle={angles[index]} scale={scale} order={index}>
            <JamFace
              name={person.name}
              imageUrl={person.image_url}
              size={face}
              ring={accent}
              ground={GROUND}
            />
          </Place>
        ))}
        {more > 0 && (
          <Place key="more" angle={angles[MOST_FACES]} scale={scale} order={MOST_FACES}>
            <span
              className="flex items-center justify-center rounded-full bg-[#24242b] text-[17px] font-semibold text-white tabular-nums"
              style={{ width: face, height: face, boxShadow: `0 0 0 4px ${GROUND}` }}
            >
              +{more}
            </span>
          </Place>
        )}
      </AnimatePresence>
      <Place angle={90} scale={scale} order={0}>
        <motion.div
          className="relative"
          animate={isIn ? { scale: [1.18, 1] } : { scale: 1 }}
          transition={{ duration: 0.45, ease: EASE_SMOOTH_OUT }}
        >
          {ownName === null ? (
            <span
              className="block rounded-full"
              style={{ width: face, height: face, background: GROUND }}
            />
          ) : (
            <JamFace
              name={ownName}
              imageUrl={ownImageUrl}
              size={face}
              ring={isIn ? accent : null}
              isDimmed={!isIn}
              ground={GROUND}
            />
          )}
          <span
            className={cn(
              'absolute -inset-[7px] rounded-full border-2 border-dashed border-white/30 transition-opacity duration-300',
              isIn && 'opacity-0',
            )}
          />
        </motion.div>
      </Place>
    </div>
  );
}

function Place({
  angle,
  scale,
  order,
  children,
}: {
  angle: number;
  scale: number;
  order: number;
  children: ReactNode;
}) {
  const radius = (RECORD / 2) * scale;
  const face = FACE * scale;
  const x = Math.cos((angle * Math.PI) / 180) * radius - face / 2;
  const y = 185 * scale + Math.sin((angle * Math.PI) / 180) * radius - face / 2;
  return (
    <div className="absolute" style={{ left: `calc(50% + ${x}px)`, top: y }}>
      <motion.div
        initial={{ scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ ...SPRING_SMOOTH, delay: order * 0.05 }}
      >
        {children}
      </motion.div>
    </div>
  );
}
