import { useEffect } from 'react';
import { usePlayerState } from '@/headless';
import { useSoloist } from '@/hooks/useSoloist';
import {
  canRemindPlayback,
  markPlaybackOfferDone,
  needsPlaybackSetup,
  nextPlaybackOffer,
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
  const { error, clearError, connected, activeDevice, snapshot } = usePlayerState();
  useEffect(() => {
    if (!status?.available || !status.supported || status.demo) return;
    if (status.has_key) markPlaybackOfferDone();
    if (canPlay && error?.playRequest && status.phase !== 'ready') {
      clearError();
      onOpen(error.playRequest);
    } else if (canAsk && needsPlaybackSetup(status)) {
      const offer = nextPlaybackOffer();
      if (offer === 'invite') {
        onOpen('invite');
      } else if (
        offer === 'remind' &&
        canRemindPlayback(connected, activeDevice, snapshot?.active_device_id)
      ) {
        onOpen('remind');
      }
    }
  }, [status, error, clearError, connected, activeDevice, snapshot?.active_device_id, canAsk, canPlay, onOpen]);
  return null;
}
