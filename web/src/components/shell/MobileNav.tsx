import type { ReactNode } from 'react';
import { Search, Settings } from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import type { AccountProfile } from '@/types/api';
import { BrandMark } from '@/components/BrandMark';
import { SECTIONS, type SectionKey } from '@/components/shell/sections';
import { cn } from '@/lib/utils';

const BAR_ICON =
  'tactile-press-icon inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-[9px] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]';

export function MobileTopBar({
  animated,
  updateNotice,
  isSearching,
  onOpenHome,
  onOpenSearch,
  onOpenSettings,
}: {
  animated: boolean;
  /** Shown in a narrow window, not on phones: bside is not updated from there. */
  updateNotice: ReactNode;
  /** The search page is open, with the field on top. */
  isSearching: boolean;
  onOpenHome: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center border-b border-white/[0.06] bg-[var(--bg-canvas)] pr-3.5 pl-6 lg:hidden">
      <button
        type="button"
        onClick={onOpenHome}
        title="Home"
        className="flex h-10 shrink-0 cursor-pointer items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
      >
        <BrandMark size={20} animated={animated} />
        <span className="font-display text-[16px] font-bold tracking-[-0.035em] text-white">
          bside
        </span>
      </button>
      <div className="flex min-w-0 flex-1 justify-end pl-6">
        <div className="hidden min-w-0 md:block">{updateNotice}</div>
      </div>
      <button
        type="button"
        onClick={onOpenSearch}
        aria-label="Search"
        aria-current={isSearching ? 'page' : undefined}
        className={cn(BAR_ICON, isSearching ? 'text-white' : 'text-[var(--ink-secondary)]')}
      >
        <Search className="h-5 w-5" strokeWidth={isSearching ? 2.5 : 2} />
      </button>
      <button
        type="button"
        onClick={onOpenSettings}
        aria-haspopup="dialog"
        aria-label="Settings"
        className={cn(BAR_ICON, 'text-[var(--ink-secondary)]')}
      >
        <Settings className="h-5 w-5" />
      </button>
    </div>
  );
}

/**
 * The sections, under the thumb. Sits below the player like in other music apps. The labels have
 * some room of their own below, so they move up a little less than the line at the edge asks for.
 */
export function MobileTabBar({
  activeSection,
  profile,
  liveCount,
  onSelectSection,
  onPreloadSection,
}: {
  activeSection: SectionKey | null;
  profile: AccountProfile | null;
  liveCount: number;
  onSelectSection: (section: SectionKey) => void;
  onPreloadSection?: (section: SectionKey) => void;
}) {
  return (
    <nav
      aria-label="Sections"
      className="edge-x grid shrink-0 grid-cols-4 border-t border-white/[0.07] bg-[var(--bg-rail)] pb-[max(0px,calc(env(safe-area-inset-bottom)-12px))] lg:hidden"
    >
      {SECTIONS.map(({ key, label, icon: Icon }) => {
        const active = key === activeSection;
        return (
          <button
            key={key}
            type="button"
            aria-current={active ? 'page' : undefined}
            onClick={() => onSelectSection(key)}
            onMouseEnter={onPreloadSection ? () => onPreloadSection(key) : undefined}
            onFocus={onPreloadSection ? () => onPreloadSection(key) : undefined}
            className={cn(
              'tactile-press flex h-14 cursor-pointer flex-col items-center justify-center gap-1 text-[12px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--border-focus)]',
              active ? 'text-white' : 'text-[var(--ink-body)]',
            )}
          >
            <span className="relative">
              {key === 'you' && profile ? (
                <span aria-hidden="true" className="flex">
                  <UserAvatar
                    name={profile.display_name || profile.username}
                    imageUrl={profile.image_url}
                    size="sm"
                    className="h-5 w-5"
                    ringColor={active ? 'white' : undefined}
                  />
                </span>
              ) : (
                <Icon className="h-5 w-5" strokeWidth={active ? 2.25 : 1.75} aria-hidden="true" />
              )}
              {key === 'friends' && liveCount > 0 && (
                <span className="absolute -top-1 left-[17px] text-[12px] leading-none font-semibold text-[var(--accent-ember)] tabular-nums">
                  {liveCount}
                  <span className="sr-only"> playing</span>
                </span>
              )}
            </span>
            {label}
          </button>
        );
      })}
    </nav>
  );
}
