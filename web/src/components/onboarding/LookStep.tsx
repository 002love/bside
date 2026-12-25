import { LookPicker } from '@/components/look/LookPicker';
import { PrimaryButton, Step } from '@/components/onboarding/steps';
import { keepAppLook } from '@/lib/appLook';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

/** Where things are in the window. Going on without a change is a choice too. */
export function LookStep({
  title = 'How should bside look?',
  note = 'You can switch any time in Settings.',
  profile,
  friends,
  onNext,
}: {
  title?: string;
  note?: string;
  profile: AccountProfile | null;
  friends: readonly LiveFriendItem[];
  onNext: () => void;
}) {
  return (
    <div className="-mb-16 w-[calc(100vw-2*clamp(2.5rem,5.5vw,6.5rem))]">
      <Step title={title} isWide>
        {[
          <div key="looks" className="mt-8">
            <LookPicker profile={profile} liveFriends={friends} beside={500} />
          </div>,
          <div key="action" className="mt-8 flex items-center gap-6">
            <PrimaryButton
              onClick={() => {
                keepAppLook();
                onNext();
              }}
            >
              Continue
            </PrimaryButton>
            <p className="text-[15px] text-[var(--ink-secondary)]">{note}</p>
          </div>,
        ]}
      </Step>
    </div>
  );
}
