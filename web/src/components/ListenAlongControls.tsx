import { useId } from 'react';
import { Minus, Plus, RefreshCw } from 'lucide-react';
import { InfoTooltip } from '@/components/InfoTooltip';
import { Switch } from '@/components/ui/switch';
import { useListenAlongContext, usePlayerContext } from '@/headless';
import {
  DRIFT_THRESHOLD_PRESETS_MS,
  LATENCY_OFFSET_PRESETS_MS,
  MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MAX_LISTEN_ALONG_LATENCY_OFFSET_MS,
  MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
  formatDriftThresholdSeconds,
  formatLatencyMs,
} from '@/lib/listenAlongUi';
import { cn } from '@/lib/utils';

export interface ListenAlongSettingsFieldsProps {
  compact?: boolean;
  accentColor?: string;
}

export function ListenAlongSettingsFields({
  compact = false,
  accentColor,
}: ListenAlongSettingsFieldsProps) {
  const selectId = useId();
  const player = usePlayerContext();
  const listenAlong = useListenAlongContext();

  const { settings } = listenAlong;
  const busy = listenAlong.pendingAction === 'updateSettings';

  const adjustLatency = (deltaMs: number) => {
    const next = Math.max(
      MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
      Math.min(MAX_LISTEN_ALONG_LATENCY_OFFSET_MS, settings.latency_offset_ms + deltaMs),
    );
    void listenAlong.updateSettings({ latency_offset_ms: next });
  };

  const adjustDrift = (deltaMs: number) => {
    const next = Math.max(
      MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
      Math.min(MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS, settings.drift_threshold_ms + deltaMs),
    );
    void listenAlong.updateSettings({ drift_threshold_ms: next });
  };

  const resolvedDevice =
    listenAlong.resolvedDeviceId
      ? player.devices.find((d) => d.id === listenAlong.resolvedDeviceId) ?? null
      : null;

  return (
    <div className={cn(compact ? 'space-y-3.5 text-xs' : 'grid grid-cols-1 gap-8 lg:grid-cols-2')}>
      {/* Left column: Device + behavior toggles */}
      <div className={cn(compact ? 'space-y-3.5' : 'space-y-5')}>
        {/* Target Playback Device */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={selectId}
              className="block text-xs font-medium text-[var(--ink-secondary)]"
            >
              Target Spotify device
            </label>
            <button
              type="button"
              onClick={() => void player.refresh()}
              className="inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-white/[0.06] hover:text-white cursor-pointer"
              title="Refresh Spotify Connect devices"
            >
              <RefreshCw
                className={cn('h-3 w-3', player.pendingAction === 'refresh' && 'animate-spin')}
              />
              {!compact && <span>Refresh</span>}
            </button>
          </div>
          <select
            id={selectId}
            value={settings.device_id ?? ''}
            onChange={(e) =>
              void listenAlong.updateSettings({
                device_id: e.target.value ? e.target.value : null,
              })
            }
            className="h-8 w-full rounded-[7px] border border-white/[0.1] bg-[var(--bg-inset)] px-2.5 text-xs text-white transition-colors hover:border-white/[0.18] focus-visible:border-white/30 focus-visible:outline-none cursor-pointer"
          >
            <option value="" className="bg-[#121216] text-white">
              Auto (active device)
              {player.activeDevice ? ` · ${player.activeDevice.name}` : ''}
            </option>
            {player.devices.map((d) => (
              <option key={d.id} value={d.id} className="bg-[#121216] text-white">
                {d.name}
                {d.is_active ? ' (Active)' : ''}
                {d.is_restricted ? ' · Restricted' : ''}
              </option>
            ))}
          </select>
          {!compact && resolvedDevice && settings.device_id == null && (
            <p className="text-[11px] text-[var(--ink-muted)]">
              Currently syncing to <span className="text-[var(--ink-secondary)]">{resolvedDevice.name}</span>.
            </p>
          )}
        </div>

        {/* Behavior Switches */}
        <div
          className={cn(
            'space-y-3 border-t border-white/[0.07]',
            compact ? 'pt-3' : 'pt-4',
          )}
        >
          <label className="flex items-start justify-between gap-3 cursor-pointer">
            <div className="min-w-0">
              <div className="text-xs font-medium text-white/90">Pause when host pauses</div>
              {!compact && (
                <p className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">
                  Automatically pause your player if the host stops playing the synced track.
                </p>
              )}
            </div>
            <Switch
              checked={settings.sync_pause}
              disabled={busy}
              onCheckedChange={(checked) =>
                void listenAlong.updateSettings({ sync_pause: checked })
              }
            />
          </label>

          <label className="flex items-start justify-between gap-3 cursor-pointer">
            <div className="min-w-0">
              <div className="text-xs font-medium text-white/90">Auto-resync on drift</div>
              {!compact && (
                <p className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">
                  Seek back to the host automatically when drift exceeds your threshold.
                </p>
              )}
            </div>
            <Switch
              checked={settings.auto_resync}
              disabled={busy}
              onCheckedChange={(checked) =>
                void listenAlong.updateSettings({ auto_resync: checked })
              }
            />
          </label>

          <label className="flex items-start justify-between gap-3 cursor-pointer">
            <div className="min-w-0">
              <div className="text-xs font-medium text-white/90">Stop on manual skip</div>
              {!compact && (
                <p className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">
                  End the session if you switch tracks yourself, instead of marking it out of sync.
                </p>
              )}
            </div>
            <Switch
              checked={settings.auto_stop_on_manual_change}
              disabled={busy}
              onCheckedChange={(checked) =>
                void listenAlong.updateSettings({
                  auto_stop_on_manual_change: checked,
                })
              }
            />
          </label>
        </div>
      </div>

      {/* Right column: Timing calibration */}
      <div
        className={cn(
          compact
            ? 'space-y-3.5 border-t border-white/[0.07] pt-3'
            : 'space-y-5 lg:border-l lg:border-white/[0.07] lg:pl-8',
        )}
      >
        {/* Latency Offset */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-white/90">Latency offset</span>
              <InfoTooltip
                iconOnly
                content="Compensates for Spotify feed delay. Positive values seek slightly ahead; negative values seek slightly behind."
              />
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={busy || settings.latency_offset_ms <= MIN_LISTEN_ALONG_LATENCY_OFFSET_MS}
                onClick={() => adjustLatency(-250)}
                aria-label="Decrease latency offset by 250ms"
                className="tactile-press inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-white/[0.05] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.11] hover:text-white disabled:pointer-events-none disabled:opacity-35"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="min-w-[58px] text-center font-mono text-[11.5px] font-medium tabular-nums text-white">
                {formatLatencyMs(settings.latency_offset_ms)}
              </span>
              <button
                type="button"
                disabled={busy || settings.latency_offset_ms >= MAX_LISTEN_ALONG_LATENCY_OFFSET_MS}
                onClick={() => adjustLatency(250)}
                aria-label="Increase latency offset by 250ms"
                className="tactile-press inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-white/[0.05] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.11] hover:text-white disabled:pointer-events-none disabled:opacity-35"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-5 gap-1">
            {LATENCY_OFFSET_PRESETS_MS.map((ms) => {
              const active = settings.latency_offset_ms === ms;
              return (
                <button
                  key={ms}
                  type="button"
                  disabled={busy}
                  onClick={() => void listenAlong.updateSettings({ latency_offset_ms: ms })}
                  style={
                    active && accentColor
                      ? { backgroundColor: 'rgba(255,255,255,0.14)', color: accentColor }
                      : undefined
                  }
                  className={cn(
                    'tactile-press h-6.5 cursor-pointer rounded-[6px] font-mono text-[10.5px] tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-50',
                    active
                      ? 'bg-white/[0.16] font-semibold text-white'
                      : 'bg-white/[0.04] text-[var(--ink-muted)] hover:bg-white/[0.09] hover:text-white',
                  )}
                >
                  {ms > 0 ? `+${ms}` : ms}
                </button>
              );
            })}
          </div>
          {!compact && (
            <p className="text-[11px] text-[var(--ink-muted)]">
              Range: -5s to +10s in 250ms steps. Default is +500ms.
            </p>
          )}
        </div>

        {/* Drift Threshold */}
        <div className="space-y-2 border-t border-white/[0.07] pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-white/90">Drift threshold</span>
              <InfoTooltip
                iconOnly
                content="Maximum allowed playback difference before auto-resync adjusts your position."
              />
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={busy || settings.drift_threshold_ms <= MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS}
                onClick={() => adjustDrift(-500)}
                aria-label="Decrease drift threshold by 0.5 seconds"
                className="tactile-press inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-white/[0.05] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.11] hover:text-white disabled:pointer-events-none disabled:opacity-35"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="min-w-[44px] text-center font-mono text-[11.5px] font-medium tabular-nums text-white">
                {formatDriftThresholdSeconds(settings.drift_threshold_ms)}
              </span>
              <button
                type="button"
                disabled={busy || settings.drift_threshold_ms >= MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS}
                onClick={() => adjustDrift(500)}
                aria-label="Increase drift threshold by 0.5 seconds"
                className="tactile-press inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded bg-white/[0.05] text-[var(--ink-secondary)] transition-colors hover:bg-white/[0.11] hover:text-white disabled:pointer-events-none disabled:opacity-35"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-5 gap-1">
            {DRIFT_THRESHOLD_PRESETS_MS.map((ms) => {
              const active = settings.drift_threshold_ms === ms;
              return (
                <button
                  key={ms}
                  type="button"
                  disabled={busy}
                  onClick={() => void listenAlong.updateSettings({ drift_threshold_ms: ms })}
                  style={
                    active && accentColor
                      ? { backgroundColor: 'rgba(255,255,255,0.14)', color: accentColor }
                      : undefined
                  }
                  className={cn(
                    'tactile-press h-6.5 cursor-pointer rounded-[6px] font-mono text-[10.5px] tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-50',
                    active
                      ? 'bg-white/[0.16] font-semibold text-white'
                      : 'bg-white/[0.04] text-[var(--ink-muted)] hover:bg-white/[0.09] hover:text-white',
                  )}
                >
                  {formatDriftThresholdSeconds(ms)}
                </button>
              );
            })}
          </div>
          {!compact && (
            <p className="text-[11px] text-[var(--ink-muted)]">
              Range: 1.5s to 60s. Auto-resync waits 15s between corrections to prevent seek loops.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
