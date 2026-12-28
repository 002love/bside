import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { X } from 'lucide-react';
import { useSoloist } from '@/hooks/useSoloist';
import { needsPlaybackSetup } from '@/lib/playbackSetup';
import { PlaybackStep } from '@/components/onboarding/PlaybackStep';
import { LookStep } from '@/components/onboarding/LookStep';
import { RecordStage } from '@/components/onboarding/RecordStage';
import { ServerStep } from '@/components/onboarding/ServerStep';
import { StartScreen } from '@/components/onboarding/StartScreen';
import {
  FriendsStep,
  PasteStep,
  StartStep,
  WaitingStep,
  WelcomeStep,
} from '@/components/onboarding/steps';
import { useMatches } from '@/components/jam/useMatches';
import { PasswordStep } from '@/components/password/PasswordStep';
import { usePassword } from '@/hooks/usePassword';
import { useServerChoice } from '@/hooks/useServerChoice';
import { useSpotifySignIn } from '@/hooks/useSpotifySignIn';
import { DESKTOP } from '@/lib/appLook';
import { useCoverAccent } from '@/lib/extractColor';
import { friendsFound, isSameMachine } from '@/lib/onboarding';
import { bsideHostname } from '@/lib/server';
import type { LiveSnapshot } from '@/types/api';

type SignInStep = 'welcome' | 'waiting' | 'paste' | 'server';

export interface OnboardingProps {
  open: boolean;
  snapshot: LiveSnapshot | null;
  /** There are recorded plays to go back to, so this is a sign-in and not a first run. */
  hasArchive: boolean;
  onConnected: () => void;
  onClose: () => void;
}

/** The first thing people see: sign in to Spotify, meet your friends, set up playback, choose a look, open the app. */
export function Onboarding({ open, ...props }: OnboardingProps) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>{open && <OnboardingScreen {...props} />}</AnimatePresence>,
    document.body,
  );
}

function OnboardingScreen({
  snapshot,
  hasArchive,
  onConnected,
  onClose,
}: Omit<OnboardingProps, 'open'>) {
  const [signInStep, setSignInStep] = useState<SignInStep>('welcome');
  const [connectedStep, setConnectedStep] = useState<'friends' | 'playback' | 'look' | 'ideas'>(
    'friends',
  );
  // Phones have a layout of their own.
  const canChooseLook = useMatches(DESKTOP);
  // Signing in starts filling the archive, so what it was before that is what counts.
  const [archiveBefore, setArchiveBefore] = useState<boolean | null>(null);
  const returning = archiveBefore ?? hasArchive;

  const signIn = useSpotifySignIn(
    useCallback(() => {
      setArchiveBefore(hasArchive);
      onConnected();
    }, [hasArchive, onConnected]),
  );
  const { connected } = signIn;
  const { status: player } = useSoloist(connected && connectedStep === 'friends');
  const remote = !isSameMachine(bsideHostname());
  const manualPasteRequired = remote || signIn.localListenerActive === false;
  const canClose = !connected && returning;
  const password = usePassword();
  const server = useServerChoice();
  const canUseServer = !returning && server.choice?.available === true && !server.choice.address;
  const [passwordSkipped, setPasswordSkipped] = useState(false);
  // Only a new bside that is opened from another device needs to hear about it.
  const askForPassword =
    remote &&
    !returning &&
    !passwordSkipped &&
    password.status.available &&
    !password.status.enabled;

  useEffect(() => {
    if (!connected && signInStep === 'waiting' && signIn.localListenerActive === false) {
      setSignInStep('paste');
    }
  }, [connected, signInStep, signIn.localListenerActive]);

  useEffect(() => {
    if (!canClose) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canClose, onClose]);

  const found = useMemo(() => friendsFound(connected ? snapshot : null), [connected, snapshot]);
  const friends = found.kind === 'found' ? found.friends : [];
  const lead = friends[0];
  const palette = useCoverAccent(lead?.cover_url, lead?.track_uri);

  const glow = lead ? palette.rgb : '146, 122, 255';

  const step = connected
    ? connectedStep === 'look' && !canChooseLook
      ? 'ideas'
      : connectedStep
    : askForPassword
      ? 'password'
      : signInStep;
  const long =
    step === 'paste' ||
    step === 'playback' ||
    step === 'ideas' ||
    (step === 'friends' && found.kind === 'none');

  return (
    <StartScreen
      label={returning ? 'Sign in to Spotify' : 'Welcome to bside'}
      fadeIn={returning}
      long={long}
      wide={step === 'look'}
      stage={
        <RecordStage
          side={connected ? 'b' : 'a'}
          profile={signIn.profile}
          friends={friends}
          glow={glow}
        />
      }
      action={
        canClose && (
          <button
            type="button"
            onClick={onClose}
            className="tactile-press inline-flex h-11 cursor-pointer items-center gap-2 rounded-full bg-[#1b1b21] px-5 text-[15px] font-medium text-white hover:bg-[#26262e] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <X className="h-4 w-4" />
            Not now
          </button>
        )
      }
    >
      <AnimatePresence mode="wait" initial={false}>
        {step === 'password' && (
          <PasswordStep
            key="password"
            onSet={password.refresh}
            onSkip={() => setPasswordSkipped(true)}
          />
        )}
        {step === 'welcome' && (
          <WelcomeStep
            key="welcome"
            signIn={signIn}
            returning={returning}
            onOpened={() => setSignInStep(manualPasteRequired ? 'paste' : 'waiting')}
            onServer={canUseServer ? () => setSignInStep('server') : undefined}
          />
        )}
        {step === 'server' && (
          <ServerStep key="server" server={server} onBack={() => setSignInStep('welcome')} />
        )}
        {step === 'waiting' && (
          <WaitingStep key="waiting" signIn={signIn} onStuck={() => setSignInStep('paste')} />
        )}
        {step === 'paste' && (
          <PasteStep
            key="paste"
            signIn={signIn}
            remote={remote}
            onBack={() => setSignInStep(manualPasteRequired ? 'welcome' : 'waiting')}
          />
        )}
        {step === 'friends' && (
          <FriendsStep
            key="friends"
            signIn={signIn}
            found={found}
            returning={returning}
            onNext={
              returning
                ? onClose
                : () => setConnectedStep(needsPlaybackSetup(player) ? 'playback' : 'look')
            }
          />
        )}
        {step === 'playback' && (
          <PlaybackStep key="playback" onNext={() => setConnectedStep('look')} />
        )}
        {step === 'look' && (
          <LookStep
            key="look"
            profile={signIn.profile}
            friends={friends}
            onNext={() => setConnectedStep('ideas')}
          />
        )}
        {step === 'ideas' && <StartStep key="ideas" onDone={onClose} />}
      </AnimatePresence>
    </StartScreen>
  );
}
