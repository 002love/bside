import { useCallback, useEffect, useRef, useState } from 'react';
import { PartyApiError } from '@/lib/partyApi';
import { guestPositionMs, type GuestCommand, type PartyGuestApi } from '@/lib/partyGuest';
import type { PartyGuestRoom } from '@/types/party';

type GuestPlayer = PartyGuestRoom['player'];

/** How long the page shows what a guest asked for before it believes the host again. */
const BELIEVED_FOR_MS = 4_000;
const PROBLEM_SHOWN_MS = 4_000;
const SEEK_TOLERANCE_MS = 1_500;

/** What a guest just asked for, until the host reports that it happened. */
interface Guess {
  change: Partial<GuestPlayer>;
  isTrue: (reported: GuestPlayer) => boolean;
}

export interface GuestControl {
  /** Whether the host lets guests do this at all. */
  isAllowed: boolean;
  isPlaying: boolean;
  /** Waiting for another song. */
  isSkipping: boolean;
  problem: string | null;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (positionMs: number) => void;
}

/**
 * The positions have no time: the host's clock is not the one of this phone. So the song stands
 * still until the host's report.
 */
function guessOf(player: GuestPlayer, command: GuestCommand, positionMs: number): Guess {
  const uri = player.track?.uri;
  switch (command) {
    case 'pause':
      return {
        change: { is_paused: true, position_ms: guestPositionMs(player, Date.now()) },
        isTrue: (reported) => reported.is_paused || !reported.is_playing,
      };
    case 'resume':
      return {
        change: { is_playing: true, is_paused: false, position_timestamp_ms: 0 },
        isTrue: (reported) => reported.is_playing && !reported.is_paused,
      };
    case 'seek':
      return {
        change: { position_ms: positionMs, position_timestamp_ms: 0 },
        isTrue: (reported) => {
          if (reported.track?.uri !== uri) return true;
          if (reported.position_timestamp_ms === player.position_timestamp_ms) return false;
          const past = reported.position_ms - positionMs;
          return past > -SEEK_TOLERANCE_MS && past < BELIEVED_FOR_MS + SEEK_TOLERANCE_MS;
        },
      };
    default:
      return { change: {}, isTrue: (reported) => reported.track?.uri !== uri };
  }
}

/**
 * The buttons of the music for guests, and the player as they left it: a button that only moves
 * once the host's Spotify has answered feels broken, and gets pressed again.
 */
export function useGuestControl(
  api: PartyGuestApi,
  room: PartyGuestRoom | null,
  isAway: boolean,
): { player: GuestPlayer | null; control: GuestControl } {
  const reported = room?.player ?? null;
  const [guess, setGuess] = useState<Guess | null>(null);
  const [isSkipping, setIsSkipping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const isAllowed = Boolean(
    room?.guests_control &&
    !room.jam &&
    !room.you?.blocked &&
    room.status !== 'paused' &&
    reported?.track &&
    !isAway,
  );

  // It has happened, so from now on the host's word counts, also when somebody else presses.
  const isSettled = guess !== null && (!reported || guess.isTrue(reported));
  if (isSettled) {
    setGuess(null);
    setIsSkipping(false);
  }
  const player = reported && guess && !isSettled ? { ...reported, ...guess.change } : reported;

  useEffect(() => {
    if (!guess) return;
    const timer = window.setTimeout(() => {
      setGuess(null);
      setIsSkipping(false);
    }, BELIEVED_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [guess]);
  useEffect(() => {
    if (!problem) return;
    const timer = window.setTimeout(() => setProblem(null), PROBLEM_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [problem]);

  const playerRef = useRef(player);
  useEffect(() => {
    playerRef.current = player;
  });

  const act = useCallback(
    (command: GuestCommand, positionMs = 0) => {
      const shown = playerRef.current;
      if (!shown?.track) return;
      const mine = guessOf(shown, command, positionMs);
      // Back to the start of the same song is no other song, so there is nothing to wait for.
      if (command !== 'previous') setGuess(mine);
      setIsSkipping(command === 'next');
      setProblem(null);
      api.control(command, shown.track.uri, positionMs).catch((err: unknown) => {
        setGuess((current) => (current === mine ? null : current));
        setIsSkipping(false);
        setProblem(err instanceof PartyApiError ? err.message : 'That didn’t work. Try again.');
      });
    },
    [api],
  );

  const isPlaying = Boolean(player?.is_playing && !player.is_paused);
  return {
    player,
    control: {
      isAllowed,
      isPlaying,
      isSkipping,
      problem,
      toggle: () => act(isPlaying ? 'pause' : 'resume'),
      next: () => act('next'),
      previous: () => act('previous'),
      seek: (positionMs) => act('seek', Math.round(positionMs)),
    },
  };
}
