import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { KeepButton } from '@/components/library/KeepButton';
import { RECORD, RECORD_LEFT, Sleeve, SLEEVE_WIDTH } from '@/components/library/Sleeve';
import { useStage } from '@/components/library/stage';
import { ThingMenu } from '@/components/library/ThingMenu';
import { useFans, type Audience } from '@/components/library/useFans';
import { usePlayActions, useThingStatus } from '@/components/library/usePlay';
import type { Thing } from '@/components/library/useThingEntries';
import { nameWidth } from '@/components/library/words';
import { cn } from '@/lib/utils';
import { LIKED_SONGS_URI } from '@/types/library';

/** Next to each other, or under each other where the page is narrow. */
const HEADER =
  'flex flex-col items-start gap-x-7 gap-y-6 [--gutter:40px] [--most:44px] [--sleeve:min(236px,calc((100cqw-40px)/1.66))] [--taken:var(--gutter)] @min-[600px]/page:flex-row @min-[600px]/page:items-center @min-[600px]/page:[--gutter:64px] @min-[600px]/page:[--most:60px] @min-[600px]/page:[--sleeve:clamp(150px,26cqw,236px)] @min-[600px]/page:[--taken:calc(var(--sleeve)*var(--with-record)+28px+var(--gutter))]';

/**
 * With the whole window for it, sleeve and record take half of the page, and as much of its height as
 * leaves room for what is below them.
 */
const STAGE =
  'grid grid-cols-[auto_minmax(0,1fr)] gap-x-8 [--sleeve:clamp(220px,min(34cqw-58px,100cqh-190px),640px)]';
/** The names there have a container of their own. */
const STAGE_NAME = '[--most:64px] [--taken:0px] @min-[1700px]/page:[--most:80px]';

/** The root of a page. Everything on it follows the width of the page, never that of the window. */
export function ThingPage({ children }: { children: ReactNode }) {
  const isStage = useStage();
  return (
    <div className="@container/page">
      <div
        className={
          isStage ? 'pr-10 pb-12 pl-14' : 'px-5 pt-3 pb-12 @min-[600px]/page:px-8'
        }
      >
        {children}
      </div>
    </div>
  );
}

export interface ThingTopProps {
  thing: Thing;
  front: ReactNode;
  label: ReactNode;
  /** Who sits on the rim of the record. */
  faces?: ReactNode;
  line: ReactNode;
  /** Something of its own that leads further, between the line and the buttons. */
  lead?: ReactNode;
  /** Extra buttons right next to Play, for pages without the standard library menu. */
  actions?: ReactNode;
  canPlay?: boolean;
  /** Only what a link here said is known so far. */
  isGlimpse?: boolean;
  /** At the right end, next to the buttons. */
  end?: ReactNode;
  /** Who `people` is about. */
  audience?: Audience | null;
  /** The friends who listen, next to the songs, or below the sleeve where that is large. */
  people?: ReactNode;
  /** Takes the place of `people` while nobody listens. */
  nobody?: ReactNode;
  /** Around the songs and people, where they are below the rest. */
  className?: string;
  /** The songs. */
  children: ReactNode;
}

/** What a page is about: sleeve and record, its name, one line in plain words, playing it, its songs. */
export function ThingTop(props: ThingTopProps) {
  const { thing, front, label, faces, audience = null, people, nobody, className, children } = props;
  const isStage = useStage();
  const sizes = { '--with-record': SLEEVE_WIDTH, '--em': nameWidth(thing.name) } as CSSProperties;
  const sleeve = <TurningSleeve uri={thing.uri} front={front} label={label} faces={faces} />;
  const beside = { audience, people, nobody };

  if (isStage) {
    return (
      <div className={STAGE} style={sizes}>
        <Standing>
          {sleeve}
          <BelowSleeve {...beside} />
        </Standing>
        <div className={cn('@container min-w-0 pt-[22px]', STAGE_NAME)}>
          <About {...props} />
          <div className="mt-6">{children}</div>
        </div>
      </div>
    );
  }
  return (
    <>
      <header className={HEADER} style={sizes}>
        {sleeve}
        <div className="w-full min-w-0 @min-[600px]/page:w-auto @min-[600px]/page:flex-1">
          <About {...props} />
        </div>
      </header>
      <SongsAndPeople {...beside} className={className}>
        {children}
      </SongsAndPeople>
    </>
  );
}

/** Asks for the player on its own, as the button below does: a new song leaves the page as it is. */
function TurningSleeve({
  uri,
  ...sleeve
}: Pick<ThingTopProps, 'front' | 'label' | 'faces'> & { uri: string }) {
  return <Sleeve {...sleeve} isTurning={useThingStatus(uri) === 'playing'} />;
}

interface Beside {
  audience: Audience | null;
  people: ReactNode;
  nobody: ReactNode;
}

/** Whether somebody listens changes the layout, and the songs in it stay as they are. */
const usePeople = ({ audience, people, nobody }: Beside): ReactNode =>
  useFans(audience).length > 0 ? people : nobody;

function BelowSleeve(beside: Beside) {
  const people = usePeople(beside);
  return people && <div className="mt-12 w-[var(--sleeve)]">{people}</div>;
}

function SongsAndPeople({
  className,
  children,
  ...beside
}: Beside & { className?: string; children: ReactNode }) {
  const people = usePeople(beside);
  return (
    <div
      className={cn(
        'mt-7 grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-9',
        people && children && '@min-[860px]/page:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]',
        className,
      )}
    >
      {children}
      {people}
    </div>
  );
}

