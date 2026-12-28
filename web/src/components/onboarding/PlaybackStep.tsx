import { useEffect, useState } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { PixelEq } from '@/components/PixelEq';
import { KeyForm } from '@/components/SoloistKeyForm';
import { usePlayerState } from '@/headless';
import { useSoloist } from '@/hooks/useSoloist';
import {
  markPlaybackOfferDone,
  rememberPlaybackOffer,
  type PlaybackSetup,
} from '@/lib/playbackSetup';
import { isPlayingElsewhere, isPlayerStarting, playerSetupProgress } from '@/lib/soloistApi';
import { Lead, PrimaryButton, Problem, Step, TEXT_BUTTON_CLASS, WHITE_PILL_CLASS } from './steps';

export function PlaybackStep({
  request = 'invite',
  retryPlay,
  onNext,
}: {
  request?: PlaybackSetup;
  retryPlay?: () => void;
  onNext: () => void;
}) {
  const soloist = useSoloist(true);
  const { status, busy, actionError, clearActionError } = soloist;
  const player = usePlayerState();
  const [stage, setStage] = useState<'offer' | 'get' | 'paste'>(
    request === 'setup' ? 'get' : 'offer',
  );
  const pending = typeof request !== 'string';
  useEffect(() => {
    rememberPlaybackOffer(request);
    clearActionError();
    return clearActionError;
  }, [request, clearActionError]);

  useEffect(() => {
    if (status?.has_key) markPlaybackOfferDone();
  }, [status?.has_key]);

  if (!status) return null;
  const needsKey = !status.has_key || status.phase === 'needs_key';
  const wrongKey = status.error_code === 'bad_key';
  const manual = status.phase === 'pairing' && status.pairing_mode === 'manual';
  const elsewhere = isPlayingElsewhere(
    status,
    player.activeDevice?.id ?? player.snapshot?.active_device_id,
  );
  const starting = isPlayerStarting(status);
  const later = (
    <button type="button" className={TEXT_BUTTON_CLASS} onClick={onNext}>
      {starting
        ? pending
          ? 'Continue without playing'
          : 'Continue in background'
        : stage === 'offer' && needsKey
          ? request === 'remind'
            ? 'Don’t ask again'
            : 'Maybe later'
          : pending
            ? 'Cancel playback'
            : 'Skip for now'}
    </button>
  );
  const getKey = () => {
    void soloist.openDashboard();
    setStage('paste');
  };
  if (needsKey && stage === 'offer') {
    return (
      <Step title="Play music right in bside">
        {[
          <Lead key="lead">
            {pending
              ? 'Set up playback and your selection will start here. You can leave the Spotify app closed.'
              : 'You can close the Spotify app. Listen to your library right here, in up to lossless quality.'}
          </Lead>,
          <p key="note" className="mt-4 text-[15px] text-[var(--ink-secondary)]">
            Requires Spotify Premium. Set up later in{' '}
            <span className="whitespace-nowrap">Settings → Player</span>.
          </p>,
          <div key="actions" className="mt-8 flex flex-wrap items-center gap-6">
            <PrimaryButton onClick={() => setStage('get')}>Set up playback</PrimaryButton>
            {later}
          </div>,
        ]}
      </Step>
    );
  }
  if (needsKey && stage === 'get') {
    return (
      <Step key="get" title="Get your key from Spotify">
        {[
          <Lead key="lead">
            Use the same Spotify Premium account. Generate a Soloist key and copy it. You don’t need
            to create an app.
          </Lead>,
          <div key="actions" className="mt-8 flex flex-wrap items-center gap-6">
            <button type="button" onClick={getKey} className={WHITE_PILL_CLASS}>
              Get my Soloist key <ExternalLink size={19} />
            </button>
            <button type="button" onClick={() => setStage('paste')} className={TEXT_BUTTON_CLASS}>
              I have a key
            </button>
          </div>,
          <div key="later" className="mt-6">
            {later}
          </div>,
        ]}
      </Step>
    );
  }
  if (needsKey || wrongKey) {
    return (
      <Step key="get" title={wrongKey ? 'Check your key' : 'Paste your key here'}>
        {[
          <Lead key="lead">
            Copy your Soloist key from Spotify. It stays on this computer.{' '}
            {pending
              ? 'bside will set up the player and start your selection.'
              : 'Once setup finishes, choose a song in bside to play it here.'}
          </Lead>,
          <div key="form" className="mt-7 max-w-[30rem]">
            <KeyForm
              soloist={soloist}
              inputLabel="Your Soloist key"
              submitLabel="Enable playback"
              pasteAndPlay
              large
              autoFocus
            >
              {(actionError || status.error) && <Problem>{actionError || status.error}</Problem>}
            </KeyForm>
          </div>,
          <div key="actions" className="mt-6 flex flex-wrap gap-6">
            <button type="button" className={TEXT_BUTTON_CLASS} onClick={getKey}>
              Open Spotify’s key page again
            </button>
            {later}
          </div>,
        ]}
      </Step>
    );
  }
  if (status.phase === 'ready' && pending) {
    return (
      <Step key="selection" title={retryPlay ? 'Your player is ready' : 'Starting playback'}>
        {[
          <div key="state" role="status">
            <Lead>
              {retryPlay ? (
                'Spotify didn’t confirm playback. Try playing your selection again.'
              ) : (
                <>
                  <Loader2
                    role="progressbar"
                    aria-label="Starting playback"
                    className="mr-2 inline-block size-5 animate-spin"
                  />
                  Starting your selection in bside…
                </>
              )}
            </Lead>
          </div>,
          <div key="actions" className="mt-8 flex flex-wrap items-center gap-6">
            {retryPlay && <PrimaryButton onClick={retryPlay}>Play again</PrimaryButton>}
            <button type="button" className={TEXT_BUTTON_CLASS} onClick={onNext}>
              Close
            </button>
          </div>,
        ]}
      </Step>
    );
  }
  if (status.phase === 'ready') {
    return (
      <Step key="ready" title="Your player is ready">
        {[
          <Lead key="lead">
            {elsewhere
              ? 'Spotify is active on another device. Move playback here when you’re ready.'
              : 'You can close the Spotify app. Choose a song in bside to listen here.'}
          </Lead>,
          <div key="action" className="mt-8 flex flex-wrap items-center gap-6">
            {elsewhere && (
              <PrimaryButton disabled={busy} onClick={() => void soloist.activate()}>
                Play here
              </PrimaryButton>
            )}
            {elsewhere ? (
              <button type="button" className={TEXT_BUTTON_CLASS} onClick={onNext}>
                Continue
              </button>
            ) : (
              <PrimaryButton onClick={onNext}>Continue</PrimaryButton>
            )}
            <PixelEq className="h-5" color="white" />
          </div>,
          actionError && <Problem key="error">{actionError}</Problem>,
        ]}
      </Step>
    );
  }

  const disabled = status.phase === 'disabled';
  const failed = status.phase === 'error';
  const downloading = status.phase === 'downloading';
  const progress = downloading && status.download_total > 0;
  const { title, text, action } = disabled
    ? {
        title: 'Play in bside',
        text: 'Turn on the built-in player to listen on this computer.',
        action: 'Enable playback',
      }
    : failed
      ? {
          title: 'The player stopped',
          text: status.error || 'Try starting the player again.',
          action: 'Try again',
        }
      : playerSetupProgress(status);
  return (
    <Step key={starting ? 'progress' : title} title={title}>
      {[
        <div key="state" role="status">
          <Lead>
            {starting && !progress && (
              <Loader2
                role="progressbar"
                aria-label={title}
                className="mr-2 inline-block size-[1.15em] animate-spin align-[-0.18em] text-white"
              />
            )}
            {text}
          </Lead>
          {progress && (
            <progress
              className="mt-5 h-1 w-full accent-white"
              aria-label="Download"
              value={status.download_received}
              max={status.download_total}
            />
          )}
          {pending && (
            <p className="mt-4 text-[15px] text-[var(--ink-secondary)]">
              Stay here to play your selection as soon as setup finishes.
            </p>
          )}
          {actionError && <Problem>{actionError}</Problem>}
        </div>,
        <div key="action" className="mt-8 flex flex-wrap items-center gap-6">
          {action && (
            <PrimaryButton
              disabled={busy}
              onClick={() =>
                void (manual && status.error_code !== 'no_listener'
                  ? soloist.rePair('retry')
                  : soloist.updateSettings({ enabled: true }))
              }
            >
              {action}
            </PrimaryButton>
          )}
          {later}
        </div>,
      ]}
    </Step>
  );
}
