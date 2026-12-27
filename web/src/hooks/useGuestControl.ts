import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PartyApiError } from '@/lib/partyApi';
import { guestPositionMs, type GuestCommand, type PartyGuestApi } from '@/lib/partyGuest';
import type { PartyGuestRoom } from '@/types/party';

type GuestPlayer = PartyGuestRoom['player'];

/** How long the page shows what a guest asked for before it believes the host again. */
const BELIEVED_FOR_MS = 4_000;
const PROBLEM_SHOWN_MS = 4_000;
const SEEK_TOLERANCE_MS = 1_500;

/** The player as a guest sees it. A guess counts its position by the clock of this phone. */
export type ShownPlayer = GuestPlayer & { is_guess?: boolean };

/** What a guest just asked for, until the host reports that it happened. */
interface Guess {
  change: Partial<ShownPlayer>;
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

/** `was` is what the host had reported when the guest pressed the button. */
function guessOf(
  shown: ShownPlayer,
  was: GuestPlayer,
  command: GuestCommand,
  positionMs: number,
): Guess {
  const uri = shown.track?.uri;
  const askedAt = Date.now();
  /** From before the press, or about something else, such as another guest who came in. */
  const isOld = (reported: GuestPlayer) =>
    reported.position_timestamp_ms === was.position_timestamp_ms &&
    reported.position_ms === was.position_ms &&
    reported.is_paused === was.is_paused &&
    reported.is_playing === was.is_playing;
  const from = (position_ms: number): Partial<ShownPlayer> => ({
    position_ms,
    position_timestamp_ms: askedAt,
    is_guess: true,
  });
  switch (command) {
    case 'pause':
      return {
        change: { ...from(guestPositionMs(shown, askedAt)), is_paused: true },
        isTrue: (reported) => !isOld(reported) && (reported.is_paused || !reported.is_playing),
      };
    case 'resume':
      return {
        change: { ...from(guestPositionMs(shown, askedAt)), is_playing: true, is_paused: false },
        isTrue: (reported) => !isOld(reported) && reported.is_playing && !reported.is_paused,
      };
    case 'next':
      return { change: {}, isTrue: (reported) => reported.track?.uri !== uri };
    case 'previous':
    case 'seek': {
      // Previous leads to the start of this song, or to another one.
      const target = command === 'seek' ? positionMs : 0;
      return {
        change: from(target),
        isTrue: (reported) => {
          if (reported.track?.uri !== uri) return true;
          const past = reported.position_ms - target;
          const latest = Date.now() - askedAt + SEEK_TOLERANCE_MS;
          return !isOld(reported) && past > -SEEK_TOLERANCE_MS && past < latest;
        },
      };
    }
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
): { player: ShownPlayer | null; control: GuestControl } {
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
  const player = useMemo<ShownPlayer | null>(
    () => (reported && guess && !isSettled ? { ...reported, ...guess.change } : reported),
    [reported, guess, isSettled],
  );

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

  const latest = useRef({ player, reported });
  useEffect(() => {
    latest.current = { player, reported };
  });

  const act = useCallback(
    (command: GuestCommand, positionMs = 0) => {
      const { player: shown, reported: was } = latest.current;
      if (!shown?.track || !was) return;
      const mine = guessOf(shown, was, command, positionMs);
      setGuess(mine);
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
      next: () => {
        if (!isSkipping) act('next');
      },
      previous: () => act('previous'),
      seek: (positionMs) => act('seek', Math.round(positionMs)),
    },
  };
}
