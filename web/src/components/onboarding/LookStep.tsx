import { LookPicker } from '@/components/look/LookPicker';
import { PrimaryButton, Step } from '@/components/onboarding/steps';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

/** Where things are in the window, chosen before the app opens for the first time. */
export function LookStep({
  profile,
  friends,
  onNext,
}: {
  profile: AccountProfile | null;
  friends: readonly LiveFriendItem[];
  onNext: () => void;
}) {
  return (
    <div className="-mb-16 w-[calc(100vw-2*clamp(2.5rem,5.5vw,6.5rem))]">
      <Step title="How should bside look?" isWide>
        {[
          <div key="looks" className="mt-8">
            <LookPicker profile={profile} liveFriends={friends} beside={500} />
          </div>,
          <div key="action" className="mt-8 flex items-center gap-6">
            <PrimaryButton onClick={onNext}>Continue</PrimaryButton>
            <p className="text-[15px] text-[var(--ink-secondary)]">
              You can switch any time in Settings.
            </p>
          </div>,
        ]}
      </Step>
    </div>
  );
}
