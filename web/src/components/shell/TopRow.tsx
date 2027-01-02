import { memo, useCallback, type ReactNode } from 'react';
import { Settings } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { useMatches } from '@/components/jam/useMatches';
import { Face } from '@/components/library/Faces';
import { useLibraryNav, useLibraryPeople } from '@/components/library/LibraryNav';
import { useRunning, type RunningParty } from '@/components/shell/running';
import { SearchField, type SearchFieldProps } from '@/components/shell/SearchField';
import { DESKTOP_SECTIONS, type SectionKey } from '@/components/shell/sections';
import { Named } from '@/components/shell/Sidebar';
import { HistoryArrows, type HistoryArrowsProps } from '@/components/shell/TopBar';
import { lookupAvatar } from '@/components/UserAvatar';
import type { NavKey } from '@/hooks/useAppRouter';
import { cn } from '@/lib/utils';

export interface TopRowProps {
  activeTab: NavKey;
  activeSection: SectionKey | null;
  party: RunningParty | null;
  jamListeners: number | null;
  arrows: HistoryArrowsProps;
  search: Omit<SearchFieldProps, 'className'>;
  settingsOpen: boolean;
  settingsShortcut: string;
  /** At the right end: the account, and a new version before the settings. */
  updateNotice: ReactNode;
  account: ReactNode;
  onSelectSection: (section: SectionKey) => void;
  onNavigate: (tab: NavKey) => void;
  onPreloadSection?: (section: SectionKey) => void;
  onPreloadTab?: (tab: NavKey) => void;
  onOpenSettings: () => void;
}

const FOCUS =
  'focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none';

/** Room for more than three faces and for the name of the app. */
const WIDE_ROW = '(min-width: 1240px)';

/**
 * Everything that is otherwise in the side panels, in one row: the sections and what is running, the
 * search, who plays right now, and the account. The library has its own page.
 */
export const TopRow = memo(function TopRow({
  activeTab,
  activeSection,
  party,
  jamListeners,
  arrows,
  search,
  settingsOpen,
  settingsShortcut,
  updateNotice,
  account,
  onSelectSection,
  onNavigate,
  onPreloadSection,
  onPreloadTab,
  onOpenSettings,
}: TopRowProps) {
  const isWide = useMatches(WIDE_ROW);
  const { open } = useLibraryNav();
  const openFriends = useCallback(() => onNavigate('profiles'), [onNavigate]);
  const running = useRunning({ activeTab, party, jamListeners, isShort: true });
  return (
    // The search is in the middle of the window as long as both sides leave it there.
    <header className="grid h-[70px] shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(150px,472px)_minmax(max-content,1fr)] items-center gap-x-6 px-8">
      <div className="flex items-center gap-7">
        <button
          type="button"
          onClick={() => onSelectSection('home')}
          title="Home"
          aria-label="bside, go to Home"
          className={cn('flex h-10 cursor-pointer items-center gap-2.5 rounded-[8px]', FOCUS)}
        >
          <LiveMark />
          {isWide && (
            <span className="font-display text-[17.5px] font-bold tracking-[-0.035em] text-white">
              bside
            </span>
          )}
        </button>
        <nav aria-label="Sections" className="flex gap-6">
          {DESKTOP_SECTIONS.map(({ key, label }) => (
            <Word
              key={key}
              label={label}
              isOpen={key === activeSection}
              onClick={() => onSelectSection(key)}
              onPreload={onPreloadSection ? () => onPreloadSection(key) : undefined}
            />
          ))}
          {running.map(({ key, tab, userUri, label, title, note }) => (
            <Word
              key={key}
              label={label}
              title={title}
              isOpen={tab != null && tab === activeTab}
              note={note}
              onClick={() => {
                if (userUri) open(userUri);
                else if (tab) onNavigate(tab);
                else onNavigate('profiles');
              }}
              onPreload={onPreloadTab ? () => onPreloadTab(tab ?? 'profiles') : undefined}
            />
          ))}
        </nav>
      </div>
      <div className="flex min-w-0 items-center gap-4">
        <HistoryArrows {...arrows} />
        <SearchField {...search} className="w-full" />
      </div>
      <div className="flex items-center justify-end gap-1">
        <PlayingFaces most={isWide ? 5 : 3} onOpenAll={openFriends} />
        {updateNotice}
        <Named name={`Settings (${settingsShortcut})`} side="bottom">
          <button
            type="button"
            onClick={onOpenSettings}
            aria-haspopup="dialog"
            aria-label="Settings"
            className={cn(
              'group tactile-press-icon inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[8px]',
              FOCUS,
              settingsOpen ? 'text-white' : 'text-[var(--ink-body)] hover:text-white',
            )}
          >
            <Settings className="h-[18px] w-[18px] transition-transform duration-500 ease-out group-hover:rotate-45" />
          </button>
        </Named>
        {account}
      </div>
    </header>
  );
});

