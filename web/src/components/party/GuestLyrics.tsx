import { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ALargeSmall, ChevronDown } from 'lucide-react';
import { MotionConfig } from 'motion/react';
import { CoverArt } from '@/components/CoverArt';
import { LyricsView } from '@/components/LyricsView';
import { LyricsIcon } from '@/components/playerIcons';
import { ROOM_BUTTON } from '@/components/room/buttons';
import { GuestProgress, GuestTransport } from '@/components/party/GuestPlayer';
import { SettingsStepper } from '@/components/settings/primitives';
import type { GuestControl } from '@/hooks/useGuestControl';
import { useLiveClock } from '@/hooks/useLiveFeed';
import { LYRICS_SIZES, stepSize, updateLyricsPrefs, useLyricsPrefs } from '@/lib/lyricsPrefs';
import { PartyApiError } from '@/lib/partyApi';
import { guestPositionMs, type PartyGuestApi } from '@/lib/partyGuest';
import { cn } from '@/lib/utils';
import type { PartyGuestRoom } from '@/types/party';
import type { TrackLyrics } from '@/types/player';

type GuestPlayer = PartyGuestRoom['player'];

const HEADER_BUTTON =
  'tactile-press-icon inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-white/10';

export function GuestLyrics({
  api,
  player,
  control,
  field,
  awayReason,
}: {
  api: PartyGuestApi;
  player: GuestPlayer;
  control: GuestControl;
  field: string;
  awayReason: string | null;
}) {
  const { track } = player;
  const [attempt, setAttempt] = useState(0);
  const [sizing, setSizing] = useState(false);
  const { size } = useLyricsPrefs();
  return (
    <Dialog.Root onOpenChange={() => setSizing(false)}>
      {track && !awayReason && (
        <Dialog.Trigger className={cn(ROOM_BUTTON, 'h-[52px] px-4 text-[16px]')}>
          <LyricsIcon />
          Lyrics
        </Dialog.Trigger>
      )}
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          className="animate-sheet-in edge-x edge-b fixed inset-0 z-50 flex h-dvh flex-col overflow-hidden text-white outline-none transition-colors duration-500 motion-reduce:transition-none"
          style={{ backgroundColor: field }}
        >
          <Dialog.Title className="sr-only">Lyrics</Dialog.Title>
          <div className="relative z-10 mx-auto flex w-full max-w-3xl shrink-0 items-center gap-3 px-5 pt-[max(16px,env(safe-area-inset-top))] pb-3 sm:px-7 short:py-2">
            {track && (
              <CoverArt src={track.cover_url} alt="" size="md" className="size-11 rounded-[5px]" />
            )}
            <div className="min-w-0 flex-1" aria-live="polite">
              <p className="truncate text-[16px] font-semibold">
                {track?.name ?? 'Nothing playing yet'}
              </p>
              <p className="truncate text-[14px] text-white/75">{track?.all_artists}</p>
            </div>
            {/* Sideways every line counts, so the buttons go up here. */}
            {control.isAllowed && (
              <GuestTransport control={control} size="row" className="hidden short:flex" />
            )}
            <div className="-mr-2 flex shrink-0">
              <button
                type="button"
                aria-label="Text size"
                aria-expanded={sizing}
                onClick={() => setSizing((open) => !open)}
                className={cn(HEADER_BUTTON, sizing && 'bg-white/15')}
              >
                <ALargeSmall className="size-6" />
              </button>
              <Dialog.Close aria-label="Back to queue" className={HEADER_BUTTON}>
                <ChevronDown className="size-7" />
              </Dialog.Close>
            </div>
            {/* Over the words, so that opening it does not move them. */}
            {sizing && (
              <div className="absolute top-full right-3 rounded-full bg-black/60 p-1.5 sm:right-5">
                <SettingsStepper
                  value={`${Math.round(size * 100)}%`}
                  onDecrement={() => updateLyricsPrefs({ size: stepSize(size, -1) })}
                  onIncrement={() => updateLyricsPrefs({ size: stepSize(size, 1) })}
                  canDecrement={size > LYRICS_SIZES[0]}
                  canIncrement={size < LYRICS_SIZES[LYRICS_SIZES.length - 1]}
                  decrementLabel="Smaller text"
                  incrementLabel="Larger text"
                />
              </div>
            )}
          </div>
          <div
            className="mx-auto min-h-0 w-full max-w-3xl flex-1 px-3 pb-3 [overflow-wrap:anywhere]"
            onPointerDown={() => setSizing(false)}
          >
            {awayReason || !track ? (
              <p role="status" className="grid h-full place-items-center px-6 text-center text-lg">
                {awayReason ?? 'Waiting for the next song…'}
              </p>
            ) : (
              <MotionConfig reducedMotion="user">
                <SongWords
                  key={`${track.uri}-${attempt}`}
                  api={api}
                  uri={track.uri}
                  player={player}
                  onRetry={() => setAttempt((n) => n + 1)}
                />
              </MotionConfig>
            )}
          </div>
          {control.problem && (
            <p role="status" className="px-5 pb-2 text-center text-[14px] font-medium">
              {control.problem}
            </p>
          )}
          {control.isAllowed && (
            <div className="mx-auto w-full max-w-3xl shrink-0 px-5 pb-3 sm:px-7 short:hidden">
              <GuestProgress player={player} accent="white" onSeek={control.seek} onColor />
              <GuestTransport control={control} />
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Where the song is by the clock of the party, which is `ahead` of this phone, and when that was. */
const reportOf = (player: GuestPlayer, ahead: number) => ({
  positionMs: guestPositionMs(player, Date.now() + ahead),
  positionAt: performance.now(),
});

// Only mounted while the guest is reading. A new song discards the old text and cancels its request.
function SongWords({
  api,
  uri,
  player,
  onRetry,
}: {
  api: PartyGuestApi;
  uri: string;
  player: GuestPlayer;
  onRetry: () => void;
}) {
  const [result, setResult] = useState<{
    lyrics: TrackLyrics;
    ahead: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = player.is_playing && !player.is_paused && !player.is_buffering;
  const ahead = result?.ahead ?? 0;
  // Every second anew: the other clock can stand still while the phone is locked.
  const now = useLiveClock(running);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const position = useMemo(() => reportOf(player, ahead), [player, ahead, now]);

  useEffect(() => {
    const controller = new AbortController();
    let again: number | undefined;
    const ask = (triesLeft: number) => {
      void api
        .lyrics(controller.signal)
        .then(({ lyrics, now_ms }) => {
          if (controller.signal.aborted) return;
          if (lyrics.track_uri !== uri) {
            setError('The song changed. Try again in a moment.');
            return;
          }
          // The lookup itself can take seconds. Compare clocks only when the reply is ready.
          setResult({ lyrics, ahead: now_ms - Date.now() });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          // The relay or the host can be too busy for a moment, with everybody asking at once
          // when the song changes. That is no reason to tell the guest about it.
          if (err instanceof PartyApiError && err.code === 'rate_limited' && triesLeft > 0) {
            const wait = (err.retryAfterSecs ?? 2) * 1000 + Math.random() * 2000;
            again = window.setTimeout(() => ask(triesLeft - 1), wait);
            return;
          }
          setError('The party couldn’t send the lyrics. Please try again.');
        });
    };
    ask(4);
    return () => {
      controller.abort();
      window.clearTimeout(again);
    };
  }, [api, uri]);

  return (
    <LyricsView
      room="phone"
      lyrics={result?.lyrics ?? null}
      loading={!result && !error}
      error={error}
      onRetry={onRetry}
      {...position}
      durationMs={player.duration_ms || player.track?.duration_ms}
      isActivelyPlaying={running}
      isBuffering={player.is_buffering}
      canSeek={false}
      onSeek={() => {}}
    />
  );
}
