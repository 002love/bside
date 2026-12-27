import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  ChevronsUpDown,
  UserRound,
  Loader2,
  LogIn,
  LogOut,
  Settings,
} from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import { PixelEq } from '@/components/PixelEq';
import { Button } from '@/components/ui/button';
import { PopoverSurface } from '@/components/ui/popover';
import { signOutOfSpotify } from '@/lib/authApi';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

export interface AccountBadgeProps {
  profile: AccountProfile | null;
  liveItem?: LiveFriendItem | null;
  onOpenProfile: (uri: string) => void;
  /** Opens your own stats. */
  onOpenStats?: () => void;
  onConnectSpotify?: () => void;
  onSignedOut?: () => void;
  onOpenSettings?: () => void;
  /** `strip` is the picture alone. */
  layout?: 'strip' | 'sidebar';
}

export function AccountBadge({
  profile,
  liveItem,
  onOpenProfile,
  onOpenStats,
  onConnectSpotify,
  onSignedOut,
  onOpenSettings,
  layout = 'sidebar',
}: AccountBadgeProps) {
  const isStrip = layout === 'strip';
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
      <Button
        type="button"
        size="md"
        onClick={handleConnectSpotify}
        aria-label="Connect Spotify"
        title={isStrip ? 'Connect Spotify' : undefined}
        className={cn(
          'justify-center border-transparent bg-[#1db954] text-[#051209] hover:bg-[#22cc5e]',
          isStrip ? 'h-10 w-10 px-0' : 'w-full',
        )}
      >
        <LogIn className="h-3.5 w-3.5" />
        {!isStrip && <span>Connect Spotify</span>}
      </Button>
    );
  }

  const displayName = profile.display_name || profile.username;
  const isListening = Boolean(liveItem?.playing);
  const openProfile = () => {
    setOpen(false);
    onOpenProfile(profile.user_uri);
  };

  return (
    <div ref={containerRef} className={cn('relative', !isStrip && 'w-full')}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={isStrip ? `Your account, ${displayName}` : undefined}
        title={isStrip ? displayName : undefined}
        className={cn(
          'tactile-press flex cursor-pointer items-center text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
          isStrip
            ? 'justify-center rounded-full p-1'
            : 'w-full gap-3 rounded-[9px] px-2 py-2 hover:bg-[var(--bg-hover)]',
          open && !isStrip && 'bg-[var(--bg-active)]',
        )}
      >
        <UserAvatar
          name={displayName}
          imageUrl={profile.image_url}
          size="md"
          isSelf
          isLive={isListening}
          ringColor={isListening ? livePalette.accent : undefined}
          className="h-[34px] w-[34px]"
        />
        {!isStrip && (
          <>
            <span className="min-w-0 flex-1 leading-[1.4]">
              <span className="block truncate text-[14px] text-white">{displayName}</span>
              <span className="block truncate text-[13px] text-[var(--ink-body)]">
                {isListening ? liveItem?.track_name : `@${profile.username}`}
              </span>
            </span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
          </>
        )}
      </button>

      <PopoverSurface
        open={open}
        onClose={closePopover}
        anchorRef={containerRef}
        align="start"
        preferredWidth={264}
        role="dialog"
        aria-label="Connected Spotify account"
        className="overflow-y-auto p-1.5"
      >
        <button type="button" onClick={openProfile} className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-white/[0.07]">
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
            <p className="mt-0.5 truncate text-[12px] text-[var(--ink-muted)]">
              @{profile.username}
            </p>
          </div>
        </button>

        {liveItem && (
          <>
            <div className="mx-2 my-1 h-px bg-white/[0.06]" />
            <div className="px-2.5 py-2">
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)]">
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
              <div className="truncate text-[12px] text-[var(--ink-secondary)]">
                {liveItem.all_artists}
              </div>
            </div>
          </>
        )}

        <div className="mx-2 my-1 h-px bg-white/[0.06]" />

        <div className="flex flex-col gap-0.5">
          <button type="button" onClick={openProfile}
            className="tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-xs font-medium text-white/90 hover:bg-white/[0.07] hover:text-white">
            <UserRound className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
            Your profile
          </button>
          {onOpenStats && (
            <button
              type="button"
              onClick={() => {
                onOpenStats();
                setOpen(false);
              }}
              className="tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-xs font-medium text-white/90 transition-colors hover:bg-white/[0.07] hover:text-white"
            >
              <BarChart3 className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
              <span>Your stats</span>
            </button>
          )}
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
