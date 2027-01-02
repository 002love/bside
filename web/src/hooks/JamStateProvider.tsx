import { useMemo, type ReactNode } from 'react';
import { JamPlaybackContext, jamPlaybackOf, JamStateContext } from '@/hooks/jamContext';
import type { JamState } from '@/types/jam';

/** Gives the whole state of the Jam, and apart from it the little that songs and covers ask for. */
export function JamStateProvider({
  value,
  children,
}: {
  value: JamState | null;
  children: ReactNode;
}) {
  const now = jamPlaybackOf(value);
  const isOn = now !== null;
  const { trackUri = null, contextUri = null, canControl = true, isMember = false } = now ?? {};
  const playback = useMemo(
    () => (isOn ? { trackUri, contextUri, canControl, isMember } : null),
    [isOn, trackUri, contextUri, canControl, isMember],
  );
  return (
    <JamStateContext value={value}>
      <JamPlaybackContext value={playback}>{children}</JamPlaybackContext>
    </JamStateContext>
  );
}
