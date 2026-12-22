import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { RecordStage } from '@/components/onboarding/RecordStage';
import {
  FriendsStep,
  PasteStep,
  StartStep,
  WaitingStep,
  WelcomeStep,
} from '@/components/onboarding/steps';
import { EASE_SMOOTH_OUT } from '@/components/ui/motion';
import { useSpotifySignIn } from '@/hooks/useSpotifySignIn';
import { useCoverAccent } from '@/lib/extractColor';
import { friendsFound, isSameMachine } from '@/lib/onboarding';
import type { LiveSnapshot } from '@/types/api';

type SignInStep = 'welcome' | 'waiting' | 'paste';

export interface OnboardingProps {
  open: boolean;
  snapshot: LiveSnapshot | null;
  /** There are recorded plays to go back to, so this is a sign-in and not a first run. */
  hasArchive: boolean;
  onConnected: () => void;
  onClose: () => void;
}

/** The first thing people see: sign in to Spotify, meet your friends, open the app. */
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
  const [showIdeas, setShowIdeas] = useState(false);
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
  const remote = !isSameMachine(window.location.hostname);
  const canClose = !connected && returning;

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

  const step = connected ? (showIdeas ? 'ideas' : 'friends') : signInStep;
  // Screens with more to read push the record up on phones.
  const long = step === 'paste' || step === 'ideas' || (step === 'friends' && found.kind === 'none');

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={returning ? 'Sign in to Spotify' : 'Welcome to bside'}
      initial={{ opacity: returning ? 0 : 1 }}
      animate={{ opacity: 1, transition: { duration: 0.3, ease: EASE_SMOOTH_OUT } }}
      exit={{ opacity: 0, transition: { duration: 0.5, ease: EASE_SMOOTH_OUT } }}
      data-long={long || undefined}
      className="group/start fixed inset-0 z-[95] overflow-hidden bg-[#09090b] text-white"
    >
      <RecordStage
        side={connected ? 'b' : 'a'}
        profile={signIn.profile}
        friends={friends}
        glow={glow}
      />
      {/* Keeps the text readable where the record passes behind it. */}
      <div aria-hidden="true" className="record-scrim absolute inset-0" />

      <header className="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-6 pt-6 min-[860px]:px-[clamp(2.5rem,5.5vw,6.5rem)] min-[860px]:pt-9">
        <div className="flex items-center gap-2.5">
          <BrandMark size={30} animated />
          <span className="font-display text-[20px] font-bold tracking-[-0.04em]">bside</span>
        </div>
        {canClose && (
          <button
            type="button"
            onClick={onClose}
            className="tactile-press inline-flex h-11 cursor-pointer items-center gap-2 rounded-full bg-[#1b1b21] px-5 text-[15px] font-medium text-white hover:bg-[#26262e] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <X className="h-4 w-4" />
            Not now
          </button>
        )}
      </header>

      <main className="absolute inset-0 overflow-y-auto overscroll-contain">
        <div className="flex min-h-full flex-col justify-end px-6 pt-[42vh] pb-8 group-data-long/start:pt-[27vh] min-[860px]:w-[min(46%,46rem)] min-[860px]:justify-center min-[860px]:py-24 min-[860px]:group-data-long/start:py-24 min-[860px]:pr-0 min-[860px]:pl-[clamp(2.5rem,5.5vw,6.5rem)]">
          <AnimatePresence mode="wait" initial={false}>
            {step === 'welcome' && (
              <WelcomeStep
                key="welcome"
                signIn={signIn}
                returning={returning}
                onOpened={() => setSignInStep(remote ? 'paste' : 'waiting')}
              />
            )}
            {step === 'waiting' && (
              <WaitingStep key="waiting" signIn={signIn} onStuck={() => setSignInStep('paste')} />
            )}
            {step === 'paste' && (
              <PasteStep
                key="paste"
                signIn={signIn}
                remote={remote}
                onBack={() => setSignInStep(remote ? 'welcome' : 'waiting')}
              />
            )}
            {step === 'friends' && (
              <FriendsStep
                key="friends"
                signIn={signIn}
                found={found}
                returning={returning}
                onNext={returning ? onClose : () => setShowIdeas(true)}
              />
            )}
            {step === 'ideas' && <StartStep key="ideas" onDone={onClose} />}
          </AnimatePresence>
        </div>
      </main>
    </motion.div>
  );
}
