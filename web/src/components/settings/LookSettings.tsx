import { MiniLook } from '@/components/mini/MiniLook';
import { canOpenMini } from '@/lib/miniPlayer';
import { LookPicker } from '@/components/look/LookPicker';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

/** Where things are in the window. Every device keeps its own. */
export function LookSettings(props: {
  profile: AccountProfile | null;
  liveFriends: readonly LiveFriendItem[];
}) {
  return (
    <div className="px-9 pt-[clamp(8px,7dvh,84px)] pb-10">
      <div className="mb-8 flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <h2 className="text-[46px] leading-[1.08] font-bold tracking-[-0.04em] text-white">Look</h2>
        <p className="text-[15px] text-[var(--ink-secondary)]">For this device only.</p>
      </div>
      <LookPicker {...props} beside={500} />
      {canOpenMini() && <MiniLook />}
    </div>
  );
}
