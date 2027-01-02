import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LyricsView } from '@/components/LyricsView';
import { CoverBackdrop, type BackdropHandle } from '@/components/lyrics/CoverBackdrop';
import { LiveLyricsView, LiveRecordLyrics } from '@/components/lyrics/LiveLyrics';
import { MoodStage } from '@/components/lyrics/MoodStage';
import { RecordLyrics } from '@/components/lyrics/RecordLyrics';
import { useFitScale } from '@/components/settings/useFitScale';
import { SongCover } from '@/components/SongCover';
import { usePlayerState } from '@/headless';
import { useLyrics } from '@/hooks/useLyrics';
import { useMoodPart } from '@/hooks/useMoodStage';
import { useRecordFace } from '@/hooks/useRecordFace';
import { useCoverAccent } from '@/lib/extractColor';
import { useLyricsPrefs } from '@/lib/lyricsPrefs';
import type { AccountProfile } from '@/types/api';
import type { TrackLyrics, TrackMood } from '@/types/player';

/** The screen that is shown smaller. */
const SCREEN = { width: 1280, height: 800 };
const LINE_MS = 2_600;
const LINES = [
  'This line has been sung',
  'And this one too',
  'The one being sung is bright',
  'Here come the next words',
  'Make them as large as you like',
  'Or leave only the text',
  'Then we start again',
];
const EXAMPLE_MS = LINES.length * LINE_MS;
const EXAMPLE: TrackLyrics = {
  track_uri: 'example',
  sync_type: 'synced',
  cached: true,
  lines: LINES.map((text, index) => ({ start_time_ms: index * LINE_MS, text })),
};
const BEAT_MS = LINE_MS / 5;
const EXAMPLE_BEATS = Array.from({ length: EXAMPLE_MS / BEAT_MS }, (_, index) => index * BEAT_MS);
/** One drop, with the line that comes after the one in the middle. Until then the drums are gone. */
const EXAMPLE_DRUMS = EXAMPLE_BEATS.filter((at) => at < 2 * LINE_MS || at >= 4 * LINE_MS);
const EXAMPLE_MOOD: TrackMood = {
  track_uri: 'example',
  kind: 'dance',
  beats_ms: EXAMPLE_BEATS,
  kicks: EXAMPLE_DRUMS.map((at) => [at, 80]),
  snares: EXAMPLE_DRUMS.filter((at) => (at / BEAT_MS) % 2 === 1).map((at) => [at, 80]),
  notes: EXAMPLE_BEATS.map((at, index) => [at + BEAT_MS / 2, [0, 3, 7, 10, 7][index % 5], 70]),
  chords: LINES.map((_, index) => [index * LINE_MS, index % 4]),
  energy_step_ms: LINE_MS,
  energy: [80, 70, 45, 30, 100, 100, 95],
  wall: [],
  drops: [{ at_ms: 4 * LINE_MS, quiet_from_ms: 2 * LINE_MS, power: 80 }],
};
const noop = () => {};

/** The position in a song that does not exist, over and over. Pauses while the tab is hidden. */
function useExampleClock(isOn: boolean): number {
  const [positionMs, setPositionMs] = useState(2 * LINE_MS);
  useEffect(() => {
    if (!isOn) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer != null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      if (timer != null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stop();
          return;
        }
        setPositionMs((now) => (now + 250) % EXAMPLE_MS);
      }, 250);
    };
    start();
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
  }, [isOn]);
  return positionMs;
}

/**
 * The fullscreen player as it looks with the current settings, only smaller. With the words of the
 * song that plays, so that their timing can be set by ear; otherwise with an example.
 */
