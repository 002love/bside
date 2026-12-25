import { motion } from 'motion/react';
import { Check, Disc3, Download, Headphones, Radio, ShieldCheck, Speaker, Volume2 } from 'lucide-react';
import { CoverArt } from '@/components/CoverArt';
import { PixelEq } from '@/components/PixelEq';
import { SPRING_SMOOTH, SPRING_SNAPPY } from '@/components/ui/motion';
import { usePlayerState } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import {
  AUDIO_QUALITY_OPTIONS,
  formatBytes,
  qualityOption,
  type AudioOutputDevice,
  type LoudnessNormalization,
  type SoloistStateSnapshot,
} from '@/lib/soloistApi';
import { cn } from '@/lib/utils';

const NORMALIZATION_LEVEL: Record<LoudnessNormalization, number> = {
  off: 0,
  quiet: 38,
  normal: 64,
  loud: 88,
};

const BAR_HEIGHTS = [0.42, 0.78, 0.56, 0.94, 0.68, 0.86, 0.48, 0.98, 0.62, 0.82, 0.52, 0.9];

function stageHeadline(status: SoloistStateSnapshot): { title: string; subtitle: string } {
  if (!status.supported) {
    return {
      title: `Not available on ${status.platform}`,
      subtitle: 'bside still controls Spotify on any other device.',
    };
  }
  switch (status.phase) {
    case 'disabled':
    case 'needs_key':
      return {
        title: 'Sound straight from bside',
        subtitle: 'Up to Lossless FLAC, without keeping Spotify open.',
      };
    case 'downloading': {
      const pct =
        status.download_total > 0
          ? Math.min(100, Math.round((status.download_received / status.download_total) * 100))
          : null;
      return {
        title: pct != null ? `Downloading Spotify Soloist · ${pct}%` : 'Downloading Spotify Soloist',
        subtitle:
          status.download_total > 0
            ? `${formatBytes(status.download_received)} of ${formatBytes(status.download_total)} from Spotify`
            : 'Fetching the official player build from Spotify',
      };
    }
    case 'starting':
      return {
        title: 'Starting the player',
        subtitle: 'Preparing local audio and WebSocket link',
      };
    case 'pairing':
      return status.pairing_mode === 'auto'
        ? {
            title: 'Connecting your Spotify account',
            subtitle: 'Pairing automatically using your bside session',
          }
        : {
            title: `Pick “${status.settings.device_name}” in Spotify`,
            subtitle: 'Open Spotify once on this network and select this device.',
          };
    case 'ready':
      if (status.playback.is_active && status.playback.is_playing) {
        return {
          title: 'Playing here',
          subtitle:
            status.playback.stream?.label ?? qualityOption(status.settings.quality).bitrateLabel,
        };
      }
      if (status.playback.is_active) {
        return {
          title: 'Active on this computer',
          subtitle: status.playback.stream?.label ?? status.settings.device_name,
        };
      }
      return {
        title: 'Ready on this computer',
        subtitle: `${status.settings.device_name} · pick it from Devices or press Play`,
      };
    case 'error':
      return {
        title: 'Player paused due to an issue',
        subtitle: status.error ?? 'Check your key and audio output, then try again.',
      };
    default:
      return {
        title: 'Built-in player',
        subtitle: status.settings.device_name,
      };
  }
}

