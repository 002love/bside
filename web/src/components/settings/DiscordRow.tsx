import { ExternalLink, Music2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { CoverArt } from '@/components/CoverArt';
import { Pick } from '@/components/settings/fields';
import { SettingsGroup, SettingsHint, SettingsSwitchRow } from '@/components/settings/primitives';
import { settingsButtonClass, useSettingsSave } from '@/components/settings/shared';
import { usePlayerState } from '@/headless';
import { requestPlaybackJson } from '@/lib/playerApi';
import { formatDuration } from '@/lib/utils';

const SETTINGS_URL = '/api/discord/settings';

export interface DiscordSettings {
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
  assets?: { large_image: string; small_image?: string; small_text?: string };
  timestamps?: { start: number; end?: number };
  buttons?: { label: string; url: string }[];
}

export interface UseDiscordSettingsResult {
  settings: DiscordSettings | null;
  busy: boolean;
  change: (patch: Partial<DiscordSettings>) => Promise<boolean>;
}

/** Desktop Discord Rich Presence settings, or null when the feature is unavailable. */
export function useDiscordSettings(): UseDiscordSettingsResult {
  const [settings, setSettings] = useState<DiscordSettings | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    requestPlaybackJson<DiscordSettings | null>(SETTINGS_URL).then(
      (value) => {
        if (current) setSettings(value);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  const change = useCallback(
    async (patch: Partial<DiscordSettings>) => {
      if (!settings) return false;
      setBusy(true);
      try {
        const next = await requestPlaybackJson<DiscordSettings>(SETTINGS_URL, {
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
    },
    [settings],
  );

  return { settings, busy, change };
}

function TrackProgress({ start, end }: { start: number; end?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number | null = null;
    const stop = () => {
      if (timer != null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      if (timer != null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      timer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stop();
          return;
        }
        setNow(Date.now());
      }, 1000);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        setNow(Date.now());
        startTimer();
      }
    };
    startTimer();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, []);
  const duration = end && end > start ? (end - start) * 1000 : null;
  const elapsed = Math.min(duration ?? Infinity, Math.max(0, now - start * 1000));
  return (
    <div className="mt-2 flex items-center gap-2 text-xs text-[var(--ink-secondary)] tabular-nums">
      <span>{formatDuration(elapsed)}</span>
      {duration && (
        <>
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/20">
            <div
              className="h-full rounded-full bg-white"
              style={{ width: `${(100 * elapsed) / duration}%` }}
            />
          </div>
          <span>{formatDuration(duration)}</span>
        </>
      )}
    </div>
  );
}

/** Live preview of what appears on your Discord profile, shown on the Share stage. */
export function DiscordStage({ settings }: { settings: DiscordSettings }) {
  const { track, isPlaying, isPaused, isBuffering, connected } = usePlayerState();
  const [activity, setActivity] = useState<Activity | null>(null);
  const expectingLive =
    settings.enabled && connected !== false && isPlaying && !isPaused && !isBuffering;

  useEffect(() => {
    if (!settings.enabled) {
      setActivity(null);
      return;
    }
    let current = true;
    let timer: number | undefined;
    let misses = 0;
    let latestRunId = 0;

    const clearTimer = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };

    async function refresh() {
      if (!current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const runId = ++latestRunId;
      clearTimer();
      const next = await requestPlaybackJson<Activity | null>('/api/discord/preview').catch(
        () => null,
      );
      if (!current || runId !== latestRunId) return;
      setActivity(next);
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const delay =
        next === null && expectingLive
          ? Math.min(250 * 2 ** misses++, 4000)
          : ((misses = 0), 4000);
      clearTimer();
      timer = window.setTimeout(refresh, delay);
    }

    const onVisibility = () => {
      if (!current) return;
      if (document.visibilityState === 'hidden') {
        latestRunId += 1;
        clearTimer();
      } else {
        clearTimer();
        void refresh();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    void refresh();
    return () => {
      current = false;
      latestRunId += 1;
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [
    settings,
    track?.uri,
    track?.cover_url,
    isPlaying,
    isPaused,
    isBuffering,
    connected,
    expectingLive,
  ]);

  const live = settings.enabled && isPlaying && !isPaused ? activity : null;

  return (
    <div className="w-full self-center px-5 py-7 sm:px-8 lg:px-10 lg:py-0">
      <div className="mx-auto max-w-[420px]">
        <div
          aria-label="Discord preview"
          role="group"
          className="rounded-[14px] bg-[#111214] p-4 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]"
        >
          <div className="mb-3 text-[12px] font-semibold tracking-wide text-[#b5bac1]">
            Listening to bside
          </div>

          {live ? (
            <div className="space-y-3.5">
              <div className="flex items-center gap-3.5">
                {settings.show_cover && live.assets && (
                  <div className="relative h-[68px] w-[68px] shrink-0">
                    <CoverArt
                      key={live.assets.large_image}
                      src={live.assets.large_image}
                      alt=""
                      size="lg"
                      disableCrossfade
                      className="h-full w-full rounded-[8px]"
                    />
                    {live.assets.small_image && (
                      <img
                        src="/icon-maskable-512.png"
                        alt={live.assets.small_text ?? 'bside'}
                        title={live.assets.small_text ?? 'bside'}
                        className="absolute -right-1 -bottom-1 h-6 w-6 rounded-full border-2 border-[#111214] object-cover"
                      />
                    )}
                  </div>
                )}
                <div className="min-w-0 flex-1 text-[14px] leading-snug">
                  <div className="truncate font-semibold text-white">{live.details}</div>
                  {live.state && (
                    <div
                      className="mt-0.5 line-clamp-2 break-words text-[13px] text-[#b5bac1]"
                      title={live.state}
                    >
                      {live.state}
                    </div>
                  )}
                  {live.timestamps && <TrackProgress {...live.timestamps} />}
                </div>
              </div>
              {live.buttons && live.buttons.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {live.buttons.map(({ label, url }) => (
                    <a
                      key={label}
                      className={settingsButtonClass(
                        'default',
                        'h-9 flex-1 gap-2 rounded-[8px] bg-white/[0.08] px-3 text-[13px] hover:bg-white/[0.14]',
                      )}
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {url.startsWith('https://open.spotify.com/') ? (
                        <Music2 size={15} aria-hidden="true" />
                      ) : (
                        <ExternalLink size={15} aria-hidden="true" />
                      )}
                      {label}
                    </a>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-3.5 py-2">
              <div className="flex h-[68px] w-[68px] shrink-0 items-center justify-center rounded-[8px] bg-white/[0.05] text-white/25">
                <Music2 className="h-6 w-6" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium text-white/85">
                  {settings.enabled ? 'Nothing playing' : 'Rich Presence is off'}
                </p>
                <p className="mt-0.5 text-[13px] text-[#b5bac1]">
                  {settings.enabled
                    ? 'Play a song to see a live preview.'
                    : 'Turn it on to show what you listen to on Discord.'}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Miniature thumbnail for the Share kind picker. */
export function DiscordPicture() {
  const { track } = usePlayerState();
  return (
    <span className="flex w-full items-center gap-1.5 rounded-[5px] bg-[#111214] p-1.5 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]">
      <CoverArt src={track?.cover_url ?? null} alt="" className="h-6 w-6 shrink-0 rounded-[3px]" />
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="h-[3px] w-3/4 rounded-full bg-white/85" />
        <span className="h-[3px] w-1/2 rounded-full bg-white/40" />
        <span className="h-[2px] w-full rounded-full bg-white/25">
          <span className="block h-full w-3/5 rounded-full bg-white/85" />
        </span>
      </span>
    </span>
  );
}

/** Settings rows for Discord Rich Presence inside the Share tab. */
export function DiscordControls({
  settings,
  busy,
  change,
}: {
  settings: DiscordSettings;
  busy: boolean;
  change: (patch: Partial<DiscordSettings>) => Promise<boolean>;
}) {
  const { track } = useSettingsSave();
  const save = (patch: Partial<DiscordSettings>) => track(change(patch));

  return (
    <>
      <SettingsGroup>
        <SettingsSwitchRow
          label="Show on Discord"
          description="Show the song you’re listening to on your Discord profile."
          checked={settings.enabled}
          disabled={busy}
          onCheckedChange={(enabled) => save({ enabled })}
        />
        <SettingsSwitchRow
          label="Album cover"
          checked={settings.show_cover}
          disabled={busy}
          onCheckedChange={(show_cover) => save({ show_cover })}
        />
        <SettingsSwitchRow
          label="Playback progress"
          checked={settings.show_progress}
          disabled={busy}
          onCheckedChange={(show_progress) => save({ show_progress })}
        />
        <SettingsSwitchRow
          label="Jam and Listen Along"
          description="Show when you listen together. Names stay private."
          checked={settings.show_context}
          disabled={busy}
          onCheckedChange={(show_context) => save({ show_context })}
        />
        <Pick<DiscordSettings['daily_stat']>
          label="Today’s listening"
          value={settings.daily_stat}
          onChange={(daily_stat) => save({ daily_stat })}
          options={[
            { value: 'off', label: 'Off', disabled: busy },
            { value: 'plays', label: 'Plays', disabled: busy },
            { value: 'minutes', label: 'Minutes', disabled: busy },
            { value: 'artists', label: 'Artists', disabled: busy },
          ]}
        />
        <SettingsSwitchRow
          label="Listen on Spotify"
          description="Let people open the current track on Spotify."
          checked={settings.spotify_button}
          disabled={busy}
          onCheckedChange={(spotify_button) => save({ spotify_button })}
        />
        <SettingsSwitchRow
          label="Open bside"
          description="Let people launch their own bside or try the web demo."
          checked={settings.bside_button}
          disabled={busy}
          onCheckedChange={(bside_button) => save({ bside_button })}
        />
      </SettingsGroup>
      <SettingsHint className="mt-4">
        Updates your Discord status directly on this computer whenever Discord is open.
      </SettingsHint>
    </>
  );
}
