import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { PixelEq } from '@/components/PixelEq';
import { UserAvatar } from '@/components/UserAvatar';
import { PasswordSettings } from '@/components/settings/PasswordSettings';
import {
  SettingsButton,
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/primitives';
import { settingsButtonClass } from '@/components/settings/shared';
import { signOutOfSpotify, spotifyProfileUrl } from '@/lib/authApi';
import { useCoverAccent } from '@/lib/extractColor';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

const CONFIRM_WINDOW_MS = 4000;

export interface AccountSettingsProps {
  profile: AccountProfile | null;
  liveItem: LiveFriendItem | null;
  onConnectSpotify: () => void;
  onSignedOut: () => void;
}

export function AccountSettings({
  profile,
  liveItem,
  onConnectSpotify,
  onSignedOut,
}: AccountSettingsProps) {
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);

  const palette = useCoverAccent(
    liveItem?.cover_url ?? profile?.image_url,
    liveItem?.track_uri || profile?.user_uri,
  );

  useEffect(() => {
    if (!confirmingSignOut) return;
    const timer = window.setTimeout(() => setConfirmingSignOut(false), CONFIRM_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [confirmingSignOut]);

  if (!profile) {
    return (
      <div className="space-y-8">
        <SettingsGroup>
          <div className="flex flex-col items-center px-6 py-10 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-[16px] bg-[rgba(29,185,84,0.12)] shadow-[inset_0_0_0_1px_rgba(29,185,84,0.3)]">
              <BrandMark size={30} />
            </div>
            <h3 className="mt-4 text-[16px] font-semibold tracking-[-0.02em] text-white">
              Connect your Spotify account
            </h3>
            <p className="mt-1.5 max-w-[340px] text-[13px] leading-relaxed text-[var(--ink-body)]">
              bside needs Spotify access to stream your friends&apos; live activity and keep your
              listening history in sync.
            </p>
            <SettingsButton variant="spotify" className="mt-5 h-9 px-4" onClick={onConnectSpotify}>
              <LogIn className="h-4 w-4" />
              Connect Spotify
            </SettingsButton>
          </div>
        </SettingsGroup>
        <PasswordSettings />
      </div>
    );
  }

  const displayName = profile.display_name || profile.username;
  const isListening = Boolean(liveItem?.playing);

  const handleSignOut = async () => {
    if (!confirmingSignOut) {
      setConfirmingSignOut(true);
      setSignOutFailed(false);
      return;
    }
    setSigningOut(true);
    const ok = await signOutOfSpotify();
    setSigningOut(false);
    setConfirmingSignOut(false);
    if (ok) {
      onSignedOut();
    } else {
      setSignOutFailed(true);
    }
  };

  return (
    <div className="space-y-8">
      {/* Profile hero, tinted with whatever the user is playing (or their avatar) */}
      <div className="relative overflow-hidden rounded-[14px] bg-[var(--surface-group)] shadow-[inset_0_0_0_1px_var(--hairline),inset_0_1px_0_rgba(255,255,255,0.04)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 transition-[background] duration-700"
          style={{
            background: `radial-gradient(120% 140% at 0% 0%, rgba(${palette.rgb}, 0.32) 0%, rgba(${palette.rgb}, 0.1) 45%, rgba(19, 19, 23, 0) 80%)`,
          }}
        />
        <div className="relative flex items-center gap-4 px-5 py-5">
          <UserAvatar
            name={displayName}
            imageUrl={profile.image_url}
            size="xl"
            isSelf
            isLive={isListening}
            ringColor={isListening ? palette.accent : undefined}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[18px] font-semibold tracking-[-0.02em] text-white">
              {displayName}
            </div>
            <div className="mt-0.5 truncate text-[13px] text-[var(--ink-body)]">
              @{profile.username}
            </div>
            <div className="mt-2.5 flex min-w-0 items-center gap-1.5 text-[12px]">
              {isListening && liveItem ? (
                <>
                  <PixelEq active color={palette.accent} className="h-2.5 shrink-0" />
                  <span className="truncate text-[var(--ink-body)]">
                    <span className="font-medium text-white">{liveItem.track_name}</span>
                    {liveItem.all_artists ? ` · ${liveItem.all_artists}` : ''}
                  </span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--spotify)]" />
                  <span className="text-[var(--ink-body)]">Connected to Spotify</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      <SettingsSection title="Spotify">
        <SettingsGroup>
          <SettingsRow
            label="Spotify profile"
            description={`open.spotify.com/user/${profile.username}`}
            control={
              <a
                href={spotifyProfileUrl(profile.username)}
                target="_blank"
                rel="noreferrer"
                className={settingsButtonClass('default')}
              >
                Open
                <ExternalLink className="h-3.5 w-3.5 text-[var(--ink-body)]" />
              </a>
            }
          />
          <SettingsRow
            label="Reconnect"
            description="Sign in again if the live feed stops updating."
            control={
              <SettingsButton onClick={onConnectSpotify}>
                <RefreshCw className="h-3.5 w-3.5 text-[var(--ink-body)]" />
                Reconnect
              </SettingsButton>
            }
          />
        </SettingsGroup>
      </SettingsSection>

      <PasswordSettings />

      <SettingsSection title="Sign out">
        <SettingsGroup>
          <SettingsRow
            label="Sign out of Spotify"
            description="Removes the saved Spotify sign-in from this bside server. Your listening history is kept."
            control={
              <div className="flex items-center gap-1.5">
                {confirmingSignOut && !signingOut && (
                  <SettingsButton variant="ghost" onClick={() => setConfirmingSignOut(false)}>
                    Cancel
                  </SettingsButton>
                )}
                <SettingsButton
                  variant="danger"
                  disabled={signingOut}
                  onClick={() => void handleSignOut()}
                  className="min-w-[96px]"
                >
                  {signingOut ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <LogOut className="h-3.5 w-3.5" />
                  )}
                  {confirmingSignOut ? 'Confirm sign out' : 'Sign out'}
                </SettingsButton>
              </div>
            }
          />
        </SettingsGroup>
        {signOutFailed && (
          <SettingsNotice tone="danger">
            Couldn&apos;t sign out. Check that the bside server is reachable and try again.
          </SettingsNotice>
        )}
      </SettingsSection>
    </div>
  );
}
