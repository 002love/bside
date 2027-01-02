import { createContext, use, useContext } from 'react';
import { jamButtons } from '@/lib/jamApi';
import type { JamState } from '@/types/jam';

/** What a running Jam changes about playing something. */
export interface JamPlayback {
  trackUri: string | null;
  /** What the host plays from. Only for members: the host goes by the own player. */
  contextUri: string | null;
  /** Whether playback can be switched to another song, album or playlist. */
  canControl: boolean;
  isMember: boolean;
}

export const JamStateContext = createContext<JamState | null>(null);

/** Given by `JamStateProvider`. `undefined` where there is only the state itself. */
export const JamPlaybackContext = createContext<JamPlayback | null | undefined>(undefined);

/** Active Jam state when rendered inside the app shell, or `null` otherwise. */
export function useOptionalJamState(): JamState | null {
  return useContext(JamStateContext);
}

export function jamPlaybackOf(jam: JamState | null): JamPlayback | null {
  if (!jam || !jamButtons(jam).areForEveryone) return null;
  const isMember = jam.role === 'member';
  return {
    trackUri: jam.track?.uri ?? null,
    contextUri: isMember ? (jam.context?.uri ?? null) : null,
    canControl: jam.can_control,
    isMember,
  };
}

/**
 * The Jam, as far as playing goes, or `null` without one that is for everybody. Changes with the
 * song and the rights, and not with every position and person as the whole state does.
 */
export function useJamPlayback(): JamPlayback | null {
  const given = useContext(JamPlaybackContext);
  return given === undefined ? jamPlaybackOf(use(JamStateContext)) : given;
}
