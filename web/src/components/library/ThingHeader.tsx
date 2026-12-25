import type { CSSProperties, ReactNode } from 'react';
import { PauseIcon, PlayIcon } from '@/components/playerIcons';
import { useLibraryNav } from '@/components/library/LibraryNav';
import type { Fan } from '@/components/library/peopleNow';
import { Sleeve, SLEEVE_WIDTH } from '@/components/library/Sleeve';
import { ThingMenu } from '@/components/library/ThingMenu';
import { usePlay } from '@/components/library/usePlay';
import { nameWidth } from '@/components/library/words';
import { cn } from '@/lib/utils';
import type { PlaylistCard } from '@/types/library';

/** Next to each other, or under each other where the page is narrow. */
const HEADER =
  'flex flex-col items-start gap-x-7 gap-y-6 [--gutter:40px] [--most:44px] [--sleeve:min(236px,calc((100cqw-40px)/1.66))] [--taken:var(--gutter)] @min-[600px]/page:flex-row @min-[600px]/page:items-center @min-[600px]/page:[--gutter:64px] @min-[600px]/page:[--most:60px] @min-[600px]/page:[--sleeve:clamp(150px,26cqw,236px)] @min-[600px]/page:[--taken:calc(var(--sleeve)*var(--with-record)+28px+var(--gutter))]';

/** The root of a page. Everything on it follows the width of the page, never that of the window. */
export function ThingPage({ children }: { children: ReactNode }) {
  return (
    <div className="@container/page">
      <div className="px-5 pt-3 pb-12 @min-[600px]/page:px-8">{children}</div>
    </div>
  );
}

/** What a page is about: sleeve and record, its name, one line in plain words, and playing it. */
export function ThingHeader({
  uri,
  name,
  playlist,
  front,
  label,
  fans,
  line,
  canPlay = true,
  end,
}: {
  uri: string;
  name: string;
  /** If it is one, for what can be done with it. */
  playlist?: PlaylistCard;
  front: ReactNode;
  label: ReactNode;
  fans: readonly Fan[];
  line: ReactNode;
  canPlay?: boolean;
  /** At the right end, next to the buttons. */
  end?: ReactNode;
}) {
  const { open } = useLibraryNav();
  const { isPlaying, isFrom, playThing } = usePlay();
  const isOn = isPlaying && isFrom(uri);
  const Icon = isOn ? PauseIcon : PlayIcon;
  return (
    <header
      className={HEADER}
      style={{ '--with-record': SLEEVE_WIDTH, '--em': nameWidth(name) } as CSSProperties}
    >
      <Sleeve front={front} label={label} isTurning={isOn} fans={fans} onOpenFan={open} />
      <div className="w-full min-w-0 @min-[600px]/page:w-auto @min-[600px]/page:flex-1">
        <h1
          title={name}
          className="line-clamp-3 font-display text-[length:clamp(28px,calc((100cqw-var(--taken))/var(--em)),var(--most))] leading-[1.15] font-bold [overflow-wrap:anywhere] text-white"
        >
          {name}
        </h1>
        <p className="mt-2 text-[14px] leading-[21px] text-pretty text-[var(--ink-secondary)]">{line}</p>
        <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
          {canPlay && (
            <button
              type="button"
              onClick={() => playThing(uri)}
              className="tactile-press inline-flex h-10 min-w-[107px] cursor-pointer items-center justify-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black hover:bg-[var(--accent-cta-hover)] focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none"
            >
              <Icon className="h-4 w-4" />
              {isOn ? 'Pause' : 'Play'}
            </button>
          )}
          <ThingMenu uri={uri} name={name} playlist={playlist} art={front} />
          {end && <div className="ml-auto">{end}</div>}
        </div>
      </div>
    </header>
  );
}

const Block = ({ className }: { className: string }) => (
  <div className={cn('rounded-[4px] bg-white/[0.05]', className)} />
);

/** The shape of the header while the page is loading. */
export function ThingHeaderSkeleton() {
  return (
    <div
      aria-hidden="true"
      className={HEADER}
      style={{ '--with-record': SLEEVE_WIDTH } as CSSProperties}
    >
      <div
        className="relative h-[var(--sleeve)] shrink-0"
        style={{ width: `calc(var(--sleeve) * ${SLEEVE_WIDTH})` }}
      >
        <div className="absolute top-[-3.25%] left-[calc(var(--sleeve)*0.495)] aspect-square h-[106.5%] rounded-full bg-white/[0.03]" />
        <div className="absolute top-0 left-0 aspect-square h-full rounded-[4px] bg-[#151519]" />
      </div>
      <div className="w-full min-w-0 flex-1">
        <Block className="h-12 w-[min(320px,80%)]" />
        <Block className="mt-5 h-4 w-[min(260px,65%)]" />
        <div className="mt-6 h-10 w-[107px] rounded-full bg-white/[0.05]" />
      </div>
    </div>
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
