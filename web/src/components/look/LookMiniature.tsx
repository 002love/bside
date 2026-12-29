import type { CSSProperties, ReactNode } from 'react';
import { BrandMark } from '@/components/BrandMark';
import { CoverLabel } from '@/components/library/CoverLabel';
import { rimAngles, rimPlace } from '@/components/library/peopleNow';
import { RECORD, RECORD_LEFT, Sleeve } from '@/components/library/Sleeve';
import { ThingArt } from '@/components/library/ThingArt';
import type { LookSong } from '@/components/look/lookSongs';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { useFitScale } from '@/components/settings/useFitScale';
import { SECTIONS } from '@/components/shell/sections';
import { UserAvatar } from '@/components/UserAvatar';
import { usePlayerState } from '@/headless';
import type { AppLook } from '@/lib/appLook';
import { cn } from '@/lib/utils';
import type { AccountProfile } from '@/types/api';

/** The window that is shown smaller. */
const SCREEN = { width: 1440, height: 900 };
const LEFT = 248;
const RIGHT = 236;
const BAR = 82;
const SLEEVE = 432;
/** A friend on the rim of the record. */
const FACE = 78;

const SLIDE =
  'transition-[transform,opacity] duration-500 ease-[var(--ease-smooth-out)] motion-reduce:transition-none';

/** Something that is elsewhere in each look, and goes from one place to the other. */
function Moving({
  at: [x, y, scale = 1],
  width,
  isShown = true,
  children,
}: {
  at: readonly [x: number, y: number, scale?: number];
  width?: number;
  isShown?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn('absolute top-0 left-0 origin-top-left', SLIDE, !isShown && 'opacity-0')}
      style={{ width, transform: `translate(${x}px, ${y}px) scale(${scale})` }}
    >
      {children}
    </div>
  );
}

const Line = ({ width, isBright }: { width: number; isBright?: boolean }) => (
  <span
    className={cn('block h-2.5 rounded-full', isBright ? 'bg-white/45' : 'bg-white/20')}
    style={{ width }}
  />
);

const Art = ({ song, size }: { song: LookSong | undefined; size: number }) => (
  <span
    className="block shrink-0 overflow-hidden rounded-[4px] bg-[var(--surface-raised)]"
    style={{ width: size, height: size }}
  >
    {song?.cover}
  </span>
);

const Person = ({ song, size }: { song: LookSong; size: number }) => (
  <span
    className="block shrink-0 overflow-hidden rounded-full"
    style={{
      width: size,
      height: size,
      boxShadow: song.isPlaying
        ? '0 0 0 2px var(--bg-canvas), 0 0 0 3.5px var(--accent-ember)'
        : undefined,
    }}
  >
    {song.face}
  </span>
);

const at = <T,>(all: readonly T[], index: number): T | undefined =>
  all.length > 0 ? all[index % all.length] : undefined;

