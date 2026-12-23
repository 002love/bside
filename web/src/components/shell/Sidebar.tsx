import { memo, type MouseEvent, type ReactNode } from 'react';
import { AudioLines, Headphones, QrCode, Settings } from 'lucide-react';
import { motion } from 'motion/react';
import { BrandMark } from '@/components/BrandMark';
import { InfoTooltip } from '@/components/InfoTooltip';
import { PixelEq } from '@/components/PixelEq';
import { RollingNumber } from '@/components/RollingNumber';
import { SECTIONS, type SectionKey } from '@/components/shell/sections';
import { UserAvatar, lookupAvatar } from '@/components/UserAvatar';
import { SPRING_SNAPPY } from '@/components/ui/motion';
import { useListenAlongState } from '@/headless';
import type { NavKey } from '@/hooks/useAppRouter';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';
import type { AvatarMap, LiveFriendItem } from '@/types/api';

export interface SidebarParty {
  paused: boolean;
  guests: number;
}

export interface SidebarProps {
  activeTab: NavKey;
  activeSection: SectionKey | null;
  /** Friends playing right now, without you. */
  liveFriends: LiveFriendItem[];
  avatarMap: AvatarMap;
  focusedFriendUri: string | null;
  party: SidebarParty | null;
  /** People in the running Jam who hear the music, or null when there is none. */
  jamListeners: number | null;
  settingsOpen: boolean;
  settingsShortcut: string;
  /** Line above the account while a new version is out. */
  updateNotice: ReactNode;
  /** Account button at the bottom. */
  account: ReactNode;
  onSelectSection: (section: SectionKey) => void;
  onNavigate: (tab: NavKey) => void;
  onOpenFriend: (userUri: string) => void;
  onOpenSettings: () => void;
  onFriendContextMenu: (event: MouseEvent, friend: LiveFriendItem) => void;
}

