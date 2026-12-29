import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { RecordStage } from '@/components/onboarding/RecordStage';
import { StartScreen } from '@/components/onboarding/StartScreen';
import { Lead, PrimaryButton, SecondaryButton, Step } from '@/components/onboarding/steps';

/** The first thing visitors of the public demo see: what bside is, and where to get it. */
export function DemoWelcome({
  open,
  openFromLink = false,
  onClose,
  onGet,
}: {
  open: boolean;
  openFromLink?: boolean;
  onClose: () => void;
  onGet: () => void;
}) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>
      {open && <DemoWelcomeScreen openFromLink={openFromLink} onClose={onClose} onGet={onGet} />}
    </AnimatePresence>,
    document.body,
  );
}

function launchDesktop() {
  window.location.assign('bside://open');
}

function DemoWelcomeScreen({ openFromLink, onClose, onGet }: {
  openFromLink: boolean;
  onClose: () => void;
  onGet: () => void;
}) {
  const attempted = useRef(false);
  useEffect(() => {
    if (!openFromLink) return;
    const launchOnce = () => {
      if (attempted.current || document.visibilityState !== 'visible') return;
      attempted.current = true;
      // A reload should not repeat the browser's external-app prompt.
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      launchDesktop();
    };
    launchOnce();
    document.addEventListener('visibilitychange', launchOnce);
    return () => document.removeEventListener('visibilitychange', launchOnce);
  }, [openFromLink]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // The download window on top of this one closes first.
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <StartScreen
      label="Welcome to the bside demo"
      stage={<RecordStage side="a" profile={null} friends={[]} glow="146, 122, 255" />}
    >
      <Step title={openFromLink ? 'Open bside' : 'See what your friends are playing'}>
        {[
          <Lead key="lead">
            {openFromLink
              ? 'Allow your browser to open the desktop app. If nothing happens, try again or explore bside in your browser.'
              : 'bside shows who is listening on Spotify right now, plays along with them in sync, and remembers every song. Look around with a made-up group of friends.'}
          </Lead>,
          <div key="actions" className="mt-9 flex flex-wrap gap-3">
            {openFromLink ? (
              <>
                <PrimaryButton onClick={launchDesktop}>Open bside</PrimaryButton>
                <SecondaryButton onClick={onClose}>Try the demo</SecondaryButton>
              </>
            ) : (
              <PrimaryButton onClick={onClose}>Try the demo</PrimaryButton>
            )}
            <SecondaryButton onClick={onGet}>Get bside</SecondaryButton>
          </div>,
          <p
            key="facts"
            className="mt-5 max-w-[26rem] text-[14px] leading-relaxed text-balance text-[var(--ink-secondary)]"
          >
            Free and open source, for macOS, Windows and Linux. Needs Spotify Premium.
          </p>,
        ]}
      </Step>
    </StartScreen>
  );
}
