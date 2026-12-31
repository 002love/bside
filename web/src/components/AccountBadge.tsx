import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  MoreHorizontal,
  Loader2,
  LogIn,
  LogOut,
  Settings,
} from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import { Button } from '@/components/ui/button';
import { PopoverSurface } from '@/components/ui/popover';
import { signOutOfSpotify } from '@/lib/authApi';
import { useCoverAccent, useCoverLamps } from '@/lib/extractColor';
import { cn } from '@/lib/utils';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

export interface AccountBadgeProps {
  profile: AccountProfile | null;
  liveItem?: LiveFriendItem | null;
  onOpenProfile: (uri: string) => void;
  active?: boolean;
  onConnectSpotify?: () => void;
  onSignedOut?: () => void;
  onOpenSettings?: () => void;
  /** The collapsed sidebar stacks the menu above the portrait. */
  layout?: 'strip' | 'sidebar' | 'row';
}

export function AccountBadge({
  profile,
  liveItem,
  onOpenProfile,
  active,
  onConnectSpotify,
  onSignedOut,
  onOpenSettings,
  layout = 'sidebar',
}: AccountBadgeProps) {
  const compact = layout !== 'sidebar';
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
  const portraitUrl = profile?.image_url ?? liveItem?.user_image_url;
  const portrait = useCoverAccent(portraitUrl, profile?.user_uri);
  const lamps = useCoverLamps(portraitUrl) ?? [portrait.accent];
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
        title={compact ? 'Connect Spotify' : undefined}
        className={cn(
          'justify-center border-transparent bg-[#1db954] text-[#051209] hover:bg-[#22cc5e]',
          compact ? 'h-10 w-10 px-0' : 'w-full',
        )}
      >
        <LogIn className="h-3.5 w-3.5" />
        {!compact && <span>Connect Spotify</span>}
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
    <div
      ref={containerRef}
      style={
        {
          '--lamp-1': lamps[0],
          '--lamp-2': lamps[1 % lamps.length],
          '--lamp-3': lamps[2 % lamps.length],
        } as CSSProperties
      }
      data-layout={layout}
      data-active={active || undefined}
      data-open={open || undefined}
      className={cn(
        'account-badge relative isolate flex items-center',
        layout === 'strip' && 'flex-col-reverse',
        compact ? 'rounded-full' : 'w-full rounded-[9px] pr-1',
      )}
    >
      <span aria-hidden="true" className="account-light" />
      <button
        type="button"
        onClick={openProfile}
        aria-current={active ? 'page' : undefined}
        aria-label={`Your profile, ${displayName}`}
        title={compact ? `Your profile, ${displayName}` : undefined}
        className={cn(
          'tactile-press flex min-w-0 cursor-pointer items-center text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]',
          compact ? 'rounded-full p-1' : 'flex-1 gap-3 rounded-[9px] px-2 py-2',
        )}
      >
        <UserAvatar
          name={displayName}
          imageUrl={portraitUrl}
          size="md"
          isSelf
          isLive={isListening}
          ringColor={isListening ? livePalette.accent : undefined}
          className="h-[34px] w-[34px]"
        />
        {!compact && (
          <span className="min-w-0 flex-1 leading-[1.4]">
            <span className="block truncate text-[14px] text-white">{displayName}</span>
            <span className="account-badge-note block truncate text-[13px]">
              {isListening ? liveItem?.track_name : `@${profile.username}`}
            </span>
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Account menu"
        title="Account menu"
        className="group/menu tactile-press-icon flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none aria-expanded:text-white"
      >
        <MoreHorizontal className="size-5 motion-safe:transition-transform motion-safe:group-hover/menu:scale-110 motion-safe:group-aria-expanded/menu:scale-110" />
      </button>

      <PopoverSurface
        open={open}
        onClose={closePopover}
        anchorRef={containerRef}
        align={layout === 'row' ? 'end' : 'start'}
        preferredWidth={202}
        role="dialog"
        aria-label="Connected Spotify account"
        className="overflow-y-auto p-1.5"
      >
        <div className="flex flex-col gap-0.5">
          {onOpenSettings && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
              className="tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.07] hover:text-white"
            >
              <Settings className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
              <span>Account settings</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={loggingOut}
            className="tactile-press flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[13px] font-medium text-[var(--ink-muted)] transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-45"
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
