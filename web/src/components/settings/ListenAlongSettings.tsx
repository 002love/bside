import { Monitor, Smartphone, Speaker } from 'lucide-react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsStepper,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { useSettingsSave } from '@/components/settings/shared';
import { SegmentedControl } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useListenAlongContext, usePlayerContext } from '@/headless';
import {
  DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS,
  DRIFT_THRESHOLD_PRESETS_MS,
  LATENCY_OFFSET_PRESETS_MS,
  MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MAX_LISTEN_ALONG_LATENCY_OFFSET_MS,
  MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
  formatDriftThresholdSeconds,
  formatLatencyMs,
} from '@/lib/listenAlongUi';
import type { PlayerDevice, UpdateListenAlongSettingsPayload } from '@/headless';

const AUTO_DEVICE = '__auto__';

function DeviceIcon({ device }: { device: PlayerDevice | null }) {
  const type = device?.device_type.toLowerCase() ?? '';
  if (type.includes('phone') || type.includes('tablet')) {
    return <Smartphone className="h-3.5 w-3.5 shrink-0 text-[var(--ink-body)]" />;
  }
  if (type.includes('speaker') || type.includes('cast') || type.includes('tv')) {
    return <Speaker className="h-3.5 w-3.5 shrink-0 text-[var(--ink-body)]" />;
  }
  return <Monitor className="h-3.5 w-3.5 shrink-0 text-[var(--ink-body)]" />;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function ListenAlongSettings() {
  const player = usePlayerContext();
  const listenAlong = useListenAlongContext();
  const { track } = useSettingsSave();
  const { settings } = listenAlong;

  const save = (patch: UpdateListenAlongSettingsPayload) =>
    track(listenAlong.updateSettings(patch).then((next) => next !== null));

  const resolvedDevice = listenAlong.resolvedDeviceId
    ? (player.devices.find((d) => d.id === listenAlong.resolvedDeviceId) ?? null)
    : null;
  const autoDevice = resolvedDevice ?? player.activeDevice;
  const selectedDevice =
    settings.device_id != null
      ? (player.devices.find((d) => d.id === settings.device_id) ?? null)
      : null;

  const timingIsDefault =
    settings.latency_offset_ms === DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS &&
    settings.drift_threshold_ms === DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS;

  const latencyPresets = LATENCY_OFFSET_PRESETS_MS.map((ms) => ({
    value: ms,
    label: ms > 0 ? `+${ms}` : String(ms),
    ariaLabel: formatLatencyMs(ms),
  }));
  const driftPresets = DRIFT_THRESHOLD_PRESETS_MS.map((ms) => ({
    value: ms,
    label: formatDriftThresholdSeconds(ms),
  }));

  return (
    <div className="space-y-8">
      {listenAlong.active && listenAlong.target && (
        <SettingsNotice tone="info">
          Changes apply right away to your session with{' '}
          <span className="font-medium text-white">{listenAlong.target.user_name}</span>.
        </SettingsNotice>
      )}

      <SettingsSection title="Playback">
        <SettingsGroup>
          <SettingsRow
            stack
            label="Play on"
            description={
              settings.device_id == null
                ? autoDevice
                  ? `Follows your active device, currently ${autoDevice.name}.`
                  : 'Follows whichever Spotify device is active.'
                : 'Always sync to this device, even when another one is active.'
            }
            control={
              <Select
                value={settings.device_id ?? AUTO_DEVICE}
                onValueChange={(next) =>
                  save({ device_id: next === AUTO_DEVICE ? null : next })
                }
              >
                <SelectTrigger
                  aria-label="Listen along device"
                  className="h-8 w-full rounded-[8px] sm:w-[220px] bg-[var(--surface-raised)] px-3 text-[12.5px] shadow-[inset_0_0_0_1px_var(--hairline-strong)] hover:bg-[var(--surface-raised-hover)] focus:bg-[var(--surface-raised-hover)] focus-visible:ring-2 focus-visible:ring-white/25"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <DeviceIcon device={selectedDevice ?? autoDevice} />
                    <span className="truncate">
                      <SelectValue />
                    </span>
                  </span>
                </SelectTrigger>
                <SelectContent className="z-[120] min-w-[var(--radix-select-trigger-width)]">
                  <SelectItem value={AUTO_DEVICE}>Automatic</SelectItem>
                  {player.devices.map((device) => (
                    <SelectItem key={device.id} value={device.id}>
                      {device.name}
                      {device.is_restricted ? ' · restricted' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Behavior">
        <SettingsGroup>
          <SettingsSwitchRow
            label="Pause when the host pauses"
            description="Your player pauses too when the host stops the synced track."
            checked={settings.sync_pause}
            onCheckedChange={(checked) => save({ sync_pause: checked })}
          />
          <SettingsSwitchRow
            label="Auto-resync on drift"
            description="Jump back to the host's position when you drift past the threshold below."
            checked={settings.auto_resync}
            onCheckedChange={(checked) => save({ auto_resync: checked })}
          />
          <SettingsSwitchRow
            label="Stop when I skip"
            description="End the session if you change tracks yourself, instead of marking it out of sync."
            checked={settings.auto_stop_on_manual_change}
            onCheckedChange={(checked) => save({ auto_stop_on_manual_change: checked })}
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="Timing"
        description="Fine-tune these if your playback runs ahead of or behind the host."
        aside={
          !timingIsDefault && (
            <SettingsButton
              variant="ghost"
              className="h-7 px-2 text-[12px]"
              onClick={() =>
                save({
                  latency_offset_ms: DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS,
                  drift_threshold_ms: DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
                })
              }
            >
              Reset to defaults
            </SettingsButton>
          )
        }
      >
        <SettingsGroup>
          <SettingsRow
            stack
            label="Latency offset"
            description="Makes up for Spotify's feed delay. Positive values seek slightly ahead of the host."
            control={
              <SettingsStepper
                value={formatLatencyMs(settings.latency_offset_ms)}
                minWidth={76}
                canDecrement={settings.latency_offset_ms > MIN_LISTEN_ALONG_LATENCY_OFFSET_MS}
                canIncrement={settings.latency_offset_ms < MAX_LISTEN_ALONG_LATENCY_OFFSET_MS}
                decrementLabel="Decrease latency offset by 250 ms"
                incrementLabel="Increase latency offset by 250 ms"
                onDecrement={() =>
                  save({
                    latency_offset_ms: clamp(
                      settings.latency_offset_ms - 250,
                      MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
                      MAX_LISTEN_ALONG_LATENCY_OFFSET_MS,
                    ),
                  })
                }
                onIncrement={() =>
                  save({
                    latency_offset_ms: clamp(
                      settings.latency_offset_ms + 250,
                      MIN_LISTEN_ALONG_LATENCY_OFFSET_MS,
                      MAX_LISTEN_ALONG_LATENCY_OFFSET_MS,
                    ),
                  })
                }
              />
            }
          >
            <SegmentedControl
              aria-label="Latency offset presets, in milliseconds"
              size="sm"
              mono
              value={settings.latency_offset_ms}
              options={latencyPresets}
              onChange={(ms) => save({ latency_offset_ms: ms })}
            />
          </SettingsRow>

          <SettingsRow
            stack
            label="Drift threshold"
            description="How far you can fall out of sync before auto-resync steps in. It waits 15 s between corrections."
            control={
              <SettingsStepper
                value={formatDriftThresholdSeconds(settings.drift_threshold_ms)}
                canDecrement={settings.drift_threshold_ms > MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS}
                canIncrement={settings.drift_threshold_ms < MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS}
                decrementLabel="Decrease drift threshold by half a second"
                incrementLabel="Increase drift threshold by half a second"
                onDecrement={() =>
                  save({
                    drift_threshold_ms: clamp(
                      settings.drift_threshold_ms - 500,
                      MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
                      MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
                    ),
                  })
                }
                onIncrement={() =>
                  save({
                    drift_threshold_ms: clamp(
                      settings.drift_threshold_ms + 500,
                      MIN_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
                      MAX_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
                    ),
                  })
                }
              />
            }
          >
            <SegmentedControl
              aria-label="Drift threshold presets"
              size="sm"
              mono
              value={settings.drift_threshold_ms}
              options={driftPresets}
              onChange={(ms) => save({ drift_threshold_ms: ms })}
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      {listenAlong.error && (
        <SettingsNotice tone="danger">{listenAlong.error.message}</SettingsNotice>
      )}
    </div>
  );
}