export function Sidebar({
  activeTab,
  activeSection,
  liveFriends,
  avatarMap,
  focusedFriendUri,
  party,
  jamListeners,
  settingsOpen,
  settingsShortcut,
  updateNotice,
  account,
  onSelectSection,
  onNavigate,
  onOpenFriend,
  onOpenSettings,
  onFriendContextMenu,
}: SidebarProps) {
  const listenAlong = useListenAlongState();
  const host = listenAlong.active ? listenAlong.target : null;
  const hostAccent = useCoverAccent(host?.cover_url, host?.track_uri || host?.user_uri).accent;

  const showListenAlong = listenAlong.active || activeTab === 'listen-along';
  const showParty = party != null || activeTab === 'party';
  const showJam = jamListeners != null || activeTab === 'jam';

  return (
    <div className="flex h-full flex-col bg-[var(--bg-rail)]">
      <div className="flex h-[58px] shrink-0 items-center justify-between pr-3 pl-5">
        <button
          type="button"
          onClick={() => onSelectSection('now')}
          title="Open Now"
          className="flex cursor-pointer items-center gap-2.5 rounded-[8px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          <BrandMark size={24} animated={liveFriends.length > 0} />
          <span className="font-display text-[17.5px] font-bold tracking-[-0.035em] text-white">
            bside
          </span>
        </button>
        <InfoTooltip content={`Settings (${settingsShortcut})`} side="bottom">
          <button
            type="button"
            onClick={onOpenSettings}
            aria-haspopup="dialog"
            aria-label="Settings"
            className={cn(
              'tactile-press group inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
              settingsOpen
                ? 'bg-[var(--surface-raised)] text-white'
                : 'text-[var(--ink-body)] hover:bg-[var(--surface-group)] hover:text-white',
            )}
          >
            <Settings className="h-4 w-4 transition-transform duration-500 ease-out group-hover:rotate-45" />
          </button>
        </InfoTooltip>
      </div>

      <nav aria-label="Sections" className="space-y-0.5 px-2.5 pt-1">
        {SECTIONS.map((section) => (
          <NavButton
            key={section.key}
            icon={section.icon}
            label={section.label}
            active={section.key === activeSection}
            onClick={() => onSelectSection(section.key)}
          >
            {section.key === 'now' && liveFriends.length > 0 && (
              <span className="text-[13px] font-semibold text-[var(--accent-ember)]">
                <RollingNumber value={liveFriends.length} />
                <span className="sr-only"> playing</span>
              </span>
            )}
          </NavButton>
        ))}

        {(showListenAlong || showParty || showJam) && (
          <div className="mt-3 space-y-0.5 border-t border-white/[0.07] pt-3">
            {showJam && (
              <NavButton
                icon={AudioLines}
                label="Jam"
                active={activeTab === 'jam'}
                onClick={() => onNavigate('jam')}
              >
                {jamListeners != null && (
                  <span className="text-[13px] text-[var(--ink-secondary)] tabular-nums">
                    {jamListeners} {jamListeners === 1 ? 'person' : 'people'}
                  </span>
                )}
              </NavButton>
            )}
            {showListenAlong && (
              <NavButton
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
              </NavButton>
            )}
            {showParty && (
              <NavButton
                icon={QrCode}
                label="Party queue"
                active={activeTab === 'party'}
                onClick={() => onNavigate('party')}
              >
                {party &&
                  (party.paused ? (
                    <span className="text-[13px] font-medium text-[var(--warning)]">Paused</span>
                  ) : (
                    <span className="text-[13px] text-[var(--ink-secondary)] tabular-nums">
                      {party.guests} {party.guests === 1 ? 'guest' : 'guests'}
                    </span>
                  ))}
              </NavButton>
            )}
          </div>
        )}
      </nav>

      {/* The Now page already shows these friends as cards. */}
      {activeSection !== 'now' && liveFriends.length > 0 ? (
        <div className="mt-6 flex min-h-0 flex-1 flex-col px-2.5">
          <h2 className="px-2.5 pb-2 text-[13px] font-medium text-[var(--ink-body)]">
            Playing now
          </h2>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pb-2">
            {liveFriends.map((friend) => (
              <li key={friend.user_uri}>
                <SidebarFriend
                  friend={friend}
                  avatarUrl={
                    friend.user_image_url ??
                    lookupAvatar(avatarMap, friend.user_uri, friend.user_name)
                  }
                  selected={activeTab === 'profiles' && focusedFriendUri === friend.user_uri}
                  following={listenAlong.isFollowing(friend.user_uri)}
                  onOpen={onOpenFriend}
                  onContextMenu={onFriendContextMenu}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="flex-1" />
      )}

      {updateNotice}
      <div className="shrink-0 border-t border-white/[0.07] p-2.5">{account}</div>
    </div>
  );
}

function NavButton({
  icon: Icon,
  label,
  title,
  active,
  onClick,
  children,
}: {
  icon: typeof Headphones;
  label: string;
  title?: string;
  active: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex h-10 w-full cursor-pointer items-center gap-3 rounded-[8px] px-2.5 text-[14px] font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
        active ? 'text-white' : 'text-[var(--ink-secondary)] hover:bg-white/[0.05] hover:text-white',
      )}
    >
      {active && (
        <motion.span
          layoutId="sidebar-nav-pill"
          transition={SPRING_SNAPPY}
          className="absolute inset-0 rounded-[8px] bg-white/[0.11]"
        />
      )}
      <Icon
        aria-hidden="true"
        className={cn(
          'relative z-10 h-[18px] w-[18px] shrink-0',
          active ? 'text-white' : 'text-[var(--ink-body)]',
        )}
      />
      <span className="relative z-10 min-w-0 flex-1 truncate text-left">{label}</span>
      {children && <span className="relative z-10 shrink-0">{children}</span>}
    </button>
  );
}

const SidebarFriend = memo(function SidebarFriend({
  friend,
  avatarUrl,
  selected,
  following,
  onOpen,
  onContextMenu,
}: {
  friend: LiveFriendItem;
  avatarUrl: string | null;
  selected: boolean;
  following: boolean;
  onOpen: (userUri: string) => void;
  onContextMenu: (event: MouseEvent, friend: LiveFriendItem) => void;
}) {
  const palette = useCoverAccent(friend.cover_url, friend.track_uri || friend.track_name);

  return (
    <button
      type="button"
      onClick={() => onOpen(friend.user_uri)}
      onContextMenu={(event) => onContextMenu(event, friend)}
      title={`Open ${friend.user_name}`}
      className={cn(
        'tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
        selected ? 'bg-white/[0.11]' : 'hover:bg-white/[0.055]',
      )}
    >
      <UserAvatar
        name={friend.user_name}
        imageUrl={avatarUrl}
        size="sm"
        isLive
        ringColor={palette.accent}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-white">{friend.user_name}</span>
        <span className="block truncate text-[12px] text-[var(--ink-secondary)]">
          {friend.track_name}
        </span>
      </span>
      {following && (
        <Headphones
          aria-label="Listening along"
          className="h-3.5 w-3.5 shrink-0"
          style={{ color: palette.accent }}
        />
      )}
    </button>
  );
});
