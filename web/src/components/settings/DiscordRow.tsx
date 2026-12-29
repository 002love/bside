import { useEffect, useState } from 'react';
import { CoverArt } from '@/components/CoverArt';
import { SettingsHint, SettingsRow, SettingsSwitchRow } from '@/components/settings/primitives';
import { TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import { SegmentedControl } from '@/components/ui/segmented';
import { requestPlaybackJson } from '@/lib/playerApi';
import { formatDuration } from '@/lib/utils';

const URL = '/api/discord/settings';

interface DiscordSettings {
  enabled: boolean;
  show_cover: boolean;
  show_progress: boolean;
  show_context: boolean;
  daily_stat: 'off' | 'plays' | 'minutes' | 'artists';
  spotify_button: boolean;
  stats_button: boolean;
}

interface Preview {
  stats_available: boolean;
  activity: {
    details: string;
    state?: string;
    assets?: { large_image: string };
    timestamps?: { start: number; end?: number };
    buttons?: { label: string; url: string }[];
  } | null;
}

function TrackProgress({ start, end }: { start: number; end?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const duration = end && end > start ? (end - start) * 1000 : null;
  const elapsed = Math.min(duration ?? Infinity, Math.max(0, now - start * 1000));
  return (
    <div className="mt-1 flex items-center gap-2 text-xs text-[var(--ink-secondary)] tabular-nums">
      {formatDuration(elapsed)}
      {duration && (
        <>
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/20">
            <div className="h-full rounded-full bg-white" style={{ width: (100 * elapsed / duration) + '%' }} />
          </div>
          {formatDuration(duration)}
        </>
      )}
    </div>
  );
}

function ActivityPreview({ activity }: Pick<Preview, 'activity'>) {
  if (!activity) return <SettingsHint>Play a song to see a preview.</SettingsHint>;
  const { assets, details, state, timestamps, buttons } = activity;
  return (
    <div aria-label="Discord preview" role="group" className="space-y-2 py-2">
      <div className="flex items-center gap-3">
        {assets && <CoverArt src={assets.large_image} alt="" size="lg" />}
        <div className="min-w-0 flex-1 text-sm">
          <div className="text-xs text-[var(--ink-secondary)]">Listening to bside</div>
          <div className="truncate font-medium text-white">{details}</div>
          {state && <div className="line-clamp-2 break-words text-[var(--ink-secondary)]" title={state}>{state}</div>}
          {timestamps && <TrackProgress {...timestamps} />}
        </div>
      </div>
      {buttons && (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {buttons.map(({ label, url }) => (
            <a key={label} className={TEXT_LINK_CLASS} href={url} target="_blank" rel="noreferrer">{label}</a>
          ))}
        </div>
      )}
    </div>
  );
}

function DiscordOptions({ settings, busy, save }: {
  settings: DiscordSettings;
  busy: boolean;
  save: (patch: Partial<DiscordSettings>) => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    let current = true;
    let timer: number;
    async function refresh() {
      const next = await requestPlaybackJson<Preview>('/api/discord/preview').catch(() => null);
      if (!current) return;
      setPreview(next);
      timer = window.setTimeout(refresh, 4000);
    }
    void refresh();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [settings]);

  return (
    <div className="mt-2">
      {settings.enabled && preview && <ActivityPreview activity={preview.activity} />}
      <SettingsSwitchRow label="Album cover" checked={settings.show_cover} disabled={busy}
        onCheckedChange={(show_cover) => save({ show_cover })} />
      <SettingsSwitchRow label="Playback progress" checked={settings.show_progress} disabled={busy}
        onCheckedChange={(show_progress) => save({ show_progress })} />
      <SettingsSwitchRow label="Jam and Listen Along" description="Show when you listen together. Names stay private."
        checked={settings.show_context} disabled={busy} onCheckedChange={(show_context) => save({ show_context })} />
      <SettingsRow label="Today’s listening" stack control={
        <SegmentedControl<DiscordSettings['daily_stat']>
          aria-label="Today’s listening"
          size="sm"
          disabled={busy}
          value={settings.daily_stat}
          onChange={(daily_stat) => save({ daily_stat })}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'plays', label: 'Plays' },
            { value: 'minutes', label: 'Minutes' },
            { value: 'artists', label: 'Artists' },
          ]}
        />
      } />
      <SettingsSwitchRow label="Listen on Spotify" description="Let people open the current track on Spotify."
        checked={settings.spotify_button} disabled={busy} onCheckedChange={(spotify_button) => save({ spotify_button })} />
      <SettingsSwitchRow label="My music stats"
        description={preview?.stats_available
          ? 'Anyone who sees the link can open your public stats card.'
          : 'To add this link, publish a stats card over HTTPS in Settings → Cards.'}
        checked={settings.stats_button} disabled={busy || (!preview?.stats_available && !settings.stats_button)}
        onCheckedChange={(stats_button) => save({ stats_button })} />
    </div>
  );
}

export function DiscordRow() {
  const { track } = useSettingsSave();
  const [settings, setSettings] = useState<DiscordSettings | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    requestPlaybackJson<DiscordSettings | null>(URL).then(
      (value) => { if (current) setSettings(value); },
      () => undefined,
    );
    return () => { current = false; };
  }, []);

  if (!settings) return null;

  async function change(patch: Partial<DiscordSettings>) {
    setBusy(true);
    try {
      const next = await requestPlaybackJson<DiscordSettings>(URL, {
        method: 'PUT',
        body: JSON.stringify({ ...settings, ...patch }),
      });
      setSettings(next);
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSwitchRow
      label="Discord Rich Presence"
      description="Show the song you’re listening to on your Discord profile."
      checked={settings.enabled}
      disabled={busy}
      onCheckedChange={(enabled) => track(change({ enabled }))}
    >
      <button type="button" className={TEXT_LINK_CLASS} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Hide options' : 'Customize presence'}
      </button>
      {expanded && <DiscordOptions settings={settings} busy={busy} save={(patch) => track(change(patch))} />}
    </SettingsSwitchRow>
  );
}