/**
 * Stays in place while the songs next to it scroll by. If it is higher than the page, it goes along
 * until its end is there.
 */
function Standing({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    const measure = () => node.style.setProperty('--height', `${node.offsetHeight}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="sticky top-[min(0px,calc(100cqh-var(--height,0px)))] self-start pt-[26px] pb-8"
    >
      {children}
    </div>
  );
}

function About({
  thing,
  front,
  line,
  lead,
  actions,
  canPlay = true,
  isGlimpse = false,
  end,
}: ThingTopProps) {
  const { uri, name } = thing;
  // The plus and the menu would only say it wrong, or ask for all that is kept.
  const hasMenu = !isGlimpse || thing.playlist !== undefined || thing.isKept !== undefined;
  return (
    <>
      <h1
        title={name}
        className="line-clamp-3 font-display text-[length:clamp(28px,calc((100cqw-var(--taken))/var(--em)),var(--most))] leading-[1.15] font-bold [overflow-wrap:anywhere] text-white"
      >
        {name}
      </h1>
      <p
        className={cn(
          'mt-2 text-[14px] leading-[21px] text-pretty text-[var(--ink-secondary)]',
          // Nothing moves when it comes.
          isGlimpse && 'min-h-[21px]',
        )}
      >
        {line}
      </p>
      {lead}
      <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
        {canPlay && <PlayButton uri={uri} />}
        {uri.startsWith('spotify:station:') ? (
          actions && <div className="flex h-11 items-center">{actions}</div>
        ) : (
          <div className="flex h-11 items-center">
            {hasMenu && (
              <>
                <KeepButton thing={thing} />
                <ThingMenu thing={thing} art={front} />
              </>
            )}
          </div>
        )}
        {end && <div className="ml-auto max-w-full min-w-0">{end}</div>}
      </div>
    </>
  );
}

function PlayButton({ uri }: { uri: string }) {
  const { canControl, isJamMember, playThing } = usePlayActions();
  const status = useThingStatus(uri);
  const isOn = status === 'playing';
  const Icon = isOn ? PauseIcon : PlayIcon;
  const isLikedInJam = isJamMember && uri === LIKED_SONGS_URI;
  const isDisabled = (!canControl && status === 'none') || isLikedInJam;
  return (
    <button
      type="button"
      disabled={isDisabled}
      title={
        isDisabled
          ? isLikedInJam
            ? 'Liked Songs can’t be played for a Jam'
            : 'Only the Jam host can change what plays'
          : undefined
      }
      onClick={() => playThing(uri)}
      className="tactile-press inline-flex h-10 min-w-[107px] cursor-pointer items-center justify-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black hover:bg-[var(--accent-cta-hover)] focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
    >
      <Icon className="h-4 w-4" />
      {isOn ? 'Pause' : 'Play'}
    </button>
  );
}

/** Where a picture will be that is not known yet. */
export const EmptyArt = () => <span className="block h-full w-full rounded-[4px] bg-[#1b1b21]" />;

const Block = ({ className }: { className: string }) => (
  <div className={cn('rounded-[4px] bg-white/[0.05]', className)} />
);

/** The shape of all that while the page is loading. */
export function ThingTopSkeleton({ songs, className }: { songs: number; className?: string }) {
  const isStage = useStage();
  const sizes = { '--with-record': SLEEVE_WIDTH } as CSSProperties;
  const sleeve = (
    <div
      className="relative h-[var(--sleeve)] shrink-0"
      style={{ width: `calc(var(--sleeve) * ${SLEEVE_WIDTH})` }}
    >
      <div
        className="absolute aspect-square rounded-full bg-white/[0.03]"
        style={{
          left: `calc(var(--sleeve) * ${RECORD_LEFT})`,
          top: `calc(var(--sleeve) * ${(1 - RECORD) / 2})`,
          width: `calc(var(--sleeve) * ${RECORD})`,
        }}
      />
      <div className="absolute top-0 left-0 aspect-square h-full rounded-[4px] bg-[#151519]" />
    </div>
  );
  const about = (
    <>
      <Block className={cn('w-[min(320px,80%)]', isStage ? 'h-16' : 'h-12')} />
      <Block className="mt-5 h-4 w-[min(260px,65%)]" />
      <div className="mt-6 h-10 w-[107px] rounded-full bg-white/[0.05]" />
    </>
  );
  if (isStage) {
    return (
      <div aria-hidden="true" className={STAGE} style={sizes}>
        <div className="pt-[26px]">{sleeve}</div>
        <div className="min-w-0 pt-[26px]">
          {about}
          <RowsSkeleton count={songs} className="mt-8" />
        </div>
      </div>
    );
  }
  return (
    <>
      <div aria-hidden="true" className={HEADER} style={sizes}>
        {sleeve}
        <div className="w-full min-w-0 flex-1">{about}</div>
      </div>
      <RowsSkeleton count={songs} className={cn('mt-16', className)} />
    </>
  );
}

/** The shape of rows while songs or people are loading. */
export function RowsSkeleton({ count, className }: { count: number; className?: string }) {
  return (
    <div aria-hidden="true" className={className}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex h-14 items-center gap-3">
          <div className="h-10 w-10 shrink-0 rounded-[4px] bg-white/[0.05]" />
          <Block className={cn('h-3.5', index % 2 === 0 ? 'w-40' : 'w-28')} />
        </div>
      ))}
    </div>
  );
}
