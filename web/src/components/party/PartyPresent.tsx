import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { X } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { CoverArt } from '@/components/CoverArt';
import { PixelEq } from '@/components/PixelEq';
import { QrCode } from '@/components/QrCode';
import { GuestAvatar } from '@/components/party/GuestAvatar';
import { AmbientArtGlow, EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { SPACE_PLAYS } from '@/hooks/useSpaceKey';
import type { AccentPalette } from '@/lib/extractColor';
import { tintedPaper } from '@/lib/tintedPaper';

export interface PartyPresentProps {
  open: boolean;
  onClose: () => void;
  url: string;
  roomName: string;
  palette: AccentPalette;
  track: { name: string; artists: string; coverUrl?: string | null } | null;
  isPlaying: boolean;
  isPaused: boolean;
  latest: { guestName: string; trackName: string } | null;
}

/**
 * Full-screen QR for a TV or a laptop propped up at the party: the code, the room name and how to
 * join, readable from across the room. Esc or the close button returns to the dashboard.
 */
export function PartyPresent(props: PartyPresentProps) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <MotionConfig reducedMotion="user">
      <AnimatePresence>{props.open && <PresentSurface {...props} />}</AnimatePresence>
    </MotionConfig>,
    document.body,
  );
}

function PresentSurface({
  onClose,
  url,
  roomName,
  palette,
  track,
  isPlaying,
  isPaused,
  latest,
}: PartyPresentProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    surfaceRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [onClose]);

  const shortUrl = url.replace(/^https?:\/\//, '');

  return (
    <motion.div
      ref={surfaceRef}
      tabIndex={-1}
      {...{ [SPACE_PLAYS]: '' }}
      role="dialog"
      aria-modal="true"
      aria-label={`Join ${roomName}`}
      initial={{ opacity: 0 }}
      animate={{
        opacity: 1,
        transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
      }}
      exit={{
        opacity: 0,
        transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
      }}
      className="edge-x edge-b fixed inset-0 z-[90] flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-white outline-none"
    >
      <AmbientArtGlow palette={palette} intensity="vivid" />

      <div className="relative z-10 flex items-center justify-between px-6 pt-5 sm:px-10 sm:pt-7">
        <div className="flex items-center gap-2.5 text-[15px] font-semibold text-white/85">
          <BrandMark size={22} animated={isPlaying} />
          <span>bside</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="tactile-press inline-flex h-10 cursor-pointer items-center gap-2 rounded-[10px] px-3 text-[13px] font-medium text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
        >
          <span className="hidden sm:inline">Esc</span>
          <X className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">Close</span>
        </button>
      </div>

      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center gap-8 px-6 text-center sm:px-10 lg:flex-row lg:gap-[6vw] lg:text-left">
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 8 }}
          animate={{
            opacity: 1,
            scale: 1,
            y: 0,
            transition: { duration: MOTION_DURATION.sheetEnter, ease: EASE_SMOOTH_OUT },
          }}
          className="shrink-0 rounded-[28px] shadow-[0_40px_120px_-30px_rgba(0,0,0,0.9)]"
          style={{ width: 'min(58vh, 80vw, 560px)' }}
        >
          <QrCode
            value={url}
            size={560}
            paper={tintedPaper('var(--accent-ember)')}
            className="h-auto w-full"
            label={`QR code to join ${roomName}`}
          />
        </motion.div>

        <div className="min-w-0 max-w-[36rem]">
          <h1 className="font-display text-[clamp(36px,5.4vw,84px)] leading-[1] font-bold tracking-[-0.045em] text-balance text-white">
            {roomName}
          </h1>
          <p className="mt-5 text-[clamp(18px,1.8vw,28px)] leading-snug text-white/85">
            {isPaused
              ? 'Requests are paused for a moment.'
              : 'Scan with your phone camera and add a song to the queue.'}
          </p>
          <p className="mt-2 text-[clamp(14px,1.2vw,18px)] text-[var(--ink-secondary)]">
            No app or Spotify account needed.
          </p>
          <p className="mt-8 text-[clamp(13px,1.05vw,16px)] text-[var(--ink-secondary)]">
            Or open{' '}
            <span className="font-mono break-all text-white/90">{shortUrl}</span>
          </p>
        </div>
      </div>

      {(track || latest) && (
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-x-10 gap-y-3 px-6 pb-6 sm:px-10 sm:pb-8">
          {track ? (
            <div className="flex min-w-0 items-center gap-3.5">
              <CoverArt src={track.coverUrl} alt={track.name} size="md" disableCrossfade />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[15px] font-semibold text-white">
                    {track.name}
                  </span>
                  {isPlaying && (
                    <PixelEq active color={palette.accent} className="h-3 shrink-0" />
                  )}
                </div>
                <div className="truncate text-[13.5px] text-[var(--ink-secondary)]">
                  {track.artists}
                </div>
              </div>
            </div>
          ) : (
            <span />
          )}
          {latest && (
            <div className="flex min-w-0 items-center gap-3">
              {/* A new one hops in, so that the room sees who it was. */}
              <motion.div
                key={latest.guestName}
                initial={{ scale: 0.6, rotate: -8 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ type: 'spring', stiffness: 420, damping: 15 }}
              >
                <GuestAvatar name={latest.guestName} blinks className="size-14" />
              </motion.div>
              <p className="min-w-0 truncate text-[18px] text-[var(--ink-secondary)]">
                <span className="font-medium text-white">{latest.guestName}</span> added{' '}
                <span className="text-white/90">{latest.trackName}</span>
              </p>
            </div>
          )}
        </div>
      )}
    </motion.div>
  );
}
