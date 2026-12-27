import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePlayerState } from '@/headless';
import { useSoloist } from '@/hooks/useSoloist';
import type { PlaybackSetup } from '@/lib/playbackSetup';
import type { AccountProfile, LiveFriendItem } from '@/types/api';
import { PlaybackStep } from './PlaybackStep';
import { RecordStage } from './RecordStage';
import { StartScreen } from './StartScreen';

export function PlaybackQuestion({
  request,
  profile,
  friends,
  onClose,
}: {
  request: PlaybackSetup;
  profile: AccountProfile | null;
  friends: LiveFriendItem[];
  onClose: () => void;
}) {
  const { status } = useSoloist();
  const { play, clearError } = usePlayerState();
  const [result, setResult] = useState<'pending' | 'failed' | 'sent'>('pending');
  const sent = useRef(false);
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [onClose]);

  const start = useCallback(async () => {
    if (
      typeof request === 'string' ||
      status?.phase !== 'ready' ||
      !status.playback.logged_in ||
      !status.device_id
    )
      return;
    sent.current = true;
    // Keep the original selection until the command succeeds. Only an explicit
    // click can retry it, since a lost response doesn't mean playback failed.
    const response = await play({ ...request, device_id: status.device_id });
    setResult(response ? 'sent' : 'failed');
  }, [status, request, play]);

  useEffect(() => {
    if (result === 'sent') onClose();
    else if (!sent.current) void start();
  }, [result, start, onClose]);

  useEffect(() => {
    if (result === 'failed') clearError();
  }, [result, clearError]);

  return createPortal(
    <StartScreen
      label="Play music in bside"
      fadeIn
      long
      stage={<RecordStage side="b" profile={profile} friends={friends} glow="146, 122, 255" />}
    >
      <PlaybackStep
        request={request}
        onNext={onClose}
        retryPlay={
          result === 'failed'
            ? () => {
                setResult('pending');
                void start();
              }
            : undefined
        }
      />
    </StartScreen>,
    document.body,
  );
}
