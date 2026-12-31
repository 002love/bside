import { memo, type ReactNode } from 'react';
import { Maximize2, PanelLeftClose, PanelLeftOpen, Plus, Settings } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { RollingNumber } from '@/components/RollingNumber';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { NewButton } from '@/components/library/edit/FolderNew';
import { LibraryTree } from '@/components/shell/LibraryTree';
import { useRunning, type Running, type RunningParty } from '@/components/shell/running';
import { DESKTOP_SECTIONS, type SectionKey } from '@/components/shell/sections';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { NavKey } from '@/hooks/useAppRouter';
import { cn } from '@/lib/utils';

export type SidebarLayout = 'sidebar' | 'strip';

export interface SidebarProps {
  /** `strip` has only covers and icons. */
  layout: SidebarLayout;
  activeTab: NavKey;
  activeSection: SectionKey | null;
  /** The artist, album or playlist on the page. */
  thingUri: string | null;
  /** Friends playing right now, without you. */
  liveCount: number;
  party: RunningParty | null;
  /** People in the running Jam who hear the music, or null when there is none. */
  jamListeners: number | null;
  settingsOpen: boolean;
  settingsShortcut: string;
  openFolders: ReadonlySet<string>;
  /** Stays at the bottom: a new version, and the account. */
  foot: (layout: SidebarLayout) => ReactNode;
  onSelectSection: (section: SectionKey) => void;
  onNavigate: (tab: NavKey) => void;
  onPreloadSection?: (section: SectionKey) => void;
  onPreloadTab?: (tab: NavKey) => void;
  onOpenSettings: () => void;
  onShrink: () => void;
  onExpand: (folderId?: string) => void;
  onToggleFolder: (folderId: string) => void;
}

const LIBRARY = DESKTOP_SECTIONS.find((section) => section.key === 'library')!;
const PLACES = DESKTOP_SECTIONS.filter((section) => section !== LIBRARY);

const FOCUS =
  'focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none';
const ICON_BUTTON = cn(
  'tactile-press-icon inline-flex cursor-pointer items-center justify-center rounded-[8px]',
  FOCUS,
);

/** The panel on the left: the sections, what is running, and the own library. */
export const Sidebar = memo(function Sidebar({
  layout,
  activeTab,
  activeSection,
  thingUri,
  liveCount,
  party,
  jamListeners,
  settingsOpen,
  settingsShortcut,
  openFolders,
  foot,
  onSelectSection,
  onNavigate,
  onPreloadSection,
  onPreloadTab,
  onOpenSettings,
  onShrink,
  onExpand,
  onToggleFolder,
}: SidebarProps) {
  const isStrip = layout === 'strip';
  const { open } = useLibraryNav();
  const running = useRunning({ activeTab, party, jamListeners, isShort: isStrip });
  const Item = isStrip ? StripButton : NavButton;

  const tree = (
    <LibraryTree
      isStrip={isStrip}
      openFolders={openFolders}
      currentUri={thingUri}
      onToggleFolder={onToggleFolder}
      onExpand={onExpand}
    />
  );

  return (
    <div className="flex h-full flex-col bg-[var(--bg-rail)]">
      <div
        className={cn(
          'flex h-[58px] shrink-0 items-center',
          isStrip ? 'justify-center' : 'justify-between pr-2 pl-5',
        )}
      >
        <button
          type="button"
          onClick={() => onSelectSection('home')}
          title="Home"
          aria-label="bside, go to Home"
          className={cn('flex cursor-pointer items-center gap-2.5 rounded-[8px] text-left', FOCUS)}
        >
          <BrandMark size={24} animated={liveCount > 0} />
          {!isStrip && (
            <span className="font-display text-[17.5px] font-bold tracking-[-0.035em] text-white">
              bside
            </span>
          )}
        </button>
        {!isStrip && (
          <div className="flex items-center">
            <Named name={`Settings (${settingsShortcut})`} side="bottom">
              <button
                type="button"
                onClick={onOpenSettings}
                aria-haspopup="dialog"
                aria-label="Settings"
                className={cn(
                  ICON_BUTTON,
                  'group h-8 w-8',
                  settingsOpen ? 'text-white' : 'text-[var(--ink-body)] hover:text-white',
                )}
              >
                <Settings className="h-4 w-4 transition-transform duration-500 ease-out group-hover:rotate-45" />
              </button>
            </Named>
            <Named name="Shrink to covers" side="bottom">
              <button
                type="button"
                onClick={onShrink}
                aria-label="Shrink the panel to covers"
                className={cn(ICON_BUTTON, 'h-8 w-8 text-[var(--ink-body)] hover:text-white')}
              >
                <PanelLeftClose className="h-[18px] w-[18px]" />
              </button>
            </Named>
          </div>
        )}
      </div>

      <nav
        aria-label="Sections"
        className={cn('shrink-0', isStrip ? 'flex flex-col items-center gap-1' : 'space-y-0.5 px-2.5')}
      >
        {PLACES.map((section) => (
          <Item
            key={section.key}
            icon={section.icon}
            label={section.label}
            active={section.key === activeSection}
            onClick={() => onSelectSection(section.key)}
            onPreload={onPreloadSection ? () => onPreloadSection(section.key) : undefined}
          >
            {section.key === 'friends' && liveCount > 0 && (
              <span className="font-semibold text-[var(--accent-ember)]">
                <RollingNumber value={liveCount} />
                <span className="sr-only"> playing</span>
              </span>
            )}
          </Item>
        ))}

        {running.map(({ key, tab, userUri, icon, label, title, note }) => (
          <Item
            key={key}
            icon={icon}
            label={label}
            title={title}
            active={tab != null && tab === activeTab}
            onClick={() => {
              if (userUri) open(userUri);
              else if (tab) onNavigate(tab);
              else onNavigate('profiles');
            }}
            onPreload={onPreloadTab ? () => onPreloadTab(tab ?? 'profiles') : undefined}
          >
            {note}
          </Item>
        ))}
      </nav>

      <div
        className={cn(
          'shrink-0 border-t border-white/[0.07]',
          isStrip ? 'mx-3.5 mt-2 flex justify-center pt-2 pb-1' : 'relative mx-2.5 mt-3 pt-3 pb-1.5',
        )}
      >
        <Item
          icon={LIBRARY.icon}
          label={LIBRARY.label}
          active={activeSection === 'library'}
          isStrong
          onClick={() => onSelectSection('library')}
          onPreload={onPreloadSection ? () => onPreloadSection('library') : undefined}
        >
          {!isStrip && (
            <Maximize2
              aria-hidden="true"
              // Leaves room for the plus, which is no part of this button.
              className="mr-[34px] h-4 w-4 text-[var(--ink-body)] group-hover/nav:text-white"
            />
          )}
        </Item>
        {!isStrip && (
          <NewButton className="tactile-press-icon absolute top-3 right-0 flex h-10 w-10 items-center justify-center rounded-[8px] text-[var(--ink-body)]">
            <Plus aria-hidden="true" className="h-5 w-5" />
          </NewButton>
        )}
      </div>

      {tree}

      {isStrip ? (
        <div className="flex shrink-0 flex-col items-center gap-1 pt-2 pb-3">
          {foot(layout)}
          <Named name="Show the whole panel" side="right">
            <button
              type="button"
              onClick={() => onExpand()}
              aria-label="Show the whole panel"
              className={cn(
                ICON_BUTTON,
                '-order-1 h-10 w-10 text-[var(--ink-body)] hover:text-white',
              )}
            >
              <PanelLeftOpen className="h-[18px] w-[18px]" />
            </button>
          </Named>
        </div>
      ) : (
        <div className="shrink-0">{foot(layout)}</div>
      )}
    </div>
  );
});

