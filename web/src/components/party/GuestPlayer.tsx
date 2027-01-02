import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { NextIcon, PauseIcon, PlayIcon, PreviousIcon } from '@/components/playerIcons';
import type { GuestControl } from '@/hooks/useGuestControl';
import { useLiveClock } from '@/hooks/useLiveFeed';
import { guestPositionMs } from '@/lib/partyGuest';
import { cn, formatDuration } from '@/lib/utils';
import type { PartyGuestRoom } from '@/types/party';

const KEY_STEP_MS = 5_000;
/** A held key moves the song once, when it is let go. */
const KEYS_REST_MS = 350;

// The icons have a stroke over their fill, so opacity instead of a translucent color.
const ICON_BUTTON =
  'tactile-press-icon inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none';

/** Previous, play and next for everybody in the room. */
export function GuestTransport({
  control,
  size = 'full',
  className,
}: {
  control: GuestControl;
  /** `row` fits into a line with other buttons. */
  size?: 'full' | 'row';
  className?: string;
}) {
  const isFull = size === 'full';
  const side = cn(
    ICON_BUTTON,
    'text-white opacity-80 not-aria-disabled:hover:opacity-100',
    isFull ? 'size-14' : 'size-11',
  );
  const sideIcon = isFull ? 'size-7' : 'size-6';
  const mainIcon = isFull ? 'size-11' : 'size-8';
  return (
    <div
      role="group"
      aria-label="Playback"
      className={cn('flex items-center justify-center', isFull && 'gap-4', className)}
    >
      <button type="button" aria-label="Previous song" onClick={control.previous} className={side}>
        <PreviousIcon className={sideIcon} />
      </button>
      <button
        type="button"
        aria-label={control.isPlaying ? 'Pause' : 'Play'}
        onClick={control.toggle}
        className={cn(ICON_BUTTON, 'text-white', isFull ? 'size-16' : 'size-12')}
      >
        {control.isPlaying ? <PauseIcon className={mainIcon} /> : <PlayIcon className={mainIcon} />}
      </button>
      <button
        type="button"
        aria-label="Next song"
        // Not `disabled`, which would take the keyboard's focus away.
        aria-disabled={control.isSkipping}
        onClick={control.next}
        className={cn(side, 'aria-disabled:cursor-default aria-disabled:opacity-40')}
      >
        <NextIcon className={sideIcon} />
      </button>
    </div>
  );
}

/** How far the song is. With `onSeek`, guests can drag it. */
export function GuestProgress({
  player,
  accent,
  onSeek,
  onColor = false,
  className,
}: {
  player: PartyGuestRoom['player'];
  accent: string;
  onSeek?: (positionMs: number) => void;
  /** On a colored field instead of the black page. */
  onColor?: boolean;
  className?: string;
}) {
  const isPlaying = player.is_playing && !player.is_paused && !player.is_buffering;
  const uri = player.track?.uri ?? null;
  const durationMs = player.duration_ms || player.track?.duration_ms || 0;
  const now = useLiveClock(isPlaying);
  const bar = useRef<HTMLDivElement>(null);
  /** Where the finger or the keys have moved it to. */
  const [drag, setDrag] = useState<{ uri: string | null; ms: number; byKeys?: true } | null>(null);
  // The bar can go away under the finger, which then never lets go of it.
  if (drag && (!onSeek || drag.uri !== uri)) setDrag(null);
  const dragMs = drag?.ms ?? null;
  const positionMs = Math.min(dragMs ?? guestPositionMs(player, now), durationMs);
  const share = durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;

  const at = (event: PointerEvent) => {
    const box = bar.current?.getBoundingClientRect();
    if (!box?.width) return 0;
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * durationMs;
  };
  const isHeld = (event: PointerEvent) =>
    dragMs !== null && event.currentTarget.hasPointerCapture(event.pointerId);
  const seekRef = useRef(onSeek);
  useLayoutEffect(() => {
    seekRef.current = onSeek;
  }, [onSeek]);
  useEffect(() => {
    if (!drag?.byKeys) return;
    const timer = window.setTimeout(() => {
      setDrag(null);
      seekRef.current?.(drag.ms);
    }, KEYS_REST_MS);
    return () => window.clearTimeout(timer);
  }, [drag]);
  const onKeyDown = (event: KeyboardEvent) => {
    const to = {
      ArrowRight: positionMs + KEY_STEP_MS,
      ArrowUp: positionMs + KEY_STEP_MS,
      ArrowLeft: positionMs - KEY_STEP_MS,
      ArrowDown: positionMs - KEY_STEP_MS,
      Home: 0,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setDrag({ uri, ms: Math.min(durationMs, Math.max(0, to)), byKeys: true });
  };

  const time = cn(
    'w-9 text-[12px] tabular-nums',
    onColor ? 'text-white/75' : 'text-[var(--ink-secondary)]',
  );
  const line = (
    <div
      className={cn(
        'overflow-hidden rounded-full transition-[height] duration-150',
        dragMs === null ? 'h-[3px]' : 'h-[6px]',
        onColor ? 'bg-white/25' : 'bg-white/[0.16]',
      )}
    >
      <div
        className="h-full w-full origin-left rounded-full"
        style={{ transform: `scaleX(${share})`, backgroundColor: accent }}
      />
    </div>
  );

  return (
    <div className={cn('flex items-center gap-3', className)}>
      <span className={time}>{formatDuration(positionMs)}</span>
      {onSeek ? (
        <div
          ref={bar}
          role="slider"
          tabIndex={0}
          aria-label="Position in the song"
          aria-valuemin={0}
          aria-valuemax={durationMs}
          aria-valuenow={Math.round(positionMs)}
          aria-valuetext={formatDuration(positionMs)}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setDrag({ uri, ms: at(event) });
          }}
          onPointerMove={(event) => isHeld(event) && setDrag({ uri, ms: at(event) })}
          onPointerUp={(event) => {
            if (!isHeld(event)) return;
            setDrag(null);
            onSeek(at(event));
          }}
          onPointerCancel={() => setDrag(null)}
          onLostPointerCapture={() => setDrag(null)}
          onKeyDown={onKeyDown}
          // Tall enough for a finger, and dragging it does not scroll the page.
          className="relative flex h-11 min-w-0 flex-1 cursor-pointer touch-none items-center rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
        >
          <div className="w-full">{line}</div>
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute top-1/2 size-3 -translate-1/2 rounded-full bg-white transition-[scale] duration-150',
              dragMs !== null && 'scale-150',
            )}
            style={{ left: `${share * 100}%` }}
          />
        </div>
      ) : (
        <div className="flex-1">{line}</div>
      )}
      <span className={cn(time, 'text-right')}>{formatDuration(durationMs)}</span>
    </div>
  );
}
