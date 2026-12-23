import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import {
  MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MAX_LISTEN_ALONG_LATENCY_OFFSET_MS,
  MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
} from '@/lib/listenAlongUi';
import {
  OFFSET_STEP_MS,
  describeOffset,
  formatSeconds,
  msToShare,
  shareToMs,
  snapOffset,
  snapThreshold,
  stepThreshold,
} from '@/lib/syncStage';
import { cn } from '@/lib/utils';

/** Below this width everything is drawn smaller. */
const COMPACT_WIDTH = 560;
const BAR_STEP = 9;
/** Free space between the outermost handle and the edge. */
const EDGE = 34;

const LINE_CLASS = 'absolute w-[3px] -translate-x-1/2 rounded-full';
const FOCUS_CLASS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--bg-canvas)]';

/** Loudness from 0 to 1. Always the same for a bar, so that resizing does not reshuffle them. */
function loudness(bar: number): number {
  const noise = Math.abs(Math.sin(bar * 12.9898) * 43758.5453) % 1;
  const swell =
    0.3 + 0.42 * Math.abs(Math.sin(bar * 0.19 + 0.6)) + 0.28 * Math.abs(Math.sin(bar * 0.047 + 1));
  return swell * (0.35 + 0.65 * noise);
}

/**
 * Shows a value that is being dragged at once and saves it when it is let go. Keys and small
 * steps come in quick succession, so those are saved after a short rest.
 */
function useDraft(saved: number, save: (ms: number) => Promise<unknown>) {
  const [draft, setDraft] = useState<number | null>(null);
  const timerRef = useRef<number | undefined>(undefined);

  const commit = (ms: number) => {
    window.clearTimeout(timerRef.current);
    if (ms === saved) return setDraft(null);
    // Until the server has it, going back to the old value would look like a jump.
    void save(ms).finally(() => setDraft((now) => (now === ms ? null : now)));
  };

  return {
    ms: draft ?? saved,
    show: setDraft,
    commit,
    step: (ms: number) => {
      setDraft(ms);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => commit(ms), 400);
    },
  };
}

interface Person {
  name: string;
  imageUrl: string | null;
}

export interface SyncStageProps {
  friend: Person;
  self: Person;
  /** Color of the song. */
  accent: string;
  offsetMs: number;
  thresholdMs: number;
  /** Whether bside catches up at all. */
  catchesUp: boolean;
  onOffsetChange: (ms: number) => Promise<unknown>;
  onThresholdChange: (ms: number) => Promise<unknown>;
}

/**
 * The song of a friend, with both of you on it. Your face moves to where you start, and the
 * handles to how far apart you may get before bside catches up.
 */
