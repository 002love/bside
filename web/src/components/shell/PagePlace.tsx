import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { keepScroll, placeOf } from '@/components/shell/scrollMemory';
import { placePage } from '@/hooks/useVirtualWindow';
import { cn } from '@/lib/utils';

/**
 * Where a page scrolls. It starts at the top, and is where it was after going back to it.
 */
export function PagePlace({
  stepKey,
  subject,
  className,
  contentClass,
  children,
}: {
  /** The visit to the page, from the router. */
  stepKey: string;
  /** What the page is about, if that can change during one visit. Then it starts at the top again. */
  subject?: string;
  className?: string;
  contentClass?: string;
  children: ReactNode;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => keepScroll(scrollerRef.current!, stepKey), [stepKey]);
  // Friends scroll to the top themselves when another one is opened, which is right only the first time.
  useEffect(() => {
    const scroller = scrollerRef.current!;
    const top = placeOf(stepKey);
    if (scroller.scrollTop !== top) placePage(scroller, top);
  }, [stepKey]);

  const shownRef = useRef({ stepKey, subject });
  useLayoutEffect(() => {
    const shown = shownRef.current;
    shownRef.current = { stepKey, subject };
    if (shown.stepKey === stepKey && shown.subject !== subject) placePage(scrollerRef.current!, 0);
  }, [stepKey, subject]);

  return (
    <div
      ref={scrollerRef}
      className={cn(
        'min-h-0 w-full flex-1 overflow-y-auto [contain:layout_style_paint] [overflow-anchor:none]',
        className,
      )}
    >
      {/* One child, so that its growing can be watched while a page loads. */}
      <div className={cn('relative w-full', contentClass)}>{children}</div>
    </div>
  );
}
