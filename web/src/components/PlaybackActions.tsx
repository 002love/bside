import { memo, useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Car,
  Cast,
  Check,
  Gamepad2,
  Headphones,
  Laptop,
  ListPlus,
  Loader2,
  Monitor,
  Pause,
  Play,
  Radio,
  Smartphone,
  Speaker,
  Tablet,
  Tv,
  Watch,
} from 'lucide-react';
import { CoverArt, type CoverArtProps } from '@/components/CoverArt';
import { InfoTooltip } from '@/components/InfoTooltip';
import { PixelEq } from '@/components/PixelEq';
import { MOTION_DURATION } from '@/components/ui/motion';
import { useListenAlongState, usePlayerState } from '@/headless';
import { cn } from '@/lib/utils';

export function DeviceIcon({
  deviceType,
  className = 'h-4 w-4',
}: {
  deviceType?: string | null;
  className?: string;
}) {
  switch ((deviceType ?? '').toLowerCase()) {
    case 'computer':
      return <Monitor className={className} />;
    case 'chromebook':
      return <Laptop className={className} />;
    case 'smartphone':
      return <Smartphone className={className} />;
    case 'speaker':
    case 'avr':
    case 'stb':
    case 'audio_dongle':
    case 'home_thing':
      return <Speaker className={className} />;
    case 'tv':
      return <Tv className={className} />;
    case 'tablet':
      return <Tablet className={className} />;
    case 'cast_audio':
    case 'cast_video':
      return <Cast className={className} />;
    case 'game_console':
      return <Gamepad2 className={className} />;
    case 'automobile':
    case 'car_thing':
      return <Car className={className} />;
    case 'smartwatch':
      return <Watch className={className} />;
    default:
      return <Radio className={className} />;
  }
}

const PLAYABLE_COVER_BOX = {
  xs: 'h-6 w-6 rounded-[5px]',
  sm: 'h-9 w-9 rounded-[6px]',
  md: 'h-12 w-12 rounded-[8px]',
  lg: 'h-20 w-20 rounded-[10px]',
  xl: 'h-36 w-36 rounded-[12px]',
  fluid: 'aspect-square w-full rounded-[10px]',
} as const;

export interface PlayableCoverProps extends Omit<CoverArtProps, 'alt'> {
  trackUri?: string | null;
  contextUri?: string | null;
  trackName: string;
  accentColor?: string;
}

export const PlayableCover = memo(function PlayableCover({
  trackUri,
  contextUri,
  trackName,
  accentColor,
  size = 'sm',
  className,
  ...coverProps
}: PlayableCoverProps) {
  const player = usePlayerState();
  const [busy, setBusy] = useState(false);

  const isThisTrack = Boolean(trackUri && player.track?.uri === trackUri);
  const isThisPlaying = isThisTrack && player.isPlaying && !player.isPaused;
  const canInteract = Boolean(trackUri);

  const handleClick = useCallback(
    async (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (!trackUri || busy) return;
      setBusy(true);
      try {
        if (isThisTrack) {
          await player.togglePlay();
        } else if (contextUri) {
          await player.play({ context_uri: contextUri, skip_to_uri: trackUri });
        } else {
          await player.play({ track_uri: trackUri });
        }
      } finally {
        setBusy(false);
      }
    },
    [trackUri, contextUri, isThisTrack, busy, player],
  );

  if (!canInteract) {
    return <CoverArt {...coverProps} alt={trackName} size={size} className={className} />;
  }

  const iconSize =
    size === 'xs'
      ? 'h-3 w-3'
      : size === 'sm'
        ? 'h-3.5 w-3.5'
        : size === 'md'
          ? 'h-4 w-4'
          : 'h-6 w-6';

  return (
    <div
      className={cn(
        'group/cover relative shrink-0 overflow-hidden ring-1 ring-inset ring-white/10',
        PLAYABLE_COVER_BOX[size],
        className,
      )}
    >
      <CoverArt
        {...coverProps}
        alt={trackName}
        size={size}
        className="h-full w-full rounded-none ring-0"
      />

      <button
        type="button"
        onClick={(e) => void handleClick(e)}
        disabled={busy}
        title={isThisPlaying ? `Pause ${trackName}` : `Play ${trackName}`}
        aria-label={isThisPlaying ? `Pause ${trackName}` : `Play ${trackName}`}
        className={cn(
          'tactile-press-icon absolute inset-0 flex cursor-pointer items-center justify-center bg-black/55 text-white transition-opacity duration-150 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60',
          isThisPlaying
            ? 'opacity-100 bg-black/45 group-hover/cover:bg-black/60'
            : 'opacity-0 group-hover:opacity-100 group-hover/cover:opacity-100',
        )}
      >
        {busy ? (
          <Loader2 className={cn(iconSize, 'animate-spin')} />
        ) : isThisPlaying ? (
          <>
            <span className="flex items-center justify-center group-hover/cover:hidden">
              <PixelEq active color={accentColor || '#ffffff'} className="h-3" />
            </span>
            <Pause className={cn(iconSize, 'hidden fill-current group-hover/cover:block')} />
          </>
        ) : (
          <Play className={cn(iconSize, 'translate-x-[0.5px] fill-current')} />
        )}
      </button>
    </div>
  );
});

