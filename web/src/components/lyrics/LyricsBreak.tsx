import { memo, useEffect, useRef, type Ref } from 'react';
import { breakProgress } from '@/lib/lyrics';
import { cn } from '@/lib/utils';

const TICK_MS = 100;
const DOTS = [0, 1, 2];

/** Nobody sings here. Three dots fill up one after the other until somebody does again. */
export const LyricsBreak = memo(function LyricsBreak({
  ref,
  startMs,
  endMs,
  isActive,
  isRunning = true,
  getPositionMs,
  className,
}: {
  ref?: Ref<HTMLDivElement>;
  startMs: number;
  /** Null after the last line. */
  endMs: number | null;
  /** Any other time there is only a gap between two verses. */
  isActive: boolean;
  /** False while paused, buffering, or covered: renders current fill without polling. */
  isRunning?: boolean;
  getPositionMs: () => number;
  className?: string;
}) {
  const fillRefs = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    if (!isActive) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer != null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const update = () => {
      const progress = breakProgress(startMs, endMs, getPositionMs());
      fillRefs.current.forEach((fill, dot) => {
        if (fill) fill.style.opacity = `${Math.min(1, Math.max(0, progress * DOTS.length - dot))}`;
      });
      if (progress >= 1) stop();
      return progress;
    };
    const start = () => {
      if (!isRunning || timer != null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (update() >= 1) return;
      timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stop();
          return;
        }
        update();
      }, TICK_MS);
    };

    if (isRunning) start();
    else update();

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else start();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [isActive, isRunning, startMs, endMs, getPositionMs]);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      className={cn(
        'flex items-center gap-[0.32em] transition-opacity duration-300 ease-out',
        isActive ? 'h-[1.55em]' : 'h-[0.5em] opacity-0',
        className,
      )}
    >
      {isActive &&
        DOTS.map((dot) => (
          <span key={dot} className="relative h-[0.32em] w-[0.32em] rounded-full bg-white/25">
            <span
              ref={(el) => {
                fillRefs.current[dot] = el;
              }}
              className="absolute inset-0 rounded-full bg-white opacity-0 transition-opacity duration-100 ease-linear"
            />
          </span>
        ))}
    </div>
  );
});
