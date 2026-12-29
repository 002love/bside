import { useEffect, useState } from 'react';
import { SettingsHint, SettingsSwitchRow } from '@/components/settings/primitives';
import { TEXT_INPUT_CLASS, TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import { requestPlaybackJson } from '@/lib/playerApi';

const URL = '/api/discord/settings';

interface DiscordSettings {
  enabled: boolean;
  application_id: string;
}

export function DiscordRow() {
  const { track } = useSettingsSave();
  const [settings, setSettings] = useState<DiscordSettings | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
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
  const id = draft ?? settings.application_id;
  const valid = /^[1-9][0-9]{16,19}$/.test(id) && BigInt(id) <= 18446744073709551615n;

  async function change(enabled: boolean) {
    setBusy(true);
    try {
      const next = await requestPlaybackJson<DiscordSettings>(URL, {
        method: 'PUT',
        body: JSON.stringify({ enabled, application_id: id }),
      });
      setSettings(next);
      setDraft(null);
      return next.enabled === enabled;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSwitchRow
      label="Discord Rich Presence"
      description="Show your song, artists, cover and progress on Discord, including when you’re in a Jam or listening along."
      checked={settings.enabled}
      disabled={busy || (!settings.enabled && !valid)}
      onCheckedChange={(enabled) => track(change(enabled))}
    >
      {!settings.enabled && (!settings.application_id || draft !== null) && (
        <div className="space-y-2">
          <SettingsHint>
            Create an app in the{' '}
            <a className={TEXT_LINK_CLASS} href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">
              Discord Developer Portal
            </a>
            , then paste its public Application ID here and turn on sharing.
          </SettingsHint>
          <input
            aria-label="Discord Application ID"
            aria-invalid={Boolean(id) && !valid}
            className={TEXT_INPUT_CLASS}
            inputMode="numeric"
            autoComplete="off"
            placeholder="Application ID"
            value={id}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value.trim())}
          />
          {id && !valid && <SettingsHint tone="warning">Enter the 17 to 20 digits of the Application ID.</SettingsHint>}
        </div>
      )}
      {!settings.enabled && settings.application_id && draft === null && (
        <button type="button" className={TEXT_LINK_CLASS} disabled={busy} onClick={() => setDraft(id)}>
          Change application ID
        </button>
      )}
    </SettingsSwitchRow>
  );
}
