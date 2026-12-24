import { LyricsOptions } from '@/components/lyrics/LyricsOptions';
import { LyricsPreview } from '@/components/lyrics/LyricsPreview';
import { SettingsHint } from '@/components/settings/primitives';
import { SettingsScene } from '@/components/settings/SettingsScene';
import { TEXT_LINK_CLASS } from '@/components/settings/shared';
import {
  DEFAULT_LYRICS_PREFS,
  updateLyricsPrefs,
  useLyricsPrefs,
  type LyricsPrefs,
} from '@/lib/lyricsPrefs';
import { cn } from '@/lib/utils';
import type { AccountProfile } from '@/types/api';

export function LyricsSettings({ profile }: { profile: AccountProfile | null }) {
  const prefs = useLyricsPrefs();
  const isDefault = (Object.keys(prefs) as (keyof LyricsPrefs)[]).every(
    (key) => prefs[key] === DEFAULT_LYRICS_PREFS[key],
  );

  return (
    <SettingsScene title="Lyrics" stageFirst stage={<LyricsPreview profile={profile} />}>
      <LyricsOptions />
      <SettingsHint className="mt-5">
        Does the text run ahead of your speakers? Play a song and let it come later until both
        match. These settings are for this device only.
      </SettingsHint>
      {!isDefault && (
        <button
          type="button"
          onClick={() => updateLyricsPrefs(DEFAULT_LYRICS_PREFS)}
          className={cn(TEXT_LINK_CLASS, 'mt-4')}
        >
          Put everything back
        </button>
      )}
    </SettingsScene>
  );
}
