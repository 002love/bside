import { ExternalLink, Music2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CoverArt } from '@/components/CoverArt';
import { SettingsHint, SettingsRow, SettingsSwitchRow } from '@/components/settings/primitives';
import { settingsButtonClass, TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import { SegmentedControl } from '@/components/ui/segmented';
import { usePlayerState } from '@/headless';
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
  bside_button: boolean;
}

interface Activity {
  details: string;
  state?: string;
  assets?: { large_image: string };
  timestamps?: { start: number; end?: number };
  buttons?: { label: string; url: string }[];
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

function ActivityPreview({ settings }: { settings: DiscordSettings }) {
  const { track, isPlaying, isPaused } = usePlayerState();
  const [activity, setActivity] = useState<Activity | null>(null);
  useEffect(() => {
    let current = true;
    let timer: number;
    async function refresh() {
      const next = await requestPlaybackJson<Activity | null>('/api/discord/preview').catch(() => null);
      if (!current) return;
      setActivity(next);
      timer = window.setTimeout(refresh, 4000);
    }
    void refresh();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [settings, track?.uri, track?.cover_url, isPlaying, isPaused]);


  if (!activity || !isPlaying || isPaused) return <SettingsHint>Play a song to see a preview.</SettingsHint>;
  const { assets, details, state, timestamps, buttons } = activity;
  return (
    <div aria-label="Discord preview" role="group" className="mb-3 space-y-3 rounded-xl bg-[var(--bg-inset)] p-3">
      <div className="flex items-center gap-3">
        {settings.show_cover && assets && (
          <CoverArt key={assets.large_image} src={assets.large_image} alt="" size="lg" disableCrossfade />
        )}
        <div className="min-w-0 flex-1 text-sm">
          <div className="text-xs text-[var(--ink-secondary)]">Listening to bside</div>
          <div className="truncate font-medium text-white">{details}</div>
          {state && <div className="line-clamp-2 break-words text-[var(--ink-secondary)]" title={state}>{state}</div>}
          {timestamps && <TrackProgress {...timestamps} />}
        </div>
      </div>
      {buttons && (
        <div className="flex flex-wrap gap-2">
          {buttons.map(({ label, url }) => (
            <a
              key={label}
              className={settingsButtonClass('default', 'flex-1 gap-2 rounded-lg bg-white/10 px-3 hover:bg-white/15')}
              href={url}
              target="_blank"
              rel="noreferrer"
            >
              {url.startsWith('https://open.spotify.com/')
                ? <Music2 size={16} aria-hidden="true" />
                : <ExternalLink size={16} aria-hidden="true" />}
              {label}
            </a>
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
  return (
    <div className="mt-2">
      {settings.enabled && <ActivityPreview settings={settings} />}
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
      <SettingsSwitchRow label="Open bside"
        description="Let people launch their own bside or try the web demo."
        checked={settings.bside_button} disabled={busy}
        onCheckedChange={(bside_button) => save({ bside_button })} />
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
