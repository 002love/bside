import { useEffect, useLayoutEffect, useRef } from 'react';
import { DjCoverArt } from '@/components/DjCoverArt';
import { AskField } from '@/components/dj/AskField';
import { DjMenu } from '@/components/dj/DjMenu';
import { DjTurnView } from '@/components/dj/DjTurnView';
import { MoodGrid, MoodShelf } from '@/components/dj/Moods';
import { SideScroll } from '@/components/dj/SideScroll';
import {
  DJ_UNAVAILABLE_MESSAGE,
  isDjUnavailableError,
  rerouteDj,
  tellDj,
  useDjIdeas,
  useDjTalk,
  useMoodPlay,
} from '@/components/dj/useDj';
import { Problem, TextButton } from '@/components/library/Section';
import { useStage } from '@/components/library/stage';
import { usePlay } from '@/components/library/usePlay';
import { PixelEq } from '@/components/PixelEq';
import { cn } from '@/lib/utils';
import type { DjTurn } from '@/types/dj';
import { DJ_URI } from '@/types/library';

/** This near to its end, the talk goes along with what is new. */
const NEAR_END = 80;

/**
 * A talk with Spotify's DJ, with what one says always at the bottom. While there is none, the moods
 * are what the page is about.
 */
export function DjPage() {
  const { data: talk, error, retry } = useDjTalk();
  const play = useMoodPlay(talk);
  const isStage = useStage();
  const sides = isStage ? 'pr-10 pl-14' : 'px-5 @min-[600px]/page:px-8';
  const turns = talk?.turns ?? [];
  const isEmpty = turns.length === 0;
  const scroller = useEndInSight(turns.at(-1)?.id ?? null);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <h1 className="sr-only">DJ</h1>
      {talk && !isEmpty && (
        <div className={cn('flex shrink-0 justify-end', sides)}>
          <DjMenu talk={talk} className="-mr-2.5" />
        </div>
      )}
      <div
        ref={scroller}
        className="min-h-0 w-full flex-1 overflow-y-auto [contain:layout_style_paint] [overflow-anchor:none]"
      >
        <div className={cn('flex min-h-full flex-col pb-6', sides)}>
          {error ? (
            isDjUnavailableError(error) ? (
              <DjUnavailable />
            ) : (
              <Problem error={error} thing="DJ" onRetry={retry} className="pt-6" />
            )
          ) : !talk ? null : isEmpty ? (
            <div className="pt-5">
              <div className="mb-7 flex items-start justify-between gap-3">
                <h2 className="font-display text-[34px] leading-[1.1] font-bold tracking-[-0.04em] text-balance text-white @min-[600px]/page:text-[44px]">
                  What do you want to hear?
                </h2>
                <DjMenu talk={talk} className="-mt-0.5 -mr-2.5 @min-[600px]/page:mt-0.5" />
              </div>
              <MoodGrid moods={talk.moods} play={play} />
            </div>
          ) : (
            <ol className="flex flex-1 flex-col justify-end gap-10 pt-6">
              {turns.map((turn: DjTurn, index) => (
                <li key={turn.id}>
                  <DjTurnView turn={turn} isLast={index === turns.length - 1} moods={talk.moods} />
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
      {talk && (
        <div className={cn('shrink-0 pt-2 pb-5', sides)}>
          <div className="mb-3.5">
            {isEmpty ? <Ideas /> : <MoodShelf moods={talk.moods} play={play} />}
          </div>
          <AskField />
        </div>
      )}
    </div>
  );
}

/** Shown when Spotify does not offer its DJ in the account's country or region. */
function DjUnavailable() {
  return (
    <div role="status" className="flex max-w-[420px] flex-col items-start gap-4 pt-8">
      <DjCoverArt className="h-12 w-12 rounded-[8px] opacity-60" />
      <div className="space-y-1.5">
        <h2 className="font-display text-[24px] leading-[1.2] font-bold tracking-[-0.03em] text-white">
          {DJ_UNAVAILABLE_MESSAGE}
        </h2>
        <p className="text-[14px] leading-6 text-[var(--ink-secondary)]">
          Spotify rolls out DJ region by region. Once it opens for your account, it will work here
          automatically.
        </p>
      </div>
    </div>
  );
}

/** What one could ask for, and the DJ as it is without being asked. */
function Ideas() {
  const ideas = useDjIdeas();
  const { isFrom, isPlaying, playThing } = usePlay();
  return (
    <SideScroll label="Ideas" className="gap-7 px-5 py-2">
      <li className="flex shrink-0 items-center gap-2">
        <TextButton onClick={() => (isFrom(DJ_URI) ? void rerouteDj() : playThing(DJ_URI))}>
          Surprise me
        </TextButton>
        {isFrom(DJ_URI) && <PixelEq active={isPlaying} className="h-3" />}
      </li>
      {ideas.map((idea) => (
        <li key={idea} className="shrink-0">
          <TextButton onClick={() => tellDj(idea)}>{idea}</TextButton>
        </li>
      ))}
    </SideScroll>
  );
}

/**
 * Keeps the end of the talk in sight: when the page is opened, with every new request, and while the
 * answer to it grows, unless somebody went up to read. Returns what goes on the scroller.
 */
function useEndInSight(lastTurn: number | null) {
  const ref = useRef<HTMLDivElement>(null);
  const isAtEnd = useRef(true);

  useLayoutEffect(() => {
    const scroller = ref.current!;
    isAtEnd.current = lastTurn !== null;
    scroller.scrollTop = lastTurn === null ? 0 : scroller.scrollHeight;
  }, [lastTurn]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const scroller = ref.current!;
    let size = '';
    const sizeNow = () => `${scroller.scrollHeight} ${scroller.clientHeight}`;
    const remember = () => {
      // When the talk changes its height, the browser moves it by itself. That is nobody going up
      // to read.
      if (sizeNow() !== size) return;
      const { scrollTop, scrollHeight, clientHeight } = scroller;
      isAtEnd.current = scrollHeight - clientHeight - scrollTop < NEAR_END;
    };
    scroller.addEventListener('scroll', remember, { passive: true });
    const observer = new ResizeObserver(() => {
      size = sizeNow();
      if (isAtEnd.current && lastTurn !== null) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(scroller);
    observer.observe(scroller.firstElementChild!);
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', remember);
    };
  }, [lastTurn]);
  return ref;
}
