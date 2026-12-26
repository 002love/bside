import { useSyncExternalStore } from 'react';
import { problemText } from '@/components/library/words';
import { libraryErrorOf } from '@/lib/libraryApi';
import { ResourceError } from '@/lib/resourceCache';

/** One line at the bottom of the window about something the reader changed. */
export interface Notice {
  /** Goes up with each one, so that the same words twice are two notices. */
  id: number;
  text: string;
  isProblem: boolean;
}

let shown: Notice | null = null;
let lastId = 0;
const listeners = new Set<() => void>();

function show(notice: Notice | null): void {
  shown = notice;
  for (const listener of [...listeners]) listener();
}

/** Why a change did not work, in plain words. */
export function changeProblem(err: unknown): string {
  if (!(err instanceof ResourceError)) return 'bside did not answer. This may not have worked.';
  const error = libraryErrorOf(err);
  switch (error) {
    case 'invalid_input':
      return err.detail ? `${err.detail}.` : 'That does not work.';
    case 'not_found':
      return 'Spotify no longer has this.';
    case 'not_allowed':
      return 'Spotify does not let you change this.';
    case 'busy':
      return 'Spotify asks for a moment. Try again soon.';
    case 'unauthenticated':
      return 'Sign in to Spotify to change this.';
    case 'spotify_failed':
      return 'Spotify did not answer. This may not have worked.';
    default:
      return problemText(error, 'playlist');
  }
}

/** Says something the page does not show by itself. */
export const tell = (text: string): void => show({ id: (lastId += 1), text, isProblem: false });

/** The same about something that did not work. */
export const tellTrouble = (text: string): void =>
  show({ id: (lastId += 1), text, isProblem: true });

/** Says why a change did not work. For the end of every change: `.catch(tellProblem)`. */
export const tellProblem = (err: unknown): void => tellTrouble(changeProblem(err));

/** Takes the notice away. With an `id` only if it is still that one. */
export function hideNotice(id?: number): void {
  if (shown && (id === undefined || shown.id === id)) show(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useNotice = (): Notice | null => useSyncExternalStore(subscribe, () => shown);
