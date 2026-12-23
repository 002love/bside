import { useState } from 'react';
import { DeviceIcon } from '@/components/playerIcons';
import {
  SettingsGroup,
  SettingsHint,
  SettingsRow,
} from '@/components/settings/primitives';
import { SettingsScene } from '@/components/settings/SettingsScene';
import { TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import { SyncStage } from '@/components/settings/SyncStage';
import { SegmentedControl } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useListenAlongState, usePlayerState } from '@/headless';
import type { UpdateListenAlongSettingsPayload } from '@/headless';
import { useCoverAccent } from '@/lib/extractColor';
import {
  DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
  DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS,
} from '@/lib/listenAlongUi';
import type { AccountProfile, LiveFriendItem } from '@/types/api';

const AUTO_DEVICE = '__auto__';

type Answer = 'yes' | 'no';

/** What happens then: two answers to "They pause" and the like. */
function Then({
  when,
  yes,
  no,
  value,
  onChange,
}: {
  when: string;
  yes: string;
  no: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <SettingsRow
      label={when}
      control={
        <SegmentedControl<Answer>
          aria-label={when}
          variant="plain"
          value={value ? 'yes' : 'no'}
          options={[
            { value: 'yes', label: yes },
            { value: 'no', label: no },
          ]}
          onChange={(answer) => onChange(answer === 'yes')}
        />
      }
    />
  );
}

export function ListenAlongSettings({
  profile,
  liveFriends,
}: {
  profile: AccountProfile | null;
  liveFriends: readonly LiveFriendItem[];
}) {
  const player = usePlayerState();
  const listenAlong = useListenAlongState();
  const { track } = useSettingsSave();
  const { settings, target } = listenAlong;
  // Someone to show it with. The same one while the page is open, whoever starts or stops.
  const [example] = useState(() => liveFriends.find((f) => f.playing) ?? liveFriends[0] ?? null);
  const friend = target ?? example;
  const palette = useCoverAccent(friend?.cover_url, friend?.track_uri || friend?.user_uri);

  const save = (patch: UpdateListenAlongSettingsPayload) => {
    const saved = listenAlong.updateSettings(patch).then((next) => next !== null);
    track(saved);
    return saved;
  };

  const usedDevice =
    player.devices.find((d) => d.id === (settings.device_id ?? listenAlong.resolvedDeviceId)) ??
    (settings.device_id == null ? player.activeDevice : null);
  const isTimingDefault =
    settings.latency_offset_ms === DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS &&
    settings.drift_threshold_ms === DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS;

  return (
    <SettingsScene
      title="Listen along"
      stageFirst
      stage={
        <SyncStage
          friend={{
            name: friend?.user_name ?? 'Your friend',
            imageUrl: friend?.user_image_url ?? null,
          }}
          self={{
            name: profile?.display_name || profile?.username || 'You',
            imageUrl: profile?.image_url ?? null,
          }}
          accent={palette.accent}
          offsetMs={settings.latency_offset_ms}
          thresholdMs={settings.drift_threshold_ms}
          catchesUp={settings.auto_resync}
          onOffsetChange={(latency_offset_ms) => save({ latency_offset_ms })}
          onThresholdChange={(drift_threshold_ms) => save({ drift_threshold_ms })}
        />
      }
    >
      <SettingsGroup>
        <SettingsRow
          label="Play on"
          control={
            <Select
              value={settings.device_id ?? AUTO_DEVICE}
              onValueChange={(next) => void save({ device_id: next === AUTO_DEVICE ? null : next })}
            >
              <SelectTrigger
                aria-label="Play on"
                className="-mr-2.5 h-9 max-w-[260px] min-w-0 bg-transparent text-[15px] font-medium hover:bg-[var(--surface-raised)] focus:bg-transparent focus-visible:ring-2 focus-visible:ring-white/50 max-sm:h-10"
              >
                <DeviceIcon
                  deviceType={usedDevice?.device_type}
                  className="h-5 w-5 shrink-0 text-[var(--ink-muted)]"
                />
                <span className="truncate">
                  <SelectValue />
                </span>
              </SelectTrigger>
              <SelectContent className="z-[120]">
                <SelectItem value={AUTO_DEVICE}>Active device</SelectItem>
                {player.devices.map((device) => (
                  <SelectItem key={device.id} value={device.id}>
                    {device.name}
                    {device.is_restricted ? ' (restricted)' : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <Then
          when="They pause"
          yes="Pause me too"
          no="Keep playing"
          value={settings.sync_pause}
          onChange={(sync_pause) => void save({ sync_pause })}
        />
        <Then
          when="I skip a song"
          yes="Stay"
          no="Stop"
          value={!settings.auto_stop_on_manual_change}
          onChange={(stay) => void save({ auto_stop_on_manual_change: !stay })}
        />
        <Then
          when="We drift apart"
          yes="Catch up"
          no="Leave it"
          value={settings.auto_resync}
          onChange={(auto_resync) => void save({ auto_resync })}
        />
      </SettingsGroup>
      <SettingsHint className="mt-5">
        Hear songs too late? Drag your face to the right.
        {settings.auto_resync && ' Drag the white handles to catch up sooner or later.'}
      </SettingsHint>
      {!isTimingDefault && (
        <button
          type="button"
          onClick={() =>
            void save({
              latency_offset_ms: DEFAULT_LISTEN_ALONG_LATENCY_OFFSET_MS,
              drift_threshold_ms: DEFAULT_LISTEN_ALONG_DRIFT_THRESHOLD_MS,
            })
          }
          className={`${TEXT_LINK_CLASS} mt-4`}
        >
          Put both back
        </button>
      )}
      {listenAlong.error && (
        <SettingsHint tone="danger" className="mt-4">
          {listenAlong.error.message}
        </SettingsHint>
      )}
    </SettingsScene>
  );
}
