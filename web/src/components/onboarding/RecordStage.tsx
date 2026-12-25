import { useCallback, type CSSProperties, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Music2 } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { UserAvatar } from '@/components/UserAvatar';
import { SAMPLE_FRIENDS } from '@/components/onboarding/art';
import { EASE_SMOOTH_OUT } from '@/components/ui/motion';
import { accentFadeVars } from '@/lib/extractColor';
import { pictureUrl } from '@/lib/pictures';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

/**
 * Places on the record as [distance from the center, angle]. Two grooves, ordered so that the
 * first few people land on the half of the record that is never cut off by the window.
 */
const PLACES: [number, number][] = [
  [0.79, 196],
  [0.5, 236],
  [0.79, 124],
  [0.79, 268],
  [0.5, 116],
  [0.79, 340],
  [0.79, 52],
  [0.5, 356],
];

export interface Rider {
  key: string;
  name: string;
  track: string;
  cover: ReactNode;
  avatar: ReactNode;
}

/** Free places on the record, shown until there are friends to put on them. */
const OPEN_PLACES: Rider[] = PLACES.map((_, index) => ({
  key: `open-${index}`,
  name: '',
  track: '',
  cover: (
    <div className="flex h-full w-full items-center justify-center rounded-[6px] bg-[#141418] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]">
      <Music2 className="h-[34%] w-[34%] text-white/20" strokeWidth={1.5} />
    </div>
  ),
  avatar: <div className="h-full w-full bg-[#24242b]" />,
}));

const SAMPLE_RIDERS: Rider[] = SAMPLE_FRIENDS.map((friend) => ({
  key: friend.name,
  name: friend.name,
  track: friend.track,
  cover: friend.sleeve,
  avatar: friend.face,
}));

function ridersFromFriends(friends: LiveFriendItem[]): Rider[] {
  return friends.slice(0, PLACES.length).map((friend) => ({
    key: friend.user_uri,
    name: friend.user_name,
    track: friend.track_name,
    cover: friend.cover_url ? (
      <img src={pictureUrl(friend.cover_url)} alt="" className="h-full w-full object-cover" />
    ) : null,
    avatar: (
      <UserAvatar name={friend.user_name} imageUrl={friend.user_image_url} className="h-full w-full" />
    ),
  }));
}

/**
 * Pins a spinning layer to the page's clock. People who join later start their animation later,
 * and without this they would sit crooked on the record.
 */
function useSharedClock() {
  return useCallback((node: HTMLElement | null) => {
    for (const animation of node?.getAnimations?.() ?? []) animation.startTime = 0;
  }, []);
}

function RiderOnRecord({ rider, index }: { rider: Rider; index: number }) {
  const clock = useSharedClock();
  const [distance, angle] = PLACES[index];
  const radians = (angle * Math.PI) / 180;
  const place: CSSProperties = {
    left: `${50 + Math.cos(radians) * distance * 50}%`,
    top: `${50 + Math.sin(radians) * distance * 50}%`,
  };
  return (
    <div className="absolute h-0 w-0" style={place}>
      <div ref={clock} className="record-upright h-0 w-0">
        <motion.div
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.7, delay: 0.25 + index * 0.07, ease: EASE_SMOOTH_OUT }}
          className="absolute w-[calc(var(--record)*0.104)] -translate-x-1/2 -translate-y-1/2"
        >
          <div className="relative">
            <div className="aspect-square overflow-hidden rounded-[6px] bg-[#1b1b21] shadow-[0_10px_30px_rgba(0,0,0,0.6)]">
              {rider.cover}
            </div>
            <div className="absolute -bottom-[14%] -left-[14%] h-[46%] w-[46%] overflow-hidden rounded-full ring-[3px] ring-[#0c0c0f]">
              {rider.avatar}
            </div>
          </div>
          {rider.name && (
            <div className="mt-[9%] ml-[38%] w-max max-w-[8.5rem] leading-tight">
              <p className="truncate text-[13px] font-semibold text-white">{rider.name}</p>
              <p className="mt-0.5 truncate text-[12px] text-white/70">{rider.track}</p>
            </div>
          )}
        </motion.div>
      </div>
    </div>
  );
}

