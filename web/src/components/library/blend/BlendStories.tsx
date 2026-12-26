import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { CrossfadeImage } from '@/components/CrossfadeImage';
import { PlayIcon } from '@/components/playerIcons';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';
import type { Blend, BlendStory } from '@/types/library';

/** Long enough to read the longest of them. */
const STORY_MS = 7000;
/** A longer press holds the story instead of going on. */
const HOLD_MS = 300;
const FACES = 4;

export interface BlendStoriesProps {
  blend: Blend;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPlay: () => void;
}

/**
 * What Spotify's phone app tells about a blend: a few screens in its flat colors, one after the
 * other. A press on one goes on, at its left edge back, and holding it stops the time. The last one
 * stays.
 */
export function BlendStories({ blend, open, onOpenChange, onPlay }: BlendStoriesProps) {
  const openerRef = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Content
              asChild
              forceMount
              aria-describedby={undefined}
              onOpenAutoFocus={() => {
                const opener = document.activeElement;
                openerRef.current = opener instanceof HTMLElement ? opener : null;
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                openerRef.current?.focus({ preventScroll: true });
              }}
            >
              <motion.div
                initial={{ opacity: 0 }}
                animate={{
                  opacity: 1,
                  transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
                }}
                exit={{
                  opacity: 0,
                  transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
                }}
                className="fixed inset-0 z-[90] bg-black outline-none"
              >
                <Stories blend={blend} onClose={() => onOpenChange(false)} onPlay={onPlay} />
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

function Stories({
  blend,
  onClose,
  onPlay,
}: {
  blend: Blend;
  onClose: () => void;
  onPlay: () => void;
}) {
  const { stories, people } = blend;
  const [index, setIndex] = useState(0);
  const reduceMotion = useReducedMotion();
  const last = stories.length - 1;
  // An answer that comes while it is open can have fewer of them.
  const at = Math.min(index, last);
  const story = stories[at];
  const isLast = at === last;

  const go = (by: number) => setIndex(Math.max(0, Math.min(last, at + by)));

  // Nobody is hurried who asked for less motion.
  const goesOn = !isLast && !reduceMotion;
  const [isHeld, setIsHeld] = useState(false);
  const pressedAt = useRef(0);
  const hold = (event: { timeStamp: number }) => {
    pressedAt.current = event.timeStamp;
    setIsHeld(true);
  };
  const letGo = () => setIsHeld(false);

  const handleKeyDown = (event: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    go(by);
  };
  const handlePress = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest('button')) return;
    if (pressedAt.current > 0 && event.timeStamp - pressedAt.current > HOLD_MS) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    go(event.clientX < left + width / 3 ? -1 : 1);
  };

  return (
    <div
      onKeyDown={handleKeyDown}
      onClick={(event) => event.target === event.currentTarget && onClose()}
      className="flex h-full items-center justify-center gap-5"
    >
      <Step label="Previous" isOff={at === 0} onClick={() => go(-1)}>
        <ChevronLeft className="h-8 w-8" />
      </Step>
      <div
        onClick={handlePress}
        onPointerDown={hold}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onPointerLeave={letGo}
        className="@container/story edge-x edge-b relative flex h-full w-full flex-col overflow-hidden transition-colors duration-500 select-none [-webkit-touch-callout:none] motion-reduce:transition-none sm:h-[min(88dvh,820px)] sm:w-auto sm:rounded-[16px] sm:aspect-[9/16]"
        style={{ backgroundColor: story.background, color: story.text_color }}
      >
        <div className="flex items-center gap-3 px-6 pt-5">
          <div aria-hidden="true" className="flex flex-1 gap-1.5">
            {stories.map((_, place) => (
              <span key={place} className="relative h-1 flex-1 overflow-hidden rounded-full">
                <span className="absolute inset-0 bg-current opacity-30" />
                <span
                  key={place === at ? 'now' : 'other'}
                  className="absolute inset-0 origin-left bg-current"
                  // The line is the clock, so that both stop together.
                  onAnimationEnd={() => go(1)}
                  style={
                    place === at && goesOn
                      ? {
                          animation: `bsideStory ${STORY_MS}ms linear both`,
                          animationPlayState: isHeld ? 'paused' : 'running',
                        }
                      : { transform: `scaleX(${place <= at ? 1 : 0})` }
                  }
                />
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="tactile-press -mr-2.5 inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-current focus-visible:outline-none"
          >
            <X className="h-6 w-6" />
          </button>
        </div>

        <div aria-live="polite" className="flex min-h-0 flex-1 flex-col">
          <motion.div
            key={at}
            role="group"
            aria-roledescription="story"
            aria-label={`${at + 1} of ${stories.length}`}
            initial={reduceMotion ? false : { opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: EASE_SMOOTH_OUT }}
            className="flex min-h-0 flex-1 flex-col justify-between gap-8 overflow-y-auto px-6 pt-[9cqw] pb-7"
          >
            <StoryArt story={story} people={people} />
            <div>
              <Dialog.Title
                className="font-display text-[length:clamp(34px,11.5cqw,56px)] leading-[1.04] font-bold tracking-[-0.03em] text-balance [overflow-wrap:anywhere]"
                style={{ color: story.title_color }}
              >
                {story.title}
              </Dialog.Title>
              {story.subtitle && (
                <p className="mt-4 text-[length:clamp(18px,5cqw,24px)] leading-[1.3] font-semibold">
                  {story.subtitle}
                </p>
              )}
              {story.body && (
                <p className="mt-1.5 text-[length:clamp(16px,4cqw,19px)] leading-[1.45] text-pretty">
                  {story.body}
                </p>
              )}
              {isLast && (
                <button
                  type="button"
                  onClick={() => {
                    onPlay();
                    onClose();
                  }}
                  className="tactile-press mt-7 inline-flex h-12 cursor-pointer items-center gap-2.5 rounded-full px-7 text-[15px] font-semibold focus-visible:ring-2 focus-visible:ring-current focus-visible:outline-none"
                  style={{ backgroundColor: story.title_color, color: story.background }}
                >
                  <PlayIcon className="h-4 w-4" />
                  Play the blend
                </button>
              )}
            </div>
          </motion.div>
        </div>
      </div>
      <Step label="Next" isOff={isLast} onClick={() => go(1)}>
        <ChevronRight className="h-8 w-8" />
      </Step>
    </div>
  );
}

/**
 * Next to the story where there is room. On a phone one presses the story itself, and only a screen
 * reader finds these. They keep the focus when there is nothing more to go to.
 */
function Step({
  label,
  isOff,
  onClick,
  children,
}: {
  label: string;
  isOff: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={isOff}
      onClick={isOff ? undefined : onClick}
      className="tactile-press sr-only shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none aria-disabled:cursor-default aria-disabled:opacity-25 aria-disabled:hover:text-[var(--ink-secondary)] sm:not-sr-only sm:inline-flex sm:h-14 sm:w-14"
    >
      {children}
    </button>
  );
}

/** What it is about: a song or an artist, or else the people. */
function StoryArt({ story, people }: { story: BlendStory; people: Blend['people'] }) {
  if (story.image_url) {
    return (
      <span className="relative block aspect-square w-[62cqw] shrink overflow-hidden rounded-[4px]">
        <CrossfadeImage src={story.image_url} alt="" fallback={null} imageSize="full" />
      </span>
    );
  }
  return (
    <div className="flex">
      {people.slice(0, FACES).map((person, index) => (
        <span
          key={person.uri}
          className={cn('flex rounded-full', index > 0 && '-ml-[6cqw]')}
          style={{ boxShadow: `0 0 0 5px ${story.background}`, zIndex: FACES - index }}
        >
          <UserAvatar
            name={person.name}
            imageUrl={person.image_url}
            size="2xl"
            className="h-[26cqw] w-[26cqw]"
          />
        </span>
      ))}
    </div>
  );
}
