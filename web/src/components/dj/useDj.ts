import { useEffect, useMemo, useRef, useState } from 'react';
import { changeProblem, tellTrouble } from '@/components/library/edit/notice';
import { useAnswer, type Answer } from '@/components/library/useAnswer';
import { useIsPlaying, useThingStatus } from '@/components/library/usePlay';
import { usePlayerCommands, usePlayerSelector } from '@/hooks/usePlayerSelector';
import { listenToServer } from '@/lib/appStream';
import {
  askDj,
  clearDjTalk,
  DJ_IDEAS_URL,
  DJ_URL,
  isDjIdeas,
  isDjTalk,
  jumpDj,
  putStreamedTalk,
} from '@/lib/djApi';
import { cachedResource, loadResource, ResourceError, touchResources } from '@/lib/resourceCache';
import type { DjMood, DjTalk, DjTurn } from '@/types/dj';
import { DJ_URI, type LibraryErrorCode } from '@/types/library';

export const DJ_UNAVAILABLE_MESSAGE = "Spotify DJ isn't available in your country yet.";

/** Whether an error from the DJ API means Spotify DJ is unavailable in this region or account. */
export function isDjUnavailableError(error: LibraryErrorCode | null): boolean {
  return error === 'dj_unavailable' || error === 'not_allowed';
}

export const useDjTalk = (): Answer<DjTalk> => useAnswer(DJ_URL, isDjTalk);

/** Why the DJ could not be asked. The server says it in a sentence without its end. */
export function askProblem(err: unknown): string {
  if (!(err instanceof ResourceError)) return 'bside did not answer. Try again.';
  if (err.code === 'unauthenticated') return 'Sign in to Spotify to talk to the DJ.';
  if (err.code === 'dj_unavailable') return DJ_UNAVAILABLE_MESSAGE;
  if (err.code === 'not_allowed' && !err.detail) return DJ_UNAVAILABLE_MESSAGE;
  return err.detail ? `${err.detail.replace(/\.$/, '')}.` : changeProblem(err);
}

const tellAskProblem = (err: unknown): void => tellTrouble(askProblem(err));

/** Asks the DJ from anywhere. What goes wrong right away shows in the line above the player. */
export function tellDj(words: string, moodId: string | null = null): void {
  askDj(words, moodId).catch(tellAskProblem);
}

/** Clears the talk. What goes wrong right away shows in the line above the player. */
export function clearTalk(): void {
  clearDjTalk().catch(tellAskProblem);
}

/** Switches the DJ to a different vibe, or starts it if it is not on. */
export async function rerouteDj(): Promise<void> {
  try {
    await jumpDj();
  } catch (err) {
    tellAskProblem(err);
  }
}

/**
 * Keeps the talk up to date for the whole app. Once, near its root. Whoever is on another page than
 * that of the DJ hears there why there is no answer.
 */
export function useDjNews(isConnected: boolean, isOnPage: boolean): void {
  const isShown = useRef(isOnPage);
  useEffect(() => {
    isShown.current = isOnPage;
  }, [isOnPage]);
  useEffect(
    () =>
      listenToServer({
        on: {
          dj: (data) => {
            const next: unknown = JSON.parse(data);
            if (!isDjTalk(next)) return;
            const last = next.turns.at(-1);
            const before = cachedResource(DJ_URL, isDjTalk)?.turns.at(-1);
            putStreamedTalk(next);
            const isNew = last?.id === before?.id && before?.is_waiting;
            if (last?.problem && isNew && !isShown.current) tellTrouble(last.problem);
          },
        },
      }),
    [],
  );
  useEffect(() => {
    if (isConnected) touchResources(DJ_URL);
  }, [isConnected]);
}

/** The mood a request came from, or the one that says the same. */
export const moodOfTurn = (turn: DjTurn, moods: readonly DjMood[]): DjMood | null =>
  moods.find((mood) => mood.id === turn.mood_id) ??
  (turn.asked !== null
    ? moods.find((mood) => turn.mood_id === null && mood.words === turn.asked)
    : undefined) ??
  null;

export interface OnAir {
  /** The turn the player goes through, or waits for. Null if the DJ picks by itself. */
  turn: DjTurn | null;
  mood: DjMood | null;
}

const NOTHING: OnAir = { turn: null, mood: null };

/** What of the talk is on: the last answer, until the DJ is through with it. */
export function onAir(talk: DjTalk | null, isDjOn: boolean, songUri: string | null): OnAir {
  const turn = talk?.turns.at(-1);
  if (!talk || !turn) return NOTHING;
  const isOn = turn.is_waiting || (isDjOn && turn.songs.some((song) => song.uri === songUri));
  return isOn ? { turn, mood: moodOfTurn(turn, talk.moods) } : NOTHING;
}

export interface MoodPlay extends OnAir {
  /** Music comes from the player right now. */
  isPlaying: boolean;
  /** Asks the DJ for it. Pauses and goes on if it is on already. */
  playMood: (mood: DjMood) => void;
}

/**
 * What is on and how to play moods, for places that are not about the player: a change of song or a
 * pause draws them again only if another mood is on then.
 */
export function useMoodActions(talk: DjTalk | null): Omit<MoodPlay, 'isPlaying'> {
  const isDjOn = useThingStatus(DJ_URI) !== 'none';
  const { togglePlay } = usePlayerCommands();
  // One song of the turn says as much as any other.
  const songs = talk?.turns.at(-1)?.songs;
  const songUri = usePlayerSelector(({ trackUri }) =>
    songs?.some((song) => song.uri === trackUri) ? songs[0].uri : null,
  );
  const { turn, mood: moodOn } = useMemo(
    () => onAir(talk, isDjOn, songUri),
    [talk, isDjOn, songUri],
  );
  return useMemo(
    () => ({
      turn,
      mood: moodOn,
      playMood: (mood) => {
        if (mood.id !== moodOn?.id) tellDj(mood.words, mood.id);
        else if (!turn?.is_waiting) void togglePlay();
      },
    }),
    [turn, moodOn, togglePlay],
  );
}

/** Playing moods from any place that shows them. */
export function useMoodPlay(talk: DjTalk | null): MoodPlay {
  const actions = useMoodActions(talk);
  const isPlaying = useIsPlaying();
  return useMemo(() => ({ ...actions, isPlaying }), [actions, isPlaying]);
}

/** Spotify makes new ones every day, not every time somebody looks. */
const IDEAS_LAST_MS = 30 * 60_000;

/** What Spotify suggests to ask for. */
export function useDjIdeas(): readonly string[] {
  const [ideas, setIdeas] = useState(() => cachedResource(DJ_IDEAS_URL, isDjIdeas)?.ideas ?? []);
  useEffect(() => {
    const asked = new AbortController();
    loadResource(DJ_IDEAS_URL, isDjIdeas, asked.signal, { staleTimeMs: IDEAS_LAST_MS }).then(
      (answer) => setIdeas(answer.ideas),
      // Nobody misses them.
      () => {},
    );
    return () => asked.abort();
  }, []);
  return ideas;
}
