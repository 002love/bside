import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { LookStep } from '@/components/onboarding/LookStep';
import { StartScreen } from '@/components/onboarding/StartScreen';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

/** Tells people who already use bside that it can look different, and has them choose. */
export function LookQuestion({
  open,
  ...props
}: {
  open: boolean;
  profile: AccountProfile | null;
  friends: readonly LiveFriendItem[];
  onClose: () => void;
}) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>{open && <LookQuestionScreen {...props} />}</AnimatePresence>,
    document.body,
  );
}

function LookQuestionScreen({
  profile,
  friends,
  onClose,
}: {
  profile: AccountProfile | null;
  friends: readonly LiveFriendItem[];
  onClose: () => void;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <StartScreen label="Choose a look" fadeIn wide stage={null}>
      <LookStep
        title="bside has a second look"
        note="Panels is what you have now. You can switch any time in Settings."
        profile={profile}
        friends={friends}
        onNext={onClose}
      />
    </StartScreen>
  );
}
