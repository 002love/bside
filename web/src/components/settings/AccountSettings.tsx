import { memo, useEffect, useState, type ReactNode } from 'react';
import { ExternalLink, LogIn } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { CoverArt } from '@/components/CoverArt';
import { trackProgress } from '@/components/friend/friendStats';
import { AvatarPicture } from '@/components/UserAvatar';
import { HistoryImportSection } from '@/components/settings/HistoryImportSection';
import { PasswordSettings } from '@/components/settings/PasswordSettings';
import { ServerSettings } from '@/components/settings/ServerSettings';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHint,
  SettingsRow,
} from '@/components/settings/primitives';
import { SettingsScene } from '@/components/settings/SettingsScene';
import { TEXT_LINK_CLASS } from '@/components/settings/shared';
import { StageRecord } from '@/components/settings/StageRecord';
import { useLiveClock } from '@/hooks/useLiveFeed';
import { signOutOfSpotify, spotifyProfileUrl } from '@/lib/authApi';
import { useCoverAccent } from '@/lib/extractColor';
import { clearHistoryImportState } from '@/lib/historyImportApi';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

const CONFIRM_WINDOW_MS = 6000;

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
  if (!profile) {
    return (
      <SettingsScene
        title="Connect Spotify"
        lead={
          <>
            <SettingsHint className="text-[16px]">
              Then you see what your friends play, and bside starts to keep your history.
            </SettingsHint>
            <SettingsButton
              variant="spotify"
              className="mt-5 mb-9 h-11 px-6 text-[15px]"
              onClick={onConnectSpotify}
            >
              <LogIn className="h-4 w-4" />
              Connect Spotify
            </SettingsButton>
          </>
        }
        stage={<AccountStage profile={null} liveItem={null} />}
      >
        <SettingsGroup>
          <ServerSettings />
          <PasswordSettings />
        </SettingsGroup>
      </SettingsScene>
    );
  }

  return (
    <SettingsScene
      title={profile.display_name || profile.username}
      stageFirst
      stage={<AccountStage profile={profile} liveItem={liveItem} />}
    >
      <SettingsGroup>
        <SettingsRow
          label="Spotify"
          control={
            <a
              href={spotifyProfileUrl(profile.username)}
              target="_blank"
              rel="noreferrer"
              aria-label={`${profile.username} on Spotify (opens in a new tab)`}
              className={`${TEXT_LINK_CLASS} max-w-[240px]`}
            >
              <span className="truncate">{profile.username}</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            </a>
          }
        />
        <SettingsRow
          label="Friends stopped updating?"
          control={<SettingsButton onClick={onConnectSpotify}>Sign in again</SettingsButton>}
        />
        <ServerSettings />
        <PasswordSettings />
        <SignOutRow onSignedOut={onSignedOut} />
      </SettingsGroup>
      <HistoryImportSection />
    </SettingsScene>
  );
}

function SignOutRow({ onSignedOut }: { onSignedOut: () => void }) {
  const [phase, setPhase] = useState<'idle' | 'asking' | 'busy' | 'failed'>('idle');

  useEffect(() => {
    if (phase !== 'asking') return;
    const timer = window.setTimeout(() => setPhase('idle'), CONFIRM_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const handleClick = async () => {
    if (phase !== 'asking') return setPhase('asking');
    setPhase('busy');
    const ok = await signOutOfSpotify();
    setPhase(ok ? 'idle' : 'failed');
    if (ok) {
      clearHistoryImportState();
      onSignedOut();
    }
  };

  return (
    <SettingsRow
      label="Sign out of Spotify"
      control={
        <span className="flex items-center gap-4">
          {phase === 'asking' && (
            <button type="button" onClick={() => setPhase('idle')} className={TEXT_LINK_CLASS}>
              Cancel
            </button>
          )}
          <SettingsButton
            variant="danger"
            disabled={phase === 'busy'}
            onClick={() => void handleClick()}
          >
            {phase === 'asking' ? 'Yes, sign out' : 'Sign out'}
          </SettingsButton>
        </span>
      }
    >
      {phase === 'asking' && <SettingsHint>Your listening history stays here.</SettingsHint>}
      {phase === 'failed' && (
        <SettingsHint tone="danger">
          That did not work. Check that bside is running and try again.
        </SettingsHint>
      )}
    </SettingsRow>
  );
}

/** Ticks once a second on the shared live clock so AccountStage never re-renders. */
const AccountStageRecord = memo(function AccountStageRecord({
  label,
  timestampMs,
  durationMs,
  color,
}: {
  label: ReactNode;
  timestampMs: number;
  durationMs: number | null | undefined;
  color: string;
}) {
  const now = useLiveClock(true);
  const played = (trackProgress(timestampMs, durationMs ?? null, now)?.percent ?? 100) / 100;
  return (
    <StageRecord
      label={label}
      progress={played}
      color={color}
      spinning
      className="absolute top-[2.5%] right-0 h-[95%]"
    />
  );
});

/** You as your friends are shown on Now: what you play, and your face on the record. */
function AccountStage({
  profile,
  liveItem,
}: {
  profile: AccountProfile | null;
  liveItem: LiveFriendItem | null;
}) {
  const playing = liveItem?.playing && liveItem.track_name ? liveItem : null;
  const palette = useCoverAccent(playing?.cover_url, playing?.track_uri);
  const face = profile ? (
    <AvatarPicture
      name={profile.display_name || profile.username}
      imageUrl={profile.image_url}
      onRecord
    />
  ) : (
    <span className="flex h-full w-full items-center justify-center bg-[#15151a]">
      <BrandMark size={96} className="h-1/2 w-1/2" />
    </span>
  );

  if (!playing) {
    return (
      <StageRecord
        label={face}
        className="w-[min(72vw,300px)] self-center justify-self-center max-lg:my-5 lg:mb-10 lg:w-[min(76%,66vh)]"
      />
    );
  }
  return (
    <div className="w-[min(86vw,420px)] self-center justify-self-center max-lg:my-5 lg:mb-10 lg:w-[min(84%,100vh)]">
      <div className="relative aspect-[1.66]">
        <AccountStageRecord
          label={face}
          timestampMs={playing.timestamp_ms}
          durationMs={playing.duration_ms}
          color={palette.accent}
        />
        <CoverArt
          src={playing.cover_url}
          alt=""
          className="absolute inset-y-0 left-0 aspect-square h-full w-auto rounded-[4px] shadow-[8px_0_24px_rgba(0,0,0,0.55)]"
        />
      </div>
      <p className="mt-4 truncate text-[15px] text-white lg:text-[18px]">{playing.track_name}</p>
      <p className="truncate text-[14px] text-[var(--ink-secondary)] lg:text-[16px]">
        {playing.all_artists}
      </p>
    </div>
  );
}
