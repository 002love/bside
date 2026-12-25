import type { SideTab } from '@/hooks/useSidePanel';
import type { UseJamResult } from '@/hooks/useJam';
import type { PartyHostState } from '@/types/party';

export interface SidePanelProps {
  tab: SideTab;
  onTabChange: (tab: SideTab) => void;
  onClose: () => void;
  jam: UseJamResult;
  /** The running party with the songs its guests added, or null when there is none. */
  party: PartyHostState | null;
  onOpenParty: () => void;
  onOpenJam: () => void;
}

/** Queue, friends and history in one narrow column. Fills the place the app gives it. */
export function SidePanel({ tab, onClose }: SidePanelProps) {
  return (
    <div className="h-full bg-[var(--bg-rail)] px-4 text-[14px]">
      {tab}
      <button type="button" onClick={onClose} className="ml-4 cursor-pointer">
        Close
      </button>
    </div>
  );
}
