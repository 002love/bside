import { useEffect } from 'react';
import { usePlayerState } from '@/headless';
import { useSoloist } from '@/hooks/useSoloist';
import {
  hasOfferedPlayback,
  needsPlaybackSetup,
  rememberPlaybackOffer,
  type PlaybackSetup,
} from '@/lib/playbackSetup';

/** Keep the app shell independent of playback updates and Soloist polling. */
export function PlaybackInvitation({
  canAsk,
  canPlay,
  onOpen,
}: {
  canAsk: boolean;
  canPlay: boolean;
  onOpen: (request: PlaybackSetup) => void;
}) {
  const { status } = useSoloist();
  const { error, clearError } = usePlayerState();
  useEffect(() => {
    if (!status?.available || !status.supported || status.demo) return;
    if (status.has_key && !hasOfferedPlayback()) rememberPlaybackOffer();
    if (canPlay && error?.playRequest && status.phase !== 'ready') {
      clearError();
      onOpen(error.playRequest);
    } else if (canAsk && needsPlaybackSetup(status) && !hasOfferedPlayback()) {
      onOpen('invite');
    }
  }, [status, error, clearError, canAsk, canPlay, onOpen]);
  return null;
}