export function SyncStage({
  friend,
  self,
  accent,
  offsetMs,
  thresholdMs,
  catchesUp,
  onOffsetChange,
  onThresholdChange,
}: SyncStageProps) {
  const areaRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const offset = useDraft(offsetMs, onOffsetChange);
  const threshold = useDraft(thresholdMs, onThresholdChange);
  /** Between the pointer and the middle of what it took hold of. */
  const gripRef = useRef(0);
  const hasMovedRef = useRef(false);

  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const measure = () => setWidth(area.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  const compact = width < COMPACT_WIDTH;
  const height = compact ? 366 : 560;
  const unit = height / 560;
  const face = compact ? 54 : 72;
  const middle = 280 * unit;
  const center = width / 2;
  const reach = Math.max(0, center - EDGE);
  const xOf = (ms: number) => center + msToShare(ms) * reach;
  const offsetX = xOf(offset.ms);

  const bars = useMemo(() => {
    const count = Math.ceil(width / 2 / BAR_STEP);
    return Array.from({ length: count * 2 + 1 }, (_, i) => {
      const bar = i - count;
      return { x: width / 2 + bar * BAR_STEP, height: (18 + loudness(bar) * 250) * unit };
    });
  }, [width, unit]);

  const limits = catchesUp ? [xOf(-threshold.ms), xOf(threshold.ms)] : [-Infinity, Infinity];
  const lines = [center, offsetX, ...limits];

  const drag = (x: number, target: typeof offset, snap: (ms: number) => number) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !areaRef.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      gripRef.current = event.clientX - areaRef.current.getBoundingClientRect().left - x;
      hasMovedRef.current = false;
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const area = areaRef.current;
      if (!area || !reach || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const pos = event.clientX - area.getBoundingClientRect().left - gripRef.current;
      const ms = shareToMs(Math.max(-1, Math.min(1, (pos - center) / reach)));
      hasMovedRef.current = true;
      target.show(snap(ms));
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const area = areaRef.current;
      if (!area || !reach || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      if (!hasMovedRef.current) return;
      const pos = event.clientX - area.getBoundingClientRect().left - gripRef.current;
      const ms = shareToMs(Math.max(-1, Math.min(1, (pos - center) / reach)));
      target.commit(snap(ms));
    },
    onPointerCancel: () => target.show(null),
  });

  const handleOffsetKey = (event: KeyboardEvent) => {
    const steps: Record<string, number> = {
      ArrowRight: OFFSET_STEP_MS,
      ArrowUp: OFFSET_STEP_MS,
      ArrowLeft: -OFFSET_STEP_MS,
      ArrowDown: -OFFSET_STEP_MS,
      PageUp: 1000,
      PageDown: -1000,
    };
    if (!steps[event.key]) return;
    event.preventDefault();
    offset.step(snapOffset(offset.ms + steps[event.key]));
  };
  const handleThresholdKey = (event: KeyboardEvent) => {
    const direction =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? -1
          : null;
    if (!direction) return;
    event.preventDefault();
    threshold.step(stepThreshold(threshold.ms, direction));
  };

  const label = describeOffset(offset.ms);
  const limitLabel = `${formatSeconds(threshold.ms)} apart: catch up`;
  const chevron = (direction: 1 | -1) => (
    <button
      type="button"
      aria-label={direction > 0 ? 'Start a little earlier' : 'Start a little later'}
      onClick={() => offset.step(snapOffset(offset.ms + direction * OFFSET_STEP_MS))}
      disabled={
        direction > 0
          ? offset.ms >= MAX_LISTEN_ALONG_LATENCY_OFFSET_MS
          : offset.ms <= MIN_LISTEN_ALONG_LATENCY_OFFSET_MS
      }
      className="inline-flex h-11 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:text-white focus-visible:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 disabled:pointer-events-none disabled:opacity-30"
    >
      {direction > 0 ? <ChevronRight className="h-6 w-6" /> : <ChevronLeft className="h-6 w-6" />}
    </button>
  );

  return (
    <div className="self-center overflow-hidden lg:pb-10 lg:pl-6">
      <div ref={areaRef} className="relative select-none" style={{ height }}>
        {width > 0 && (
          <>
            <svg width={width} height={height} aria-hidden="true" className="absolute inset-0">
              {bars.map((bar) => {
                if (lines.some((x) => Math.abs(bar.x - x) < 6)) return null;
                const isTogether = bar.x > limits[0] && bar.x < limits[1];
                return (
                  <rect
                    key={bar.x}
                    x={bar.x - 2.5}
                    y={middle - bar.height / 2}
                    width={5}
                    height={bar.height}
                    rx={2.5}
                    fill={isTogether ? accent : '#2b2b33'}
                    className="transition-[fill] duration-200"
                  />
                );
              })}
            </svg>

            {/* The friend, always in the middle. */}
            <span
              aria-hidden="true"
              className={cn(LINE_CLASS, 'bg-white')}
              style={{ left: center, top: face + 24, bottom: 124 * unit }}
            />
            <div
              className="absolute top-0 flex -translate-x-1/2 flex-col items-center gap-1.5"
              style={{ left: center }}
            >
              <span className="max-w-[200px] truncate text-[15px] leading-5 font-semibold text-white">
                {friend.name}
              </span>
              <UserAvatar
                name={friend.name}
                imageUrl={friend.imageUrl}
                size="xl"
                className={compact ? 'h-[54px] w-[54px]' : 'h-[72px] w-[72px]'}
              />
            </div>

            {catchesUp && (
              <>
                {([-1, 1] as const).map((side) => {
                  const x = xOf(side * threshold.ms);
                  return (
                    <div
                      key={side}
                      {...drag(x, threshold, (ms) => snapThreshold(ms * side))}
                      {...(side > 0
                        ? {
                            role: 'slider',
                            tabIndex: 0,
                            'aria-label': 'How far apart before catching up',
                            'aria-valuemin': MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS / 1000,
                            'aria-valuemax': MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS / 1000,
                            'aria-valuenow': threshold.ms / 1000,
                            'aria-valuetext': `${threshold.ms / 1000} seconds`,
                            onKeyDown: handleThresholdKey,
                          }
                        : { 'aria-hidden': true })}
                      className={cn(
                        'group absolute w-11 -translate-x-1/2 cursor-ew-resize touch-none rounded-full',
                        FOCUS_CLASS,
                      )}
                      style={{ left: x, top: 150 * unit, height: 260 * unit }}
                    >
                      <span className={cn(LINE_CLASS, 'inset-y-0 left-1/2 bg-white')} />
                      <span
                        className="absolute top-1/2 left-1/2 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white transition-[width] duration-150 group-hover:w-4"
                        style={{ height: 56 * unit }}
                      />
                    </div>
                  );
                })}
                <span
                  aria-hidden="true"
                  className="absolute w-[150px] -translate-x-1/2 text-center text-[14px] whitespace-nowrap text-[var(--ink-secondary)]"
                  style={{
                    left: Math.min(
                      width - 78,
                      // On phones it stands above the handle, next to the friend.
                      Math.max(xOf(threshold.ms), compact ? center + face / 2 + 82 : 0),
                    ),
                    top: compact ? 150 * unit - 26 : 422 * unit,
                  }}
                >
                  {limitLabel}
                </span>
              </>
            )}

            {/* You. */}
            <span
              aria-hidden="true"
              className={cn(LINE_CLASS, 'bg-[var(--accent-ember)]')}
              style={{ left: offsetX, top: (compact ? 150 : 124) * unit, bottom: face + 34 }}
            />
            <div
              className="absolute bottom-0 flex -translate-x-1/2 flex-col items-center gap-2.5"
              style={{ left: offsetX }}
            >
              <div className="flex items-center gap-2">
                {chevron(-1)}
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label="When you start"
                  aria-valuemin={MIN_LISTEN_ALONG_LATENCY_OFFSET_MS / 1000}
                  aria-valuemax={MAX_LISTEN_ALONG_LATENCY_OFFSET_MS / 1000}
                  aria-valuenow={offset.ms / 1000}
                  aria-valuetext={label}
                  onKeyDown={handleOffsetKey}
                  {...drag(offsetX, offset, snapOffset)}
                  className="flex cursor-grab touch-none rounded-full shadow-[0_0_0_3px_var(--bg-canvas),0_0_0_5.5px_var(--accent-ember)] focus-visible:shadow-[0_0_0_3px_var(--bg-canvas),0_0_0_6.5px_#fff] focus-visible:outline-none active:cursor-grabbing"
                >
                  <UserAvatar
                    name={self.name}
                    imageUrl={self.imageUrl}
                    size="xl"
                    className={cn(
                      'pointer-events-none',
                      compact ? 'h-[54px] w-[54px]' : 'h-[72px] w-[72px]',
                    )}
                  />
                </div>
                {chevron(1)}
              </div>
              <span className="text-[15px] leading-5 font-semibold whitespace-nowrap text-white">
                {label}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