function Word({
  label,
  title,
  isOpen,
  note,
  onClick,
  onPreload,
}: {
  label: string;
  title?: string;
  isOpen: boolean;
  note?: ReactNode;
  onClick: () => void;
  onPreload?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={onPreload}
      onFocus={onPreload}
      title={title}
      aria-current={isOpen ? 'page' : undefined}
      className={cn(
        'flex h-10 cursor-pointer items-center gap-2 rounded-[6px] text-[15px] whitespace-nowrap transition-colors duration-150 select-none',
        FOCUS,
        isOpen ? 'text-white' : 'text-[var(--ink-body)] hover:text-white',
      )}
    >
      <span className="inline-grid max-w-[132px]">
        <span className={cn('col-start-1 row-start-1 truncate', isOpen && 'font-semibold')}>
          {label}
        </span>
        {/* As wide as the bold word, so the others stay where they are. */}
        <span
          aria-hidden="true"
          className="invisible col-start-1 row-start-1 truncate font-semibold"
        >
          {label}
        </span>
      </span>
      {note && <span className="text-[13px]">{note}</span>}
    </button>
  );
}

/** The sign of the app, which moves while friends play something. */
const LiveMark = memo(function LiveMark() {
  const { liveFriends } = useLibraryPeople();
  return <BrandMark size={24} animated={liveFriends.length > 0} />;
});

/**
 * Friends who play right now, with a ring in the color of the cover. Asks for them on its own: they
 * change with every song somebody starts, the row does not.
 */
const PlayingFaces = memo(function PlayingFaces({
  most,
  onOpenAll,
}: {
  most: number;
  onOpenAll: () => void;
}) {
  const { open } = useLibraryNav();
  const { liveFriends, avatarMap } = useLibraryPeople();
  if (liveFriends.length === 0) return null;
  const rest = liveFriends.length - most;
  return (
    <div role="group" aria-label="Friends playing now" className="flex items-center gap-1">
      {liveFriends.slice(0, most).map((friend) => (
        <Named
          key={friend.user_uri}
          name={`${friend.user_name} plays ${friend.track_name} by ${friend.all_artists}`}
          side="bottom"
        >
          <button
            type="button"
            onClick={() => open(friend.user_uri)}
            aria-label={`Open ${friend.user_name}, playing ${friend.track_name}`}
            className={cn('cursor-pointer rounded-full p-1', FOCUS)}
          >
            <Face
              name={friend.user_name}
              imageUrl={
                friend.user_image_url ?? lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
              }
              live={friend}
              // Its own title would come up as well.
              className="pointer-events-none flex h-8 w-8"
            />
          </button>
        </Named>
      ))}
      {rest > 0 && (
        <button
          type="button"
          onClick={onOpenAll}
          aria-label={`${rest} more playing, open Friends`}
          className={cn(
            'h-10 cursor-pointer rounded-[6px] px-1 text-[14px] text-[var(--ink-body)] tabular-nums hover:text-white',
            FOCUS,
          )}
        >
          +{rest}
        </button>
      )}
      <span aria-hidden="true" className="mx-2.5 h-6 w-px bg-white/10" />
    </div>
  );
});