/** The whole app in one of its looks, much smaller. A picture: nothing in it can be pressed. */
export function LookMiniature({
  look,
  people,
  covers,
  profile,
  isTurning,
}: {
  look: AppLook;
  /** Friends with what they play. */
  people: readonly LookSong[];
  /** More songs, to fill the lists with. */
  covers: readonly LookSong[];
  profile: AccountProfile | null;
  isTurning: boolean;
}) {
  const [frameRef, scale] = useFitScale(SCREEN.width);
  const { track, isPlaying } = usePlayerState();
  const isRecord = look === 'record';
  const front = track?.cover_url ? (
    <ThingArt kind="album" imageUrl={track.cover_url} isStill className="h-full w-full" />
  ) : (
    covers[0]?.cover
  );
  const name = profile?.display_name || profile?.username || 'You';
  const onRim = people.slice(0, 4);
  const angles = rimAngles(onRim.length);

  return (
    <div
      ref={frameRef}
      inert
      aria-hidden="true"
      className="relative w-full overflow-hidden rounded-[14px] bg-[var(--bg-canvas)]"
      style={{ aspectRatio: `${SCREEN.width} / ${SCREEN.height}` }}
    >
      <div
        className="absolute top-0 left-0 origin-top-left text-white"
        style={{ ...SCREEN, transform: `scale(${scale})` }}
      >
        <Moving at={[280, 14]} isShown={!isRecord}>
          <SearchPill />
        </Moving>
        <TopWords isShown={isRecord} people={people} name={name} profile={profile} />

        <Moving at={isRecord ? [56, 96] : [280, 88, 236 / SLEEVE]}>
          <div className="relative" style={{ '--sleeve': `${SLEEVE}px` } as CSSProperties}>
            <Sleeve
              front={
                <span className="block h-full w-full overflow-hidden rounded-[4px]">{front}</span>
              }
              label={
                profile ? (
                  <UserAvatar name={name} imageUrl={profile.image_url} className="h-full w-full" />
                ) : track ? (
                  <CoverLabel imageUrl={track.cover_url} />
                ) : (
                  <span className="block h-full w-full overflow-hidden rounded-full">{front}</span>
                )
              }
              isTurning={isTurning}
              fans={[]}
              onOpenFan={() => undefined}
            />
            {onRim.map((song, index) => {
              const { x, y } = rimPlace(angles[index]);
              return (
                <span
                  key={song.key}
                  className="absolute rounded-full bg-[var(--bg-canvas)] p-[5px]"
                  style={{
                    left: SLEEVE * (RECORD_LEFT + x * RECORD) - FACE / 2,
                    top: SLEEVE * ((y - 0.5) * RECORD + 0.5) - FACE / 2,
                  }}
                >
                  <Person song={song} size={FACE - 10} />
                </span>
              );
            })}
          </div>
        </Moving>
        <Moving at={isRecord ? [801, 88] : [700, 128, 0.72]}>
          <p className="font-display text-[64px] leading-[1.15] font-bold tracking-[-0.03em] whitespace-nowrap">
            Right now
          </p>
          <p className="mt-2 text-[17px] whitespace-nowrap text-[var(--ink-secondary)]">
            What your friends play
          </p>
          <span className="mt-6 inline-flex h-11 items-center gap-2 rounded-full bg-white px-6 text-[16px] font-semibold text-black">
            <PlayIcon className="h-4 w-4" />
            Play
          </span>
        </Moving>
        <Moving at={isRecord ? [801, 300] : [280, 368]} width={599}>
          {covers.slice(0, 5).map((song, index) => (
            <div key={song.key} className="flex h-[58px] items-center gap-4">
              <span className="w-5 text-center text-[14px] text-[var(--ink-secondary)]">
                {index + 1}
              </span>
              <Art song={song} size={42} />
              <span className="min-w-0 flex-1 text-[15px] leading-[1.35]">
                <span className="block truncate">{song.title}</span>
                {song.artist ? (
                  <span className="block truncate text-[14px] text-[var(--ink-secondary)]">
                    {song.artist}
                  </span>
                ) : (
                  <span className="mt-1.5 block">
                    <Line width={96 - index * 8} />
                  </span>
                )}
              </span>
              {/* In the other look they stand next to the songs with their names. */}
              {people.includes(song) && (
                <span className={cn('flex', SLIDE, !isRecord && 'opacity-0')}>
                  <Person song={song} size={24} />
                </span>
              )}
            </div>
          ))}
        </Moving>
        <Moving at={[927, 372]} isShown={!isRecord} width={245}>
          {people.slice(0, 5).map((song) => (
            <div key={song.key} className="flex h-[58px] items-center gap-3.5 text-[15px]">
              <Person song={song} size={38} />
              <span className="truncate">{song.name}</span>
            </div>
          ))}
        </Moving>
        <Moving at={isRecord ? [56, 640] : [280, 704, 0.75]} width={6 * 205 + 5 * 24}>
          <div className="flex gap-6">
            {Array.from({ length: 6 }, (_, index) => (
              <span
                key={index}
                className={cn(SLIDE, index === 5 && !isRecord && 'opacity-0')}
              >
                <Art song={at(covers, 2 * covers.length - 1 - index)} size={205} />
              </span>
            ))}
          </div>
        </Moving>

        <SidePanel side="left" isShown={!isRecord}>
          <span className="mb-6 flex items-center gap-2.5 text-[18px] font-bold tracking-[-0.035em]">
            <BrandMark size={24} />
            bside
          </span>
          {SECTIONS.filter(({ key }) => key !== 'library').map(({ key, label, icon: Icon }) => (
            <span
              key={key}
              className="flex h-10 items-center gap-3 text-[15px] text-[var(--ink-secondary)]"
            >
              <Icon className="h-[18px] w-[18px]" />
              {label}
            </span>
          ))}
          <span className="mt-3 mb-4 block h-px bg-white/[0.08]" />
          {Array.from({ length: 9 }, (_, index) => (
            <span key={index} className="flex h-[52px] items-center gap-3">
              <Art song={at(covers, index + 2)} size={38} />
              <span className="space-y-2">
                <Line width={120 - ((index * 37) % 50)} isBright />
                <Line width={64} />
              </span>
            </span>
          ))}
        </SidePanel>
        <SidePanel side="right" isShown={!isRecord}>
          <span className="mb-5 flex gap-4 text-[15px] text-[var(--ink-body)]">
            <span className="font-semibold text-white">Queue</span>
            <span>Friends</span>
            <span>History</span>
          </span>
          {Array.from({ length: 12 }, (_, index) => (
            <span key={index} className="flex h-[52px] items-center gap-3">
              <Art song={at(covers, index * 3 + 1)} size={38} />
              <span className="space-y-2">
                <Line width={116 - ((index * 29) % 48)} isBright />
                <Line width={72} />
              </span>
            </span>
          ))}
        </SidePanel>

        <div
          className="absolute inset-x-0 bottom-0 flex items-center gap-4 border-t border-white/[0.07] bg-[var(--bg-rail)] px-5"
          style={{ height: BAR }}
        >
          <span className="h-14 w-14 overflow-hidden rounded-[4px]">
            {front}
          </span>
          <span className="max-w-[300px] text-[15px] leading-[1.35]">
            <span className="block truncate font-semibold">{track?.name ?? covers[0]?.title}</span>
            <span className="block truncate text-[14px] text-[var(--ink-secondary)]">
              {track?.all_artists ?? covers[0]?.artist}
            </span>
          </span>
          <span className="absolute top-2 left-1/2 flex h-10 w-10 -translate-x-1/2 items-center justify-center rounded-full bg-white text-black">
            {isPlaying ? <PauseIcon className="h-5 w-5" /> : <PlayIcon className="h-5 w-5" />}
          </span>
          <span className="absolute bottom-3 left-1/2 h-1 w-[424px] -translate-x-1/2 overflow-hidden rounded-full bg-white/15">
            <span className="block h-full w-[38%] rounded-full bg-[var(--accent-ember)]" />
          </span>
        </div>
      </div>
    </div>
  );
}

