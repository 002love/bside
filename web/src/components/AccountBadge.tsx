import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronsUpDown,
  ExternalLink,
  Filter,
  Loader2,
  LogIn,
  LogOut,
  Settings,
  Users,
} from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import { PixelEq } from '@/components/PixelEq';
import { Button } from '@/components/ui/button';
import { PopoverSurface } from '@/components/ui/popover';
import { signOutOfSpotify, spotifyProfileUrl } from '@/lib/authApi';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

export interface AccountBadgeProps {
  profile: AccountProfile | null;
  liveItem?: LiveFriendItem | null;
  isFilteredToSelf?: boolean;
  onFilterSelf?: () => void;
  onConnectSpotify?: () => void;
  onSignedOut?: () => void;
  onOpenSettings?: () => void;
  layout?: 'compact' | 'sidebar';
  className?: string;
}

export function AccountBadge({
  profile,
  liveItem,
  isFilteredToSelf = false,
  onFilterSelf,
  onConnectSpotify,
  onSignedOut,
  onOpenSettings,
  layout = 'sidebar',
  className,
}: AccountBadgeProps) {
  const [open, setOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (profile) {
      setSignedOut(false);
    }
  }, [profile]);

  const handleConnectSpotify = useCallback(() => {
    onConnectSpotify?.();
  }, [onConnectSpotify]);

  const handleSignOut = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    const ok = await signOutOfSpotify();
    setLoggingOut(false);
    if (ok) {
      setSignedOut(true);
      setOpen(false);
      onSignedOut?.();
    }
  }, [loggingOut, onSignedOut]);

  const closePopover = useCallback(() => setOpen(false), []);
  const livePalette = useCoverAccent(
    liveItem?.cover_url,
    liveItem?.track_uri || liveItem?.track_name,
  );

  if (!profile || signedOut) {
    return (
      <div className={cn('relative', layout === 'sidebar' ? 'w-full' : 'inline-block', className)}>
        <Button
          type="button"
          size="md"
          onClick={handleConnectSpotify}
          className={cn(
            'border-transparent bg-[#1db954] text-[#051209] hover:bg-[#22cc5e]',
            layout === 'sidebar' && 'w-full justify-center',
          )}
        >
          <LogIn className="h-3.5 w-3.5" />
          <span>Connect Spotify</span>
        </Button>
      </div>
    );
  }

  const displayName = profile.display_name || profile.username;
  const isListening = Boolean(liveItem?.playing);
  const profileUrl = spotifyProfileUrl(profile.username);

  return (
    <div
      ref={containerRef}
      className={cn('relative', layout === 'sidebar' ? 'w-full' : 'inline-block', className)}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          'tactile-press flex items-center gap-2.5 rounded-[9px] text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] cursor-pointer',
          layout === 'sidebar'
            ? 'w-full px-2 py-2 hover:bg-[var(--bg-hover)]'
            : 'h-8 border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 pr-2.5 pl-1.5 hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]',
          open && 'bg-[var(--bg-active)]',
        )}
      >
        <UserAvatar
          name={displayName}
          imageUrl={profile.image_url}
          size={layout === 'sidebar' ? 'md' : 'sm'}
          isSelf
          isLive={isListening}
          ringColor={isListening ? livePalette.accent : undefined}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-[var(--ink-primary)]">
            {displayName}
          </div>
          {layout === 'sidebar' && (
            <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-[var(--ink-muted)]">
              {isListening ? (
                <>
                  <PixelEq active color={livePalette.accent} className="h-2.5 shrink-0" />
                  <span className="truncate text-[var(--ink-secondary)]">{liveItem?.track_name}</span>
                </>
              ) : (
                <span className="truncate">@{profile.username}</span>
              )}
            </div>
          )}
        </div>
        {layout === 'sidebar' && (
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
        )}
      </button>

      <PopoverSurface
        open={open}
        onClose={closePopover}
        anchorRef={containerRef}
        align={layout === 'sidebar' ? 'start' : 'end'}
        preferredWidth={264}
        role="dialog"
        aria-label="Connected Spotify account"
        className="overflow-y-auto p-1.5"
      >
        <div className="flex items-center gap-3 px-2.5 py-2">
          <UserAvatar
            name={displayName}
            imageUrl={profile.image_url}
            size="lg"
            isSelf
            isLive={isListening}
            ringColor={isListening ? livePalette.accent : undefined}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-white">
              {displayName}
            </div>
            <p className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
              @{profile.username}
            </p>
          </div>
        </div>

        {liveItem && (
          <>
            <div className="mx-2 my-1 h-px bg-white/[0.06]" />
            <div className="px-2.5 py-2">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                {isListening ? (
                  <>
                    <PixelEq active color={livePalette.accent} className="h-2.5 shrink-0" />
                    <span style={{ color: livePalette.accent }}>Playing now</span>
                  </>
                ) : (
                  <span>Last played</span>
                )}
              </div>
              <div className="mt-1 truncate text-xs font-medium text-white">
                {liveItem.track_name}
              </div>
              <div className="truncate text-[11px] text-[var(--ink-secondary)]">
                {liveItem.all_artists}
              </div>
            </div>
          </>
        )}

        <div className="mx-2 my-1 h-px bg-white/[0.06]" />

        <div className="flex flex-col gap-0.5">
          {onFilterSelf && (
            <button
              type="button"
              onClick={() => {
                onFilterSelf();
                setOpen(false);
              }}
              className="tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-xs font-medium text-white/90 transition-colors hover:bg-white/[0.07] hover:text-white"
            >
              {isFilteredToSelf ? (
                <>
                  <Users className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
                  <span>Show everyone</span>
                </>
              ) : (
                <>
                  <Filter className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
                  <span>Filter to my stats</span>
                </>
              )}
            </button>
          )}
          <a
            href={profileUrl}
            target="_blank"
            rel="noreferrer"
            className="tactile-press flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.07] hover:text-white"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
            <span>Open Spotify profile</span>
          </a>
          {onOpenSettings && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
              className="tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.07] hover:text-white"
            >
              <Settings className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
              <span>Settings</span>
            </button>
          )}

          <div className="mx-2 my-1 h-px bg-white/[0.06]" />

          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={loggingOut}
            className="tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-xs font-medium text-[var(--ink-muted)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-45"
          >
            {loggingOut ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>Sign out</span>
          </button>
        </div>
      </PopoverSurface>
    </div>
  );
}