export function PlayerStage({
  status,
  devices,
}: {
  status: SoloistStateSnapshot;
  devices: AudioOutputDevice[];
}) {
  const player = usePlayerState();
  const track = player.track;
  const palette = useCoverAccent(
    track?.cover_url ?? status.playback.cover_url,
    track?.uri ?? status.playback.track_uri ?? status.settings.device_name,
  );
  const accent = palette.accent;
  const chosenQuality = qualityOption(status.settings.quality);
  const measuredStream = status.playback.stream;
  const isPlayingHere =
    status.phase === 'ready' && status.playback.is_active && status.playback.is_playing;

  const selectedOutput =
    devices.find((d) => d.id === status.settings.audio_device) ??
    devices.find((d) => d.is_default) ??
    null;
  const outputName = status.settings.audio_device
    ? (selectedOutput?.name ?? status.settings.audio_device)
    : selectedOutput
      ? `${selectedOutput.name} (System default)`
      : 'System default output';

  const { title, subtitle } = stageHeadline(status);
  const downloadFraction =
    status.phase === 'downloading' && status.download_total > 0
      ? Math.min(1, status.download_received / status.download_total)
      : 0;

  return (
    <div className="relative flex h-full min-h-[420px] flex-col items-center justify-center overflow-hidden px-6 py-10 lg:px-12">
      {/* Subtle cover-tinted radial studio light */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-opacity duration-700"
        style={{
          background: `radial-gradient(62% 52% at 50% 42%, rgba(${palette.rgb}, 0.14) 0%, rgba(${palette.rgb}, 0.03) 42%, transparent 74%)`,
        }}
      />

      <div className="relative z-10 flex w-full max-w-[460px] flex-col items-center">
        {/* Turntable / Source Emblem */}
        <div className="relative mb-7 flex items-center justify-center">
          <motion.div
            animate={isPlayingHere ? { rotate: 360 } : { rotate: 0 }}
            transition={
              isPlayingHere
                ? { repeat: Infinity, duration: 18, ease: 'linear' }
                : { duration: 0.6, ease: 'easeOut' }
            }
            className="relative flex h-[156px] w-[156px] items-center justify-center rounded-full bg-[#121216] shadow-[0_24px_64px_rgba(0,0,0,0.65),inset_0_0_0_1px_rgba(255,255,255,0.08)]"
          >
            {/* Subtle vinyl grooves */}
            <svg
              viewBox="0 0 156 156"
              fill="none"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              <circle cx="78" cy="78" r="68" stroke="rgba(255,255,255,0.055)" />
              <circle cx="78" cy="78" r="59" stroke="rgba(255,255,255,0.045)" />
              <circle cx="78" cy="78" r="50" stroke="rgba(255,255,255,0.045)" />
              {status.phase === 'downloading' && (
                <circle
                  cx="78"
                  cy="78"
                  r="75"
                  stroke={accent}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeDasharray={2 * Math.PI * 75}
                  strokeDashoffset={2 * Math.PI * 75 * (1 - downloadFraction)}
                  transform="rotate(-90 78 78)"
                />
              )}
            </svg>

            {/* Center artwork or emblem */}
            <div className="relative h-[74px] w-[74px] overflow-hidden rounded-full bg-[#1b1b21] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]">
              {track?.cover_url || status.playback.cover_url ? (
                <CoverArt
                  src={track?.cover_url ?? status.playback.cover_url ?? undefined}
                  alt={track?.name ?? status.playback.track_name ?? 'Current track'}
                  size="md"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-white/75">
                  {status.phase === 'downloading' ? (
                    <Download className="h-7 w-7" style={{ color: accent }} />
                  ) : (
                    <Disc3 className="h-8 w-8" style={{ color: accent }} />
                  )}
                </div>
              )}
              <span
                aria-hidden="true"
                className="absolute top-1/2 left-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#09090b] shadow-[0_0_0_1px_rgba(255,255,255,0.16)]"
              />
            </div>
          </motion.div>

          {/* Quiet live equalizer beside the disc when actively playing */}
          {isPlayingHere && (
            <div className="absolute -right-8 bottom-3">
              <PixelEq active color={accent} className="h-4" />
            </div>
          )}
        </div>

        {/* Headline + live subtitle */}
        <div className="text-center">
          <h3 className="text-[22px] leading-tight font-semibold tracking-[-0.03em] text-white">
            {title}
          </h3>
          <p className="mt-1.5 text-[14.5px] text-[var(--ink-secondary)]">{subtitle}</p>
        </div>

        {/* Manual Spotify Connect pairing guide illustration when fallback is active */}
        {status.phase === 'pairing' && status.pairing_mode === 'manual' && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={SPRING_SMOOTH}
            className="mt-7 w-full rounded-[14px] bg-[var(--surface-group)] p-4 shadow-[inset_0_0_0_1px_var(--hairline-strong)]"
          >
            <div className="text-[13px] font-medium text-[var(--ink-secondary)]">
              In Spotify → Connect to a device
            </div>
            <div className="mt-2.5 flex items-center gap-3 rounded-[10px] bg-[var(--surface-raised)] px-3.5 py-2.5 shadow-[inset_0_0_0_1.5px_var(--accent-ember)]">
              <Speaker className="h-5 w-5 shrink-0" style={{ color: accent }} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14.5px] font-semibold text-white">
                  {status.settings.device_name}
                </div>
                <div className="text-[12.5px] text-[var(--ink-secondary)]">
                  Select once to link this computer
                </div>
              </div>
              <Check className="h-4 w-4 shrink-0" style={{ color: accent }} />
            </div>
          </motion.div>
        )}

        {/* Interactive Signal Path Visualization: shows quality, loudness, and output routing */}
        {status.supported && (
          <div className="mt-8 w-full space-y-5 border-t border-[var(--hairline)] pt-6">
            {/* 1. Audio Quality ladder (responds live to chosen quality) */}
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13.5px] font-medium text-white">Stream quality</span>
                <span className="font-mono text-[13px] tabular-nums text-[var(--ink-secondary)]">
                  {measuredStream && status.playback.is_active
                    ? measuredStream.label
                    : chosenQuality.bitrateLabel}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-4 gap-2">
                {AUDIO_QUALITY_OPTIONS.map((opt) => {
                  const active = opt.rank <= chosenQuality.rank;
                  const chosen = opt.value === status.settings.quality;
                  return (
                    <div key={opt.value} className="space-y-1.5">
                      <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                        <motion.div
                          initial={false}
                          animate={{ scaleX: active ? 1 : 0 }}
                          transition={SPRING_SNAPPY}
                          style={{ backgroundColor: accent }}
                          className="h-full w-full origin-left rounded-full"
                        />
                      </div>
                      <div
                        className={cn(
                          'text-[12px] transition-colors',
                          chosen ? 'font-medium text-white' : 'text-[var(--ink-muted)]',
                        )}
                      >
                        {opt.shortSpec}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 2. Loudness normalization headroom visualization */}
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13.5px] font-medium text-white">Loudness</span>
                <span className="text-[13px] text-[var(--ink-secondary)]">
                  {status.settings.normalization === 'off'
                    ? 'Original dynamics'
                    : status.settings.normalization === 'quiet'
                      ? 'Quiet (-19 dB)'
                      : status.settings.normalization === 'loud'
                        ? 'Loud (-11 dB)'
                        : 'Normal (-14 dB)'}
                </span>
              </div>
              <div className="relative mt-2.5 flex h-9 items-end gap-1.5">
                {BAR_HEIGHTS.map((raw, i) => {
                  const norm = status.settings.normalization;
                  // When normalization is on, peaks gently compress toward the target line.
                  const target = NORMALIZATION_LEVEL[norm] / 100;
                  const height =
                    norm === 'off' ? raw : Math.min(1, raw * 0.42 + target * 0.58);
                  return (
                    <motion.div
                      key={i}
                      initial={false}
                      animate={{ height: `${Math.round(height * 100)}%` }}
                      transition={SPRING_SMOOTH}
                      className="flex-1 rounded-t-[3px] bg-white/[0.16]"
                      style={
                        isPlayingHere
                          ? { backgroundColor: `rgba(${palette.rgb}, 0.55)` }
                          : undefined
                      }
                    />
                  );
                })}
                {status.settings.normalization !== 'off' && (
                  <motion.div
                    aria-hidden="true"
                    initial={false}
                    animate={{
                      bottom: `${NORMALIZATION_LEVEL[status.settings.normalization]}%`,
                    }}
                    transition={SPRING_SMOOTH}
                    style={{ borderColor: accent }}
                    className="pointer-events-none absolute inset-x-0 border-t border-dashed opacity-85"
                  />
                )}
              </div>
            </div>

            {/* 3. Output path: System mixer vs Exclusive direct mode */}
            <div className="flex items-center justify-between gap-3 border-t border-[var(--hairline)] pt-4">
              <div className="flex min-w-0 items-center gap-2.5">
                {status.settings.exclusive ? (
                  <ShieldCheck className="h-[18px] w-[18px] shrink-0" style={{ color: accent }} />
                ) : selectedOutput?.name.toLowerCase().includes('airpod') ||
                  selectedOutput?.name.toLowerCase().includes('headphone') ? (
                  <Headphones className="h-[18px] w-[18px] shrink-0 text-[var(--ink-secondary)]" />
                ) : (
                  <Volume2 className="h-[18px] w-[18px] shrink-0 text-[var(--ink-secondary)]" />
                )}
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-medium text-white">{outputName}</div>
                  <div className="text-[12.5px] text-[var(--ink-secondary)]">
                    {status.settings.exclusive
                      ? 'Exclusive direct output · bypasses system mixer'
                      : 'Standard system mixer'}
                  </div>
                </div>
              </div>
              {status.playback.is_active && (
                <Radio className="h-4 w-4 shrink-0" style={{ color: accent }} />
              )}
            </div>
          </div>
        )}

        {/* Quiet engine version / expiry footer */}
        {status.version && (
          <p className="mt-6 text-center text-[12.5px] text-[var(--ink-muted)]">
            Spotify Soloist v{status.version}
            {status.days_remaining != null && ` · ${status.days_remaining} days left`}
            {status.update_available
              ? ` · v${status.update_available} ready on next pause`
              : ' · updates automatically'}
          </p>
        )}
      </div>
    </div>
  );
}