interface ItemProps {
  icon: Running['icon'];
  label: string;
  title?: string;
  active: boolean;
  /** Stands above what follows it. */
  isStrong?: boolean;
  onClick: () => void;
  onPreload?: () => void;
  /** What there is to say about it: a number, or that it plays. */
  children?: ReactNode;
}

function NavButton({ icon: Icon, label, title, active, isStrong, onClick, onPreload, children }: ItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={onPreload}
      onFocus={onPreload}
      title={title}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group/nav relative flex h-10 w-full cursor-pointer items-center gap-3 rounded-[8px] px-2.5 text-[14px] transition-[color,background-color] duration-150 ease-out select-none',
        FOCUS,
        isStrong ? 'font-semibold' : 'font-medium',
        active
          ? 'bg-[var(--surface-raised)] text-white'
          : 'text-[var(--ink-secondary)] hover:bg-white/[0.05] hover:text-white',
        isStrong && 'text-white',
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          'h-[18px] w-[18px] shrink-0',
          active || isStrong ? 'text-white' : 'text-[var(--ink-body)]',
        )}
      />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {children && <span className="shrink-0 text-[13px]">{children}</span>}
    </button>
  );
}

/** The same as an icon. The one of the page on the screen has the color of the track. */
function StripButton({ icon: Icon, label, title, active, onClick, onPreload, children }: ItemProps) {
  return (
    <Named name={title ?? label} side="right">
      <button
        type="button"
        onClick={onClick}
        onMouseEnter={onPreload}
        onFocus={onPreload}
        aria-label={title ?? label}
        aria-current={active ? 'page' : undefined}
        className={cn(
          ICON_BUTTON,
          'relative h-10 w-11',
          active
            ? 'text-[var(--accent-ember)]'
            : 'text-[var(--ink-secondary)] hover:text-white',
        )}
      >
        <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={active ? 2.5 : 2} />
        {children && (
          <span className="absolute top-0.5 left-[31px] text-[12px] leading-none">{children}</span>
        )}
      </button>
    </Named>
  );
}

/** An icon with its name in a tooltip. */
export function Named({
  name,
  side,
  children,
}: {
  name: string;
  side: 'right' | 'bottom';
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} className="text-[13px]">
        {name}
      </TooltipContent>
    </Tooltip>
  );
}
