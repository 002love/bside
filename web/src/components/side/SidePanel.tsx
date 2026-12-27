import { Activity, memo, useState, type ReactNode } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { X } from 'lucide-react';
import { FriendsPanel } from '@/components/side/FriendsPanel';
import { HistoryPanel } from '@/components/side/HistoryPanel';
import { SIDE_PANEL_ID } from '@/components/side/panelId';
import { QueuePanel } from '@/components/side/QueuePanel';
import type { UseJamResult } from '@/hooks/useJam';
import type { SideTab } from '@/hooks/useSidePanel';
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

const TABS: { value: SideTab; label: string }[] = [
  { value: 'queue', label: 'Queue' },
  { value: 'friends', label: 'Friends' },
  { value: 'history', label: 'History' },
];

/** Queue, friends and history in one narrow column. Fills the place the app gives it. */
export const SidePanel = memo(function SidePanel({
  tab,
  onTabChange,
  onClose,
  jam,
  party,
  onOpenParty,
  onOpenJam,
}: SidePanelProps) {
  const [visited, setVisited] = useState<Set<SideTab>>(() => new Set([tab]));
  if (!visited.has(tab)) {
    const next = new Set(visited);
    next.add(tab);
    setVisited(next);
  }
  return (
    <Tabs.Root
      id={SIDE_PANEL_ID}
      value={tab}
      onValueChange={(value) => onTabChange(value as SideTab)}
      className="flex h-full min-h-0 flex-col bg-[var(--bg-rail)] text-[14px] select-none"
    >
      <div className="flex h-[58px] shrink-0 items-center px-4 transition-opacity duration-500 in-data-quiet:opacity-0">
        <Tabs.List aria-label="Queue, friends and history" className="flex gap-4">
          {TABS.map(({ value, label }) => (
            <Tabs.Trigger
              key={value}
              value={value}
              className="group inline-grid h-10 cursor-pointer items-center rounded-[6px] text-[var(--ink-body)] transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none data-[state=active]:text-white"
            >
              <span className="col-start-1 row-start-1 group-data-[state=active]:font-semibold">
                {label}
              </span>
              {/* As wide as the bold word, so the others stay where they are. */}
              <span
                aria-hidden="true"
                className="invisible col-start-1 row-start-1 font-semibold"
              >
                {label}
              </span>
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="tactile-press-icon -mr-3 ml-auto inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-body)] hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      {visited.has('queue') && (
        <TabPanel value="queue" shown={tab}>
          <QueuePanel jam={jam} party={party} onOpenParty={onOpenParty} onOpenJam={onOpenJam} />
        </TabPanel>
      )}
      {visited.has('friends') && (
        <TabPanel value="friends" shown={tab}>
          <FriendsPanel />
        </TabPanel>
      )}
      {visited.has('history') && (
        <TabPanel value="history" shown={tab}>
          <HistoryPanel />
        </TabPanel>
      )}
    </Tabs.Root>
  );
});

/** Stays as it was while another one is shown, but asks for nothing then. */
function TabPanel({
  value,
  shown,
  children,
}: {
  value: SideTab;
  shown: SideTab;
  children: ReactNode;
}) {
  return (
    <Activity mode={value === shown ? 'visible' : 'hidden'}>
      <Tabs.Content
        value={value}
        forceMount
        className="flex min-h-0 flex-1 flex-col focus-visible:outline-none"
      >
        {children}
      </Tabs.Content>
    </Activity>
  );
}
