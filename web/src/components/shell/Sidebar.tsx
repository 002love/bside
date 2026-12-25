import { memo, type ReactNode } from 'react';
import {
  AudioLines,
  Headphones,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  QrCode,
  Settings,
} from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { PixelEq } from '@/components/PixelEq';
import { RollingNumber } from '@/components/RollingNumber';
import { NewButton } from '@/components/library/edit/FolderNew';
import { LibraryTree } from '@/components/shell/LibraryTree';
import { SECTIONS, type SectionKey } from '@/components/shell/sections';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useListenAlongState } from '@/headless';
import type { NavKey } from '@/hooks/useAppRouter';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';

export interface SidebarParty {
  paused: boolean;
  guests: number;
}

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
  party: SidebarParty | null;
  /** People in the running Jam who hear the music, or null when there is none. */
  jamListeners: number | null;
  settingsOpen: boolean;
  settingsShortcut: string;
  openFolders: ReadonlySet<string>;
  /** Stays at the bottom: a new version, and the account. */
  foot: (layout: SidebarLayout) => ReactNode;
  onSelectSection: (section: SectionKey) => void;
  onNavigate: (tab: NavKey) => void;
  onOpenSettings: () => void;
  onShrink: () => void;
  onExpand: (folderId?: string) => void;
  onToggleFolder: (folderId: string) => void;
}

const LIBRARY = SECTIONS.find((section) => section.key === 'library')!;
const PLACES = SECTIONS.filter((section) => section !== LIBRARY);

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
  onOpenSettings,
  onShrink,
  onExpand,
  onToggleFolder,
}: SidebarProps) {
  const isStrip = layout === 'strip';
  const listenAlong = useListenAlongState();
  const host = listenAlong.active ? listenAlong.target : null;
  const hostAccent = useCoverAccent(host?.cover_url, host?.track_uri || host?.user_uri).accent;

  const showListenAlong = listenAlong.active || activeTab === 'listen-along';
  const showParty = party != null || activeTab === 'party';
  const showJam = jamListeners != null || activeTab === 'jam';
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
          onClick={() => onSelectSection('now')}
          title="Open Now"
          aria-label="bside, open Now"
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
          >
            {section.key === 'now' && liveCount > 0 && (
              <span className="font-semibold text-[var(--accent-ember)]">
                <RollingNumber value={liveCount} />
                <span className="sr-only"> playing</span>
              </span>
            )}
          </Item>
        ))}

        {showJam && (
          <Item
            icon={AudioLines}
            label="Jam"
            active={activeTab === 'jam'}
            onClick={() => onNavigate('jam')}
          >
            {jamListeners != null && (
              <Count
                n={jamListeners}
                unit={jamListeners === 1 ? 'person' : 'people'}
                isShort={isStrip}
              />
            )}
          </Item>
        )}
        {showListenAlong && (
          <Item
            icon={Headphones}
            label={host ? `With ${host.user_name}` : 'Listen along'}
            title={host ? `Listening along with ${host.user_name}` : undefined}
            active={activeTab === 'listen-along'}
            onClick={() => onNavigate('listen-along')}
          >
            {host && (
              <PixelEq
                active={listenAlong.status === 'synced' && host.playing}
                color={hostAccent}
                className="h-2.5 shrink-0"
              />
            )}
          </Item>
        )}
        {showParty && (
          <Item
            icon={QrCode}
            label="Party queue"
            title={party?.paused ? 'Party queue, paused' : undefined}
            active={activeTab === 'party'}
            onClick={() => onNavigate('party')}
          >
            {party &&
              (party.paused && !isStrip ? (
                <span className="font-medium text-[var(--warning)]">Paused</span>
              ) : (
                <Count
                  n={party.guests}
                  unit={party.guests === 1 ? 'guest' : 'guests'}
                  isShort={isStrip}
                  className={party.paused ? 'text-[var(--warning)]' : undefined}
                />
              ))}
          </Item>
        )}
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

function Count({
  n,
  unit,
  isShort,
  className,
}: {
  n: number;
  unit: string;
  isShort: boolean;
  className?: string;
}) {
  return (
    <span className={cn('text-[var(--ink-secondary)] tabular-nums', className)}>
      {n}
      <span className={isShort ? 'sr-only' : undefined}> {unit}</span>
    </span>
  );
}

interface ItemProps {
  icon: typeof Headphones;
  label: string;
  title?: string;
  active: boolean;
  /** Stands above what follows it. */
  isStrong?: boolean;
  onClick: () => void;
  /** What there is to say about it: a number, or that it plays. */
  children?: ReactNode;
}

function NavButton({ icon: Icon, label, title, active, isStrong, onClick, children }: ItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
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
function StripButton({ icon: Icon, label, title, active, onClick, children }: ItemProps) {
  return (
    <Named name={title ?? label} side="right">
      <button
        type="button"
        onClick={onClick}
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
