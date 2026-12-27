import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { InfoTooltip } from '@/components/InfoTooltip';
import { LyricsView } from '@/components/LyricsView';
import { CoverBackdrop, type BackdropHandle } from '@/components/lyrics/CoverBackdrop';
import { LyricsOptionsPopover } from '@/components/lyrics/LyricsOptionsPopover';
import { MoodStage } from '@/components/lyrics/MoodStage';
import { RecordLyrics } from '@/components/lyrics/RecordLyrics';
import { CloseIcon, TextSizeIcon } from '@/components/playerIcons';
import {
  computeInterpolatedPositionMs,
  usePlayerClockSnapshot,
  usePlayerState,
} from '@/headless';
import { useLyrics } from '@/hooks/useLyrics';
import { useRecordFace } from '@/hooks/useRecordFace';
import { useWakeLock } from '@/hooks/useWakeLock';
import { useCoverAccent } from '@/lib/extractColor';
import { stepSize, getLyricsPrefs, updateLyricsPrefs, useLyricsPrefs } from '@/lib/lyricsPrefs';
import { isTypingTarget, textSizeStep } from '@/lib/nowPlaying';
import { FOCUS_RING } from '@/lib/playerBarLayout';
import { cn } from '@/lib/utils';
import type { AccountProfile, AvatarMap } from '@/types/api';

/** The lyrics in the window, over whatever page is open and above the player bar. */
export function LyricsPage(props: ComponentProps<typeof LyricsPageView>) {
  return (
    <MoodStage paused={props.isCovered}>
      <LyricsPageView {...props} />
    </MoodStage>
  );
}

function LyricsPageView({
  onClose,
  profile,
  avatarMap,
  isCovered = false,
  fadesIn = true,
  canMove,
}: {
  onClose: () => void;
  /** You and your friends, for the label of the record. */
  profile: AccountProfile | null;
  avatarMap: AvatarMap;
  /** The fullscreen player is over it, and the keys are for that one. */
  isCovered?: boolean;
  /** False when it was there all along, only behind the fullscreen player. */
  fadesIn?: boolean;
  /** False for those who may not seek in a Jam. */
  canMove: boolean;
}) {
  const player = usePlayerState();
  const clockSnapshot = usePlayerClockSnapshot();
  const { track, seek } = player;
  const { look } = useLyricsPrefs();
  const face = useRecordFace(profile, avatarMap);
  const [isFadingIn] = useState(fadesIn);
  const palette = useCoverAccent(track?.cover_url, track?.uri || track?.name);
  const { lyrics, loading, error, retry } = useLyrics(track, true, player.queueNext[0]);
  const isActivelyPlaying = player.isPlaying && !player.isPaused;
  useWakeLock(isActivelyPlaying);
  const anchorKey = `${look}:${lyrics?.track_uri ?? ''}`;
  const positionMs = useMemo(
    () => (anchorKey ? computeInterpolatedPositionMs(clockSnapshot) : 0),
    [clockSnapshot, anchorKey],
  );
  const clockAnchor = clockSnapshot
    ? `${clockSnapshot.position_ms}:${clockSnapshot.position_timestamp_ms > 0 ? clockSnapshot.position_timestamp_ms : clockSnapshot.updated_at_ms}`
    : '';

  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsRef = useRef<HTMLButtonElement>(null);
  const handleSeek = useCallback((ms: number) => void seek(ms), [seek]);
  const backdropRef = useRef<BackdropHandle>(null);
  const breathe = useCallback(() => backdropRef.current?.breathe(), []);

  useEffect(() => {
    if (isCovered) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target) || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        // An open popover or dialog takes this Esc for itself.
        if (!document.querySelector('.bside-popover, [role="dialog"]')) onClose();
        return;
      }
      const step = textSizeStep(event);
      if (!step) return;
      event.preventDefault();
      updateLyricsPrefs({ size: stepSize(getLyricsPrefs().size, step) });
    };
    // In the capture phase the popover is still there when its own Esc is pressed.
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose, isCovered]);

  const view = {
    lyrics,
    loading,
    error,
    onRetry: retry,
    positionMs,
    clockAnchor,
    durationMs: player.durationMs,
    isActivelyPlaying,
    isBuffering: player.isBuffering,
    canSeek: canMove && player.durationMs > 0 && player.restrictions.can_seek,
    onSeek: handleSeek,
    onLine: breathe,
  };

  return (
    <section
      aria-label="Lyrics"
      inert={isCovered}
      className={cn(
        'lyrics-page absolute inset-0 z-20 overflow-hidden bg-[var(--bg-canvas)] text-white select-none',
        isFadingIn && 'animate-[bsideFadeIn_180ms_ease-out]',
      )}
    >
      <CoverBackdrop
        ref={backdropRef}
        songUri={track?.uri}
        coverUrl={track?.cover_url}
        palette={palette}
        isMoving={isActivelyPlaying}
      />
      {track && look === 'record' && (
        <RecordLyrics
          {...view}
          song={{
            uri: track.uri,
            name: track.name,
            artists: track.all_artists,
            coverUrl: track.cover_url,
          }}
          face={face}
          color={palette.accent}
        />
      )}
      <div className={cn('relative h-full px-4 sm:px-8 lg:px-12', track && look === 'record' && 'hidden')}>
        {track ? (
          look === 'lines' && <LyricsView {...view} room="page" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-2xl font-bold tracking-tight">Nothing playing</p>
            <p className="mt-2 text-[15px] text-white/60">
              The words show up here once a song starts.
            </p>
          </div>
        )}
      </div>
      <div className="absolute top-3 right-3 flex items-center gap-0.5 sm:right-5">
        <InfoTooltip content="Text" side="bottom">
          <button
            ref={optionsRef}
            type="button"
            onClick={() => setOptionsOpen((open) => !open)}
            aria-label="How lyrics look"
            aria-expanded={optionsOpen}
            className={buttonClass(optionsOpen)}
          >
            <TextSizeIcon />
          </button>
        </InfoTooltip>
        <InfoTooltip content="Close lyrics (L)" side="bottom">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lyrics"
            className={buttonClass(false)}
          >
            <CloseIcon />
          </button>
        </InfoTooltip>
      </div>
      <LyricsOptionsPopover
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        anchorRef={optionsRef}
      />
    </section>
  );
}

function buttonClass(isOpen: boolean): string {
  return cn(
    'tactile-press-icon inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[9px]',
    isOpen ? 'text-white' : 'text-white/60 hover:text-white',
    FOCUS_RING,
  );
}