export function LyricsPreview({ profile }: { profile: AccountProfile | null }) {
  const player = usePlayerState();
  const { layout, look } = useLyricsPrefs();
  const { track } = player;
  const palette = useCoverAccent(track?.cover_url, track?.uri);
  const isPlaying = player.isPlaying && !player.isPaused;
  const { lyrics } = useLyrics(track, isPlaying);
  const isLive = isPlaying && lyrics?.sync_type === 'synced';
  const exampleMs = useExampleClock(!isLive);
  const face = useRecordFace(profile);
  const backdropRef = useRef<BackdropHandle>(null);
  const breathe = useCallback(() => backdropRef.current?.breathe(), []);

  const previewSong = useMemo(
    () => ({
      uri: track?.uri ?? '',
      name: track?.name ?? 'Your song',
      artists: track?.all_artists ?? '',
      coverUrl: track?.cover_url ?? null,
    }),
    [track?.uri, track?.name, track?.all_artists, track?.cover_url],
  );

  const baseView = {
    lyrics: isLive ? lyrics : EXAMPLE,
    loading: false,
    error: null,
    onRetry: noop,
    isActivelyPlaying: isLive,
    isBuffering: player.isBuffering,
    canSeek: false,
    onSeek: noop,
    onLine: breathe,
  };

  const [frameRef, scale] = useFitScale(SCREEN.width);

  return (
    <div className="grid place-items-center px-5 pb-6 sm:px-8 lg:px-10 lg:pb-[var(--settings-bar)]">
      <div
        ref={frameRef}
        inert
        aria-hidden="true"
        className="relative w-full max-w-[860px] overflow-hidden rounded-[14px] bg-[var(--bg-canvas)] shadow-[0_0_0_1px_var(--hairline-strong)]"
        style={{ aspectRatio: `${SCREEN.width} / ${SCREEN.height}` }}
      >
        <MoodStage
          example={isLive ? undefined : { mood: EXAMPLE_MOOD, positionMs: exampleMs }}
          layoutKey={scale}
        >
          <div
            className="absolute top-0 left-0 flex origin-top-left items-center"
            style={{ ...SCREEN, transform: `scale(${scale})` }}
          >
            <CoverBackdrop
              ref={backdropRef}
              songUri={track?.uri}
              coverUrl={track?.cover_url}
              palette={palette}
              isMoving
            />
            {look === 'record' &&
              (isLive ? (
                <LiveRecordLyrics
                  {...baseView}
                  song={previewSong}
                  face={face}
                  color={palette.accent}
                  isTextOnly={layout === 'text'}
                />
              ) : (
                <RecordLyrics
                  {...baseView}
                  positionMs={exampleMs}
                  song={previewSong}
                  face={face}
                  progress={exampleMs / EXAMPLE_MS}
                  color={palette.accent}
                  isTextOnly={layout === 'text'}
                />
              ))}
            {look === 'lines' && layout === 'cover' && (
              <div className="relative ml-20 w-[368px] shrink-0">
                <PreviewCover uri={track?.uri} src={track?.cover_url} />
                {track && (
                  <>
                    <p className="relative mt-6 line-clamp-2 text-3xl leading-tight font-bold tracking-tight text-white">
                      {track.name}
                    </p>
                    <p className="mt-1.5 truncate text-lg text-white/70">{track.all_artists}</p>
                  </>
                )}
              </div>
            )}
            {look === 'lines' && (
              <div className="relative h-full min-w-0 flex-1 px-14">
                {isLive ? (
                  <LiveLyricsView {...baseView} room={layout === 'cover' ? 'beside' : 'screen'} />
                ) : (
                  <LyricsView
                    {...baseView}
                    positionMs={exampleMs}
                    room={layout === 'cover' ? 'beside' : 'screen'}
                  />
                )}
              </div>
            )}
          </div>
        </MoodStage>
      </div>
    </div>
  );
}

/** On its own, because only what is inside the stage can be moved by the song. */
function PreviewCover({ uri, src }: { uri?: string; src?: string | null }) {
  return (
    <div ref={useMoodPart('cover')}>
      <SongCover
        uri={uri}
        src={src}
        alt=""
        className="rounded-[4px] shadow-[0_24px_70px_rgba(0,0,0,0.45)]"
      />
    </div>
  );
}