function SearchPill() {
  return <span className="block h-10 w-[420px] rounded-full bg-[var(--surface-control)]" />;
}

/** What is above the pages when there are no panels. */
function TopWords({
  isShown,
  people,
  name,
  profile,
}: {
  isShown: boolean;
  people: readonly LookSong[];
  name: string;
  profile: AccountProfile | null;
}) {
  return (
    <div
      className={cn(
        'absolute inset-x-0 top-0 grid h-[70px] grid-cols-[1fr_auto_1fr] items-center px-8 text-[16px]',
        SLIDE,
        !isShown && '-translate-y-6 opacity-0',
      )}
    >
      <span className="flex items-center gap-6 text-[var(--ink-body)]">
        <span className="mr-1 flex items-center gap-2.5 text-[18px] font-bold tracking-[-0.035em] text-white">
          <BrandMark size={24} />
          bside
        </span>
        {SECTIONS.map(({ key, label }) => (
          <span key={key} className={cn(key === 'library' && 'font-semibold text-white')}>
            {label}
          </span>
        ))}
      </span>
      <SearchPill />
      <span className="flex items-center justify-end gap-3.5">
        {people
          .filter((song) => song.isPlaying)
          .slice(0, 5)
          .map((song) => (
            <Person key={song.key} song={song} size={32} />
          ))}
        <span className="mx-1.5 h-6 w-px bg-white/10" />
        <UserAvatar name={name} imageUrl={profile?.image_url} className="h-8 w-8" />
      </span>
    </div>
  );
}

function SidePanel({
  side,
  isShown,
  children,
}: {
  side: 'left' | 'right';
  isShown: boolean;
  children: ReactNode;
}) {
  const isLeft = side === 'left';
  return (
    <div
      className={cn(
        'absolute top-0 bg-[var(--bg-rail)] px-5 pt-[18px]',
        SLIDE,
        isLeft ? 'left-0 border-r border-white/[0.07]' : 'right-0 border-l border-white/[0.07]',
        !isShown && (isLeft ? '-translate-x-full' : 'translate-x-full'),
      )}
      style={{ width: isLeft ? LEFT : RIGHT, height: SCREEN.height - BAR }}
    >
      {children}
    </div>
  );
}
