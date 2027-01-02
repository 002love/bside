import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { JamFace } from '@/components/jam/JamFace';
import { JamLabel } from '@/components/jam/JamLabel';
import {
  personKey,
  placeSeats,
  seatPeople,
  type RoomPlan,
  type Seat,
} from '@/components/jam/rim';
import { StageRecord } from '@/components/settings/StageRecord';
import { EASE_SMOOTH_OUT, SPRING_SMOOTH } from '@/components/ui/motion';
import { useIsBehindFullscreen } from '@/hooks/behindFullscreen';
import { useLiveClock } from '@/hooks/useLiveFeed';
import { isAway, syncLabel } from '@/lib/jamApi';
import { cn } from '@/lib/utils';
import type { JamPerson, JamTrack } from '@/types/jam';

export interface PlayingSong {
  track: JamTrack | null;
  is_playing: boolean;
  position_ms: number;
  position_timestamp_ms: number;
}

/** How much of the song has played, from 0 to 1. Null without a song that has a length. */
function songProgress(song: PlayingSong, now: number): number | null {
  const length = song.track?.duration_ms;
  if (!length) return null;
  const passed = song.is_playing ? Math.max(0, now - song.position_timestamp_ms) : 0;
  return Math.min(1, Math.max(0, (song.position_ms + passed) / length));
}

/** A record with the song on its label and around it how much has played. */
export function SongRecord({
  song,
  accent,
  labelSize,
  className,
}: {
  song: PlayingSong;
  accent: string;
  labelSize: number;
  className?: string;
}) {
  const isBehindFullscreen = useIsBehindFullscreen();
  const now = useLiveClock(song.is_playing && !isBehindFullscreen);
  return (
    <StageRecord
      label={<JamLabel coverUrl={song.track?.cover_url} isTurning={song.is_playing} />}
      progress={songProgress(song, now)}
      color={accent}
      labelSize={labelSize}
      className={className}
    />
  );
}

/** The free place on the rim, for whoever is asked next. */
export interface FreeSeat {
  label: string;
  /** Without it the place is only a picture. */
  onTake?: () => void;
  isDisabled?: boolean;
}

/**
 * The record of a Jam, partly outside the window, with everyone who is there on its rim. It shows
 * as many as fit. A number stands for the others. Whoever paused moves off the record.
 */
export function JamRecord({
  plan,
  song,
  people,
  ownImageUrl,
  accent,
  freeSeat = null,
  onOpenPeople,
}: {
  plan: RoomPlan;
  song: PlayingSong;
  people: JamPerson[];
  ownImageUrl: string | null;
  accent: string;
  freeSeat?: FreeSeat | null;
  onOpenPeople?: () => void;
}) {
  const { shown, more } = seatPeople(people, plan.seats);
  const present = shown.filter((person) => !isAway(person));
  const away = shown.filter(isAway);
  const extra = more > 0 || freeSeat ? 1 : 0;
  const seats = placeSeats(plan, shown.length + extra, away.length);
  const last = seats[present.length];

  const place = (person: JamPerson, index: number, seat: Seat) => {
    const label = syncLabel(person.sync);
    return (
      <RimPlace
        key={personKey(person, index)}
        seat={seat}
        size={plan.face}
        isOff={isAway(person)}
      >
        <PlaceButton onClick={onOpenPeople}>
          <JamFace
            name={person.name}
            imageUrl={person.is_you ? ownImageUrl : person.image_url}
            size={plan.face}
            ring={person.sync === 'in_sync' ? accent : null}
            isDimmed={label !== null}
          />
          <PlaceName
            plan={plan}
            seat={seat}
            name={person.is_you ? 'You' : person.name}
            detail={label}
          />
        </PlaceButton>
      </RimPlace>
    );
  };

  return (
    <div className="relative h-full w-full">
      <motion.div
        className="absolute"
        style={{
          width: plan.size,
          left: plan.x - plan.size / 2,
          top: plan.y - plan.size / 2,
        }}
        initial={plan.isSide ? { x: -48, opacity: 0 } : { y: -48, opacity: 0 }}
        animate={{ x: 0, y: 0, opacity: 1 }}
        transition={{ duration: 0.6, ease: EASE_SMOOTH_OUT }}
      >
        <SongRecord
          song={song}
          accent={accent}
          labelSize={44}
          className="rounded-full shadow-[0_24px_50px_rgba(0,0,0,0.5)]"
        />
      </motion.div>
      <ul aria-label="In this Jam">
        <AnimatePresence initial={false}>
          {present.map((person, index) => place(person, index, seats[index]))}
          {more > 0 && (
            <RimPlace key="more" seat={last} size={plan.face}>
              <PlaceButton onClick={onOpenPeople}>
                <span
                  className="flex items-center justify-center rounded-full bg-[var(--surface-raised)] text-[17px] font-semibold text-white shadow-[0_0_0_4px_var(--bg-canvas)] tabular-nums transition-colors hover:bg-[var(--surface-raised-hover)]"
                  style={{ width: plan.face, height: plan.face }}
                >
                  +{more}
                </span>
                <PlaceName plan={plan} seat={last} name="See all" />
              </PlaceButton>
            </RimPlace>
          )}
          {more === 0 && freeSeat && (
            <RimPlace key="free" seat={last} size={plan.face}>
              <PlaceButton onClick={freeSeat.onTake} isDisabled={freeSeat.isDisabled}>
                <span
                  className="group/seat flex items-center justify-center rounded-full border-2 border-dashed border-white/30 bg-[var(--bg-canvas)] text-white transition-colors hover:border-white/70"
                  style={{ width: plan.face, height: plan.face }}
                >
                  <Plus aria-hidden="true" className="h-[34%] w-[34%]" strokeWidth={2} />
                </span>
                <PlaceName plan={plan} seat={last} name={freeSeat.label} />
              </PlaceButton>
            </RimPlace>
          )}
          {away.map((person, index) =>
            place(person, index, seats[present.length + extra + index]),
          )}
        </AnimatePresence>
      </ul>
    </div>
  );
}