export interface QueueButtonProps {
  trackUri?: string | null;
  trackName?: string;
  className?: string;
  alwaysVisible?: boolean;
}

export function QueueButton({
  trackUri,
  trackName,
  className,
  alwaysVisible = false,
}: QueueButtonProps) {
  const player = usePlayerState();
  const [status, setStatus] = useState<'idle' | 'pending' | 'added'>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleQueue = useCallback(
    async (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (!trackUri || status === 'pending') return;
      setStatus('pending');
      const res = await player.addToQueue(trackUri);
      if (res?.ok) {
        setStatus('added');
        if (timerRef.current != null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          setStatus('idle');
        }, 1600);
      } else {
        setStatus('idle');
      }
    },
    [trackUri, status, player],
  );

  if (!trackUri) return null;

  const label =
    status === 'added'
      ? 'Added to queue'
      : trackName
        ? `Add "${trackName}" to queue`
        : 'Add to queue';

  return (
    <InfoTooltip content={status === 'added' ? 'Added to queue' : 'Add to queue'} side="top">
      <button
        type="button"
        onClick={(e) => void handleQueue(e)}
        disabled={status === 'pending'}
        aria-label={label}
        className={cn(
          'tactile-press-icon relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] transition-[opacity,background-color,color] duration-150 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
          status === 'added'
            ? 'text-[var(--accent-sage)] opacity-100'
            : cn(
                'text-[var(--ink-muted)] hover:bg-white/[0.1] hover:text-white',
                !alwaysVisible && 'opacity-0 group-hover:opacity-100',
              ),
          className,
        )}
      >
        <AnimatePresence initial={false}>
          <motion.span
            key={status}
            initial={{ opacity: 0, scale: 0.6, filter: 'blur(2px)' }}
            animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.6, filter: 'blur(2px)' }}
            transition={{ duration: MOTION_DURATION.swapIcon, ease: 'easeInOut' }}
            className="absolute inset-0 flex items-center justify-center"
          >
            {status === 'pending' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : status === 'added' ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <ListPlus className="h-3.5 w-3.5" />
            )}
          </motion.span>
        </AnimatePresence>
      </button>
    </InfoTooltip>
  );
}

export interface ListenAlongButtonProps {
  userUri: string;
  userName: string;
  accentColor?: string;
  variant?: 'pill' | 'compact' | 'icon';
  alwaysVisible?: boolean;
  subtleVisible?: boolean;
  isIdleTarget?: boolean;
  className?: string;
}