function SideALabel() {
  return (
    <div className="relative h-full w-full rounded-full bg-[conic-gradient(from_210deg,#d4b5ff,#a7d8ff,#b8f2e6,#fce4c4,#ffb8c9,#d4b5ff)] text-[#15121c]">
      <div className="absolute inset-[5%] rounded-full border border-[#15121c]/20" />
      <div className="absolute inset-x-0 top-[15%] flex flex-col items-center">
        <span className="text-[calc(var(--record)*0.036)] leading-none font-bold tracking-[-0.05em]">
          bside
        </span>
      </div>
      <span className="absolute top-1/2 left-[14%] -translate-y-1/2 text-[calc(var(--record)*0.017)] font-semibold">
        Side A
      </span>
      <span className="absolute top-1/2 right-[14%] -translate-y-1/2 text-[calc(var(--record)*0.017)] font-semibold tabular-nums">
        33⅓
      </span>
      <p className="absolute inset-x-0 bottom-[17%] text-center text-[calc(var(--record)*0.0145)] leading-snug font-medium">
        Your friends
        <br />
        and their music
      </p>
    </div>
  );
}

function SideBLabel({ profile }: { profile: AccountProfile | null }) {
  const clock = useSharedClock();
  return (
    <div className="relative h-full w-full overflow-hidden rounded-full bg-[#15151a]">
      <div ref={clock} className="record-upright h-full w-full">
        {profile?.image_url ? (
          <img src={pictureUrl(profile.image_url)} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[conic-gradient(from_30deg,#ffb8c9,#c8b6ff,#9be7ff,#b8f2e6,#ffb8c9)]">
            <div className="flex h-[58%] w-[58%] items-center justify-center rounded-full bg-[#0c0c0f]">
              <BrandMark size={72} className="h-[56%] w-[56%]" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function RecordFace({ label, riders }: { label: ReactNode; riders: Rider[] }) {
  const clock = useSharedClock();
  return (
    <div className="absolute inset-0">
      <div className="record-vinyl absolute inset-0 rounded-full shadow-[0_60px_140px_rgba(0,0,0,0.7)]" />
      <div className="record-sheen absolute inset-0 rounded-full" />
      <div ref={clock} className="record-spin absolute inset-0">
        <div className="absolute inset-[35%] rounded-full shadow-[0_0_0_calc(var(--record)*0.006)_#060608]">
          {label}
        </div>
        {riders.map((rider, index) => (
          <RiderOnRecord key={rider.key} rider={rider} index={index} />
        ))}
      </div>
      <div className="absolute inset-[49.2%] rounded-full bg-[#09090b] shadow-[inset_0_1px_2px_rgba(0,0,0,0.8),0_0_0_1px_rgba(255,255,255,0.25)]" />
    </div>
  );
}

export interface RecordStageProps {
  side: 'a' | 'b';
  profile: AccountProfile | null;
  friends: LiveFriendItem[];
  /** "r, g, b" of the light around the record. */
  glow: string;
}

/** The record behind every onboarding step. Signing in turns it over to your own friends. */
export function RecordStage({ side, profile, friends, glow }: RecordStageProps) {
  return (
    <div aria-hidden="true" className="record-stage pointer-events-none absolute select-none">
      <div
        className="accent-fade absolute -inset-[17%] rounded-full"
        style={{
          ...accentFadeVars(`rgba(${glow}, 0.62)`, `rgba(${glow}, 0.2)`),
          background:
            'radial-gradient(circle closest-side, var(--accent-fade-1) 72%, var(--accent-fade-2) 82%, transparent 100%)',
        }}
      />
      <AnimatePresence initial={false}>
        <motion.div
          key={side}
          initial={{ rotateY: 90, scale: 0.94 }}
          animate={{
            rotateY: 0,
            scale: 1,
            transition: { duration: 0.7, delay: 0.42, ease: EASE_SMOOTH_OUT },
          }}
          exit={{
            rotateY: -90,
            scale: 0.94,
            transition: { duration: 0.42, ease: [0.55, 0, 0.9, 0.5] },
          }}
          className="absolute inset-0"
        >
          {side === 'a' ? (
            <RecordFace label={<SideALabel />} riders={SAMPLE_RIDERS} />
          ) : (
            <RecordFace
              label={<SideBLabel profile={profile} />}
              riders={friends.length > 0 ? ridersFromFriends(friends) : OPEN_PLACES}
            />
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