function RimPlace({
  seat,
  size,
  isOff = false,
  children,
}: {
  seat: Seat;
  size: number;
  isOff?: boolean;
  children: ReactNode;
}) {
  const x = seat.x - size / 2;
  const y = seat.y - size / 2;
  return (
    <motion.li
      data-away={isOff || undefined}
      className="absolute top-0 left-0"
      style={{ width: size, height: size }}
      initial={{ x, y, scale: 0.6, opacity: 0 }}
      animate={{ x, y, scale: 1, opacity: 1 }}
      exit={{ scale: 0.6, opacity: 0, transition: { duration: 0.15 } }}
      transition={SPRING_SMOOTH}
    >
      {children}
    </motion.li>
  );
}

function PlaceButton({
  onClick,
  isDisabled,
  children,
}: {
  onClick?: () => void;
  isDisabled?: boolean;
  children: ReactNode;
}) {
  if (!onClick) return children;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={isDisabled}
      className="relative block h-full w-full cursor-pointer rounded-full focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-8 focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none disabled:cursor-default"
    >
      {children}
    </button>
  );
}

/** Next to the face at the side, under it on top. Cut off before it runs into something. */
function PlaceName({
  plan,
  seat,
  name,
  detail = null,
}: {
  plan: RoomPlan;
  seat: Seat;
  name: string;
  detail?: string | null;
}) {
  const room = plan.isSide
    ? plan.space - (seat.x + plan.face / 2) - 28
    : Math.min(96, 2 * Math.min(seat.x, plan.width - seat.x) - 6);
  return (
    <span
      className={cn(
        'absolute flex w-max flex-col text-[15px] leading-5 font-semibold text-white [text-shadow:0_1px_8px_#000]',
        plan.isSide
          ? 'top-1/2 left-[calc(100%+16px)] -translate-y-1/2 text-left'
          : 'top-[calc(100%+9px)] left-1/2 -translate-x-1/2 text-center text-[13px] leading-[17px]',
      )}
      style={{ maxWidth: Math.max(48, room) }}
    >
      <span className="truncate">{name}</span>
      {detail && (
        <span
          className={cn(
            'line-clamp-2 font-normal text-[var(--ink-secondary)]',
            plan.isSide ? 'text-[13px] leading-[17px]' : 'text-[12px] leading-[15px]',
          )}
        >
          {detail}
        </span>
      )}
    </span>
  );
}
