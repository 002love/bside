import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

const FADE = 56;

interface Edges {
  before: boolean;
  after: boolean;
}

/** Where it goes on. Keeps the object while nothing has changed. */
function edgesOf({ scrollLeft, clientWidth, scrollWidth }: HTMLElement, known: Edges): Edges {
  const before = scrollLeft > 4;
  const after = scrollLeft + clientWidth < scrollWidth - 4;
  return known.before === before && known.after === after ? known : { before, after };
}

/**
 * One row that goes on to the side. It fades where there is more, and has an arrow there for a mouse,
 * which can only scroll down.
 */
export function SideScroll({
  label,
  className,
  scrollerRef: givenRef,
  children,
}: {
  label: string;
  className?: string;
  scrollerRef?: RefObject<HTMLUListElement | null>;
  /** `li`s, which must not shrink. */
  children: ReactNode;
}) {
  const ownRef = useRef<HTMLUListElement>(null);
  const ref = givenRef ?? ownRef;
  const [more, setMore] = useState<Edges>({ before: false, after: false });

  // Again whenever something in it can have changed.
  useEffect(() => {
    const scroller = ref.current!;
    const measure = () => setMore((known) => edgesOf(scroller, known));
    if (typeof ResizeObserver === 'undefined') return;
    // Tells right away how it is now, too.
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [ref, children]);

  const go = (direction: 1 | -1) => {
    const scroller = ref.current!;
    scroller.scrollBy({ left: direction * (scroller.clientWidth - 2 * FADE), behavior: 'smooth' });
  };
  const mask =
    more.before || more.after
      ? `linear-gradient(90deg, ${more.before ? 'transparent' : '#000'}, #000 ${FADE}px, #000 calc(100% - ${FADE}px), ${more.after ? 'transparent' : '#000'})`
      : undefined;
  return (
    <div className="group/side relative">
      <ul
        ref={ref}
        aria-label={label}
        onScroll={({ currentTarget }) => setMore((known) => edgesOf(currentTarget, known))}
        style={{ maskImage: mask, WebkitMaskImage: mask }}
        className={cn(
          'flex overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          className,
        )}
      >
        {children}
      </ul>
      {more.before && <Arrow side="left" onClick={() => go(-1)} />}
      {more.after && <Arrow side="right" onClick={() => go(1)} />}
    </div>
  );
}

/** Not for the keyboard, which goes from one to the next and takes the row along. */
function Arrow({ side, onClick }: { side: 'left' | 'right'; onClick: () => void }) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      onClick={onClick}
      className={cn(
        'absolute inset-y-0 hidden w-8 cursor-pointer items-center text-white opacity-0 transition-opacity duration-150 group-hover/side:opacity-100 [@media(hover:hover)]:flex',
        side === 'left' ? 'left-0 justify-start' : 'right-0 justify-end',
      )}
    >
      <Icon className="h-6 w-6" strokeWidth={2.5} />
    </button>
  );
}
