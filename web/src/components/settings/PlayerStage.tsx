import { Loader2 } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { CoverArt } from '@/components/CoverArt';
import { StageRecord } from '@/components/settings/StageRecord';
import { usePlayerState } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import {
  isPlayingElsewhere,
  isPlayerStarting,
  playerSetupProgress,
  qualityOption,
  type AudioOutputDevice,
  type SoloistStateSnapshot,
} from '@/lib/soloistApi';
import { isDjVoiceClip } from '@/lib/utils';

function outputName(status: SoloistStateSnapshot, devices: readonly AudioOutputDevice[]) {
  const chosen = status.settings.audio_device;
  const device = devices.find((it) => (chosen ? it.id === chosen : it.is_default));
  return device?.name ?? chosen ?? 'this computer';
}

/** What the player does right now, in one line and what it means for you in another. */
function stageText(
  status: SoloistStateSnapshot,
  devices: readonly AudioOutputDevice[],
  elsewhere: boolean,
): { title: string; text: string } {
  const sound =
    status.playback.stream?.label ?? `Up to ${qualityOption(status.settings.quality).spec}`;
  switch (status.phase) {
    case 'unsupported':
      return {
        title: `Not on ${status.platform} yet`,
        text: 'bside still controls Spotify on your other devices.',
      };
    case 'downloading':
    case 'starting':
    case 'pairing': {
      const progress = playerSetupProgress(status);
      if (status.phase !== 'pairing' || status.pairing_mode !== 'manual') return progress;
      return {
        title: progress.title,
        text: status.error_code === 'no_listener'
          ? 'Restart Soloist to reconnect.'
          : `Look for “${status.settings.device_name}” in Spotify’s device list.`,
      };
    }
    case 'ready':
      if (elsewhere) {
        return {
          title: 'Ready',
          text: `Press Play here, or pick “${status.settings.device_name}” in Spotify.`,
        };
      }
      if (status.playback.is_active && status.playback.is_playing) {
        return {
          title: 'Playing here',
          text: `${sound}, on ${outputName(status, devices)}`,
        };
      }
      if (status.playback.is_active && (status.playback.is_paused || status.playback.track_uri)) {
        return {
          title: 'Paused here',
          text: `${sound}, on ${outputName(status, devices)}`,
        };
      }
      return {
        title: 'Ready here',
        text: `${sound}, on ${outputName(status, devices)}`,
      };
    case 'error':
      return { title: 'The player stopped', text: 'bside still controls your other devices.' };
    default:
      return {
        title: 'Play music in bside',
        text: 'Listen in up to lossless quality with the Spotify app closed.',
      };
  }
}

/** The song on a record, as long as it plays on this computer. */
export function PlayerStage({
  status,
  devices,
}: {
  status: SoloistStateSnapshot;
  devices: readonly AudioOutputDevice[];
}) {
  const player = usePlayerState();
  const { track } = player;
  const activeDeviceId = player.activeDevice?.id ?? player.snapshot?.active_device_id ?? null;
  const elsewhere = isPlayingElsewhere(status, activeDeviceId);
  const isHere = status.phase === 'ready' && status.playback.is_active;
  // With what the DJ says the player only has Spotify's picture of the DJ.
  const hasCover = isHere && !isDjVoiceClip(track?.uri ?? status.playback.track_uri);
  const cover = hasCover ? (track?.cover_url ?? status.playback.cover_url) : null;
  const palette = useCoverAccent(cover, track?.uri ?? status.playback.track_uri);
  const downloaded =
    status.phase === 'downloading' && status.download_total > 0
      ? Math.min(1, status.download_received / status.download_total)
      : null;
  const { title, text } = stageText(status, devices, elsewhere);

  return (
    <div className="w-[min(72vw,300px)] self-center justify-self-center max-lg:my-5 lg:mb-10 lg:w-[min(70%,60vh)]">
      <StageRecord
        label={
          cover ? (
            <CoverArt src={cover} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="flex h-full w-full items-center justify-center bg-[#15151a]">
              <BrandMark size={96} className="h-1/2 w-1/2" />
            </span>
          )
        }
        labelSize={cover ? 46 : 38}
        progress={downloaded}
        color={palette.accent}
        spinning={isHere && status.playback.is_playing}
      />
      <div role="status" className="mt-6 text-center">
        <p className="text-[19px] leading-snug font-semibold tracking-[-0.02em] text-balance text-white lg:text-[24px]">
          {isPlayerStarting(status) && downloaded === null && (
            <Loader2 role="progressbar" aria-label={title} className="mr-2 inline-block size-[1em] animate-spin align-[-0.13em]" />
          )}
          {title}
        </p>
        <p className="mt-1.5 text-[14px] leading-relaxed text-pretty text-[var(--ink-secondary)] lg:text-[16px]">
          {text}
        </p>
      </div>
    </div>
  );
}