export function ListenAlongButton({
  userUri,
  userName,
  accentColor,
  variant = 'pill',
  alwaysVisible = false,
  subtleVisible = false,
  isIdleTarget = false,
  className,
}: ListenAlongButtonProps) {
  const listenAlong = useListenAlongState();
  const [localBusy, setLocalBusy] = useState(false);

  const following = listenAlong.isFollowing(userUri);
  const busy = localBusy;

  const handleToggle = useCallback(
    async (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (busy) return;
      setLocalBusy(true);
      try {
        await listenAlong.toggle(userUri);
      } finally {
        setLocalBusy(false);
      }
    },
    [busy, listenAlong, userUri],
  );

  const activeLabel = following
    ? listenAlong.status === 'waiting'
      ? 'Waiting for host'
      : listenAlong.status === 'connecting' || listenAlong.status === 'syncing'
        ? 'Syncing…'
        : listenAlong.status === 'diverged'
          ? 'Out of sync'
          : listenAlong.status === 'host_paused'
            ? 'Host paused'
            : listenAlong.status === 'error'
              ? 'Sync error'
              : 'Listening along'
    : isIdleTarget
      ? 'Wait & listen'
      : 'Listen along';

  const tooltipText = following
    ? `Stop listening along with ${userName}`
    : isIdleTarget
      ? `Wait and listen along when ${userName} starts playing`
      : `Listen along with ${userName}`;

  if (variant === 'icon') {
    return (
      <InfoTooltip content={tooltipText} side="top">
        <button
          type="button"
          onClick={(e) => void handleToggle(e)}
          disabled={busy}
          aria-label={tooltipText}
          aria-pressed={following}
          style={
            following && accentColor
              ? { color: accentColor, backgroundColor: 'rgba(255,255,255,0.1)' }
              : undefined
          }
          className={cn(
            'tactile-press-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] transition-[opacity,background-color,color] duration-150 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
            following
              ? 'opacity-100 bg-white/[0.1] text-[var(--accent-ember)]'
              : cn(
                  'text-[var(--ink-muted)] hover:bg-white/[0.1] hover:text-white',
                  alwaysVisible
                    ? 'opacity-100'
                    : subtleVisible
                      ? 'opacity-65 group-hover:opacity-100'
                      : 'opacity-0 group-hover:opacity-100',
                ),
            className,
          )}
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Headphones className="h-3.5 w-3.5" />
          )}
        </button>
      </InfoTooltip>
    );
  }

  if (variant === 'compact') {
    return (
      <InfoTooltip content={tooltipText} side="top">
        <button
          type="button"
          onClick={(e) => void handleToggle(e)}
          disabled={busy}
          aria-pressed={following}
          style={
            following && accentColor
              ? {
                  borderColor: accentColor,
                  color: accentColor,
                  backgroundColor: 'rgba(255,255,255,0.07)',
                }
              : undefined
          }
          className={cn(
            'tactile-press inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] border px-2.5 text-[11.5px] font-medium transition-colors',
            following
              ? 'border-[var(--accent-ember)]/60 bg-[var(--accent-ember-soft)] text-[var(--accent-ember)]'
              : 'border-white/[0.08] bg-white/[0.04] text-[var(--ink-secondary)] hover:border-white/[0.18] hover:bg-white/[0.08] hover:text-white',
            className,
          )}
        >
          {busy ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Headphones className="h-3 w-3" />
          )}
          <span>{activeLabel}</span>
        </button>
      </InfoTooltip>
    );
  }

  return (
    <InfoTooltip content={tooltipText} side="top">
      <button
        type="button"
        onClick={(e) => void handleToggle(e)}
        disabled={busy}
        aria-pressed={following}
        style={
          following && accentColor
            ? {
                borderColor: accentColor,
                backgroundColor: 'rgba(0,0,0,0.45)',
                color: accentColor,
              }
            : undefined
        }
        className={cn(
          'tactile-press inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium backdrop-blur-md transition-colors',
          following
            ? 'border-[var(--accent-ember)] bg-black/45 text-[var(--accent-ember)]'
            : 'border-white/15 bg-black/30 text-white hover:border-white/30 hover:bg-black/50',
          className,
        )}
      >
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Headphones className="h-3.5 w-3.5" />
        )}
        <span>{activeLabel}</span>
      </button>
    </InfoTooltip>
  );
}
