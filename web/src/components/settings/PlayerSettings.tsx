import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { ExternalLink, Loader2, Play, RefreshCw } from 'lucide-react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHint,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { EqualizerSettings } from './EqualizerSettings';
import { PlayerStage } from '@/components/settings/PlayerStage';
import { SettingsScene } from '@/components/settings/SettingsScene';
import { TEXT_INPUT_CLASS, TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import { SegmentedControl } from '@/components/ui/segmented';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { usePlayerState } from '@/headless';
import { useSoloist, type UseSoloistResult } from '@/hooks/useSoloist';
import {
  AUDIO_QUALITY_OPTIONS,
  NORMALIZATION_OPTIONS,
  isPlayingElsewhere,
  qualityOption,
  type AudioQuality,
  type LoudnessNormalization,
  type SoloistSettingsPatch,
  type SoloistStateSnapshot,
} from '@/lib/soloistApi';

const SYSTEM_DEFAULT_AUDIO = '__system_default__';
const SHOW_UP_TO_DATE_MS = 6_000;

export function PlayerSettings() {
  const soloist = useSoloist();
  const { status, devices } = soloist;

  if (!status || !status.available) {
    return (
      <SettingsScene
        title="Player"
        stage={
          <p className="self-center justify-self-center px-8 text-center text-[16px] text-[var(--ink-secondary)] max-lg:my-10">
            Music only plays in the bside app for your computer.
          </p>
        }
      >
        <SettingsHint>
          The app for Macs with an Apple chip, for Windows and for Linux plays music by itself. From
          here you control Spotify on your other devices.
        </SettingsHint>
      </SettingsScene>
    );
  }

  return (
    <SettingsScene
      title="Player"
      stageFirst
      stage={<PlayerStage status={status} devices={devices} />}
    >
      {!status.supported ? (
        <SettingsHint>
          Spotify has a player for Macs with an Apple chip, for Windows and for Linux, but none for{' '}
          {status.platform} yet.
        </SettingsHint>
      ) : !status.has_key || status.phase === 'needs_key' ? (
        <PlayerSetup soloist={soloist} status={status} />
      ) : (
        <PlayerControls soloist={soloist} status={status} />
      )}
    </SettingsScene>
  );
}

function KeyForm({
  soloist,
  inputLabel,
  submitLabel,
  autoFocus = false,
  onSaved,
  children,
}: {
  soloist: UseSoloistResult;
  inputLabel: string;
  submitLabel: string;
  autoFocus?: boolean;
  onSaved?: () => void;
  children?: ReactNode;
}) {
  const [apiKey, setApiKey] = useState('');
  const { busy, actionError } = soloist;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = apiKey.trim();
    if (!cleaned || busy) return;
    if (await soloist.saveKey(cleaned, true)) {
      setApiKey('');
      onSaved?.();
    }
  };
  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3">
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <input
          type="password"
          aria-label={inputLabel}
          autoFocus={autoFocus}
          value={apiKey}
          onChange={(event) => {
            setApiKey(event.target.value);
            if (actionError) soloist.clearActionError();
          }}
          placeholder={inputLabel}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={busy}
          className={TEXT_INPUT_CLASS}
        />
        <SettingsButton
          type="submit"
          variant="accent"
          disabled={busy || !apiKey.trim()}
          className="shrink-0"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitLabel}
        </SettingsButton>
      </div>
      {children}
    </form>
  );
}

function SetupStep({
  number,
  title,
  text,
  children,
}: {
  number: number;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex gap-4">
      <span
        aria-hidden="true"
        className="w-4 shrink-0 text-[17px] leading-snug font-semibold text-[var(--ink-secondary)] tabular-nums"
      >
        {number}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-[17px] leading-snug font-semibold tracking-[-0.015em] text-white">
          {title}
        </h3>
        <p className="mt-1 text-[15px] leading-relaxed text-[var(--ink-secondary)]">{text}</p>
        {children && <div className="mt-3.5">{children}</div>}
      </div>
    </li>
  );
}

/** Before there is a key. */
function PlayerSetup({
  soloist,
  status,
}: {
  soloist: UseSoloistResult;
  status: SoloistStateSnapshot;
}) {
  const problem = soloist.actionError ?? status.error;
  if (status.demo) {
    return (
      <div className="space-y-4">
        <SettingsHint>
          Your own bside asks for a key from Spotify here. The demo needs none, and nothing really
          plays.
        </SettingsHint>
        <SettingsButton
          variant="accent"
          disabled={soloist.busy}
          onClick={() => void soloist.saveKey('demo', true)}
        >
          Turn it on
        </SettingsButton>
      </div>
    );
  }
  return (
    <ol className="space-y-7">
      <SetupStep
        number={1}
        title="Get your key"
        text="Spotify gives one to everybody with Premium. Sign in there and copy the key. You do not need to create an app."
      >
        <SettingsButton onClick={() => void soloist.openDashboard()}>
          <ExternalLink className="h-4 w-4" />
          Open the page at Spotify
        </SettingsButton>
      </SetupStep>
      <SetupStep number={2} title="Paste it here" text="It stays on this computer.">
        <KeyForm soloist={soloist} inputLabel="Your Soloist key" submitLabel="Set up">
          {problem && <SettingsHint tone="danger">{problem}</SettingsHint>}
        </KeyForm>
      </SetupStep>
      <SetupStep
        number={3}
        title="bside does the rest"
        text="It downloads the player, called Soloist, from Spotify and signs it in with your account."
      />
    </ol>
  );
}

function switchDescription(status: SoloistStateSnapshot, elsewhere: boolean): string {
  switch (status.phase) {
    case 'ready':
      if (elsewhere) return 'On, the music is elsewhere';
      return status.playback.is_active &&
        (status.playback.is_playing ||
          status.playback.is_paused ||
          Boolean(status.playback.track_uri))
        ? 'On, and the music is here'
        : 'On, ready here';
    case 'downloading':
      return 'Downloading';
    case 'starting':
      return 'Starting';
    case 'pairing':
      return 'Signing in';
    case 'error':
      return 'Stopped';
    default:
      return 'Music comes from bside, without Spotify open';
  }
}

function versionText(status: SoloistStateSnapshot): string {
  if (status.update_available) {
    return `Version ${status.update_available} starts when nothing plays here`;
  }
  if (!status.version) return 'bside keeps it up to date';
  const until = status.expires_at
    ? new Date(status.expires_at * 1000).toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
      })
    : null;
  return until
    ? `Version ${status.version}, works until ${until}. bside updates it before that.`
    : `Version ${status.version}`;
}

function PlayerControls({
  soloist,
  status,
}: {
  soloist: UseSoloistResult;
  status: SoloistStateSnapshot;
}) {
  const { track } = useSettingsSave();
  const player = usePlayerState();
  const { devices, devicesLoading, busy, actionError } = soloist;
  const { settings } = status;
  const activeDeviceId = player.activeDevice?.id ?? player.snapshot?.active_device_id ?? null;
  const elsewhere = isPlayingElsewhere(status, activeDeviceId);
  const nameInputId = useId();
  const [isEditingKey, setIsEditingKey] = useState(false);
  const [isAskingToRemove, setIsAskingToRemove] = useState(false);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [check, setCheck] = useState<'idle' | 'busy' | 'done'>('idle');

  useEffect(() => {
    if (check !== 'done') return;
    const timer = window.setTimeout(() => setCheck('idle'), SHOW_UP_TO_DATE_MS);
    return () => window.clearTimeout(timer);
  }, [check]);

  const save = (patch: SoloistSettingsPatch) => track(soloist.updateSettings(patch));

  const commitName = () => {
    const cleaned = draftName?.trim();
    setDraftName(null);
    if (cleaned && cleaned !== settings.device_name) save({ device_name: cleaned });
  };

  const lookForUpdate = async () => {
    setCheck('busy');
    setCheck((await soloist.checkUpdate()) ? 'done' : 'idle');
  };

  const isWrongKey = status.error_code === 'bad_key' && !actionError;

  return (
    <div className="space-y-7">
      {status.demo && (
        <SettingsHint>This is the demo, so nothing really plays. Try what you like.</SettingsHint>
      )}
      {status.rolled_back && (
        <SettingsNotice tone="warning">
          The newest player from Spotify crashed on this computer, so bside went back to the last
          one.
        </SettingsNotice>
      )}
      {(status.phase === 'error' || actionError) && !isEditingKey && (
        <SettingsNotice
          tone="danger"
          action={
            isWrongKey ? (
              <SettingsButton onClick={() => setIsEditingKey(true)}>Replace key</SettingsButton>
            ) : (
              <SettingsButton
                disabled={busy}
                onClick={() => (actionError ? void soloist.retry() : save({ enabled: true }))}
              >
                Try again
              </SettingsButton>
            )
          }
        >
          {actionError ?? status.error ?? 'The player stopped.'}
        </SettingsNotice>
      )}
      {status.phase === 'pairing' && status.pairing_mode === 'manual' && (
        <SettingsNotice
          tone="warning"
          action={
            <SettingsButton onClick={() => void soloist.rePair()} disabled={busy}>
              Try again
            </SettingsButton>
          }
        >
          bside could not sign the player in by itself. Pick “{settings.device_name}” once in
          Spotify.
        </SettingsNotice>
      )}

      <SettingsGroup>
        <SettingsSwitchRow
          label="Play in bside"
          description={switchDescription(status, elsewhere)}
          checked={settings.enabled}
          disabled={busy}
          onCheckedChange={(enabled) => save({ enabled })}
        >
          {elsewhere && (
            <SettingsButton onClick={() => void soloist.activate()} disabled={busy}>
              <Play className="h-3.5 w-3.5 fill-current" />
              Play here
            </SettingsButton>
          )}
        </SettingsSwitchRow>

        <SettingsRow
          label="Quality"
          description={qualityOption(settings.quality).detail}
          stack
          control={
            <SegmentedControl<AudioQuality>
              aria-label="Quality"
              variant="plain"
              value={settings.quality}
              options={AUDIO_QUALITY_OPTIONS.map(({ value, label }) => ({ value, label }))}
              onChange={(quality) => save({ quality })}
            />
          }
        />

        <SettingsRow
          label="Even loudness"
          description={
            NORMALIZATION_OPTIONS.find((option) => option.value === settings.normalization)?.detail
          }
          stack
          control={
            <SegmentedControl<LoudnessNormalization>
              aria-label="Even loudness"
              variant="plain"
              value={settings.normalization}
              options={NORMALIZATION_OPTIONS.map(({ value, label }) => ({ value, label }))}
              onChange={(normalization) => save({ normalization })}
            />
          }
        />

        {status.eq_status && status.eq_status !== 'unsupported' && settings.equalizer && (
          <EqualizerSettings
            status={status}
            value={settings.equalizer}
            update={soloist.updateSettings}
          />
        )}

        <SettingsRow
          label="Speakers"
          stack
          control={
            <div className="flex items-center gap-1.5">
              <Select
                value={settings.audio_device ?? SYSTEM_DEFAULT_AUDIO}
                onValueChange={(value) =>
                  save({ audio_device: value === SYSTEM_DEFAULT_AUDIO ? null : value })
                }
              >
                <SelectTrigger
                  aria-label="Speakers"
                  className="h-9 max-w-[240px] min-w-[160px] bg-transparent text-[14.5px] font-medium hover:bg-[var(--surface-raised)] focus:bg-transparent focus-visible:ring-2 focus-visible:ring-white/50 max-sm:h-10"
                >
                  <span className="truncate">
                    <SelectValue />
                  </span>
                </SelectTrigger>
                <SelectContent className="z-[120]">
                  <SelectItem value={SYSTEM_DEFAULT_AUDIO}>Same as the computer</SelectItem>
                  {settings.audio_device &&
                    !devices.some((device) => device.id === settings.audio_device) && (
                      <SelectItem value={settings.audio_device}>
                        {settings.audio_device} (not there)
                      </SelectItem>
                    )}
                  {devices.map((device) => (
                    <SelectItem key={device.id} value={device.id}>
                      {device.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <button
                type="button"
                aria-label="Look for speakers again"
                disabled={devicesLoading}
                onClick={() => void soloist.refreshDevices()}
                className="tactile-press inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none disabled:opacity-40 max-sm:h-10 max-sm:w-10"
              >
                <RefreshCw className={devicesLoading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
              </button>
            </div>
          }
        />

        <SettingsSwitchRow
          label="Only bside on these speakers"
          description="The sound goes there unchanged. Other apps may be silent meanwhile."
          checked={settings.exclusive}
          disabled={busy}
          onCheckedChange={(exclusive) => save({ exclusive })}
        />

        <SettingsRow
          htmlFor={nameInputId}
          label="Name"
          description="In the list of devices in Spotify"
          stack
          control={
            <input
              id={nameInputId}
              type="text"
              value={draftName ?? settings.device_name}
              onChange={(event) => setDraftName(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.currentTarget.blur();
                } else if (event.key === 'Escape' && draftName !== null) {
                  event.stopPropagation();
                  setDraftName(null);
                }
              }}
              maxLength={48}
              className="h-9 w-full max-w-[220px] rounded-[9px] bg-[var(--surface-group)] px-3 text-[14.5px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] outline-none focus:shadow-[inset_0_0_0_2px_rgba(255,255,255,0.65)] max-sm:h-10"
            />
          }
        />
      </SettingsGroup>

      <SettingsSection title="Soloist, the player from Spotify">
        <SettingsGroup>
          <SettingsRow
            label="Version"
            description={versionText(status)}
            control={
              <SettingsButton
                disabled={check !== 'idle' || busy}
                onClick={() => void lookForUpdate()}
              >
                {check === 'busy'
                  ? 'Looking'
                  : check === 'done' && !status.update_available
                    ? 'Up to date'
                    : 'Look for an update'}
              </SettingsButton>
            }
          />
          <SettingsRow
            label="Not in your devices any more?"
            control={
              <SettingsButton disabled={busy} onClick={() => void soloist.rePair()}>
                Sign in again
              </SettingsButton>
            }
          />
          {!status.demo && (
            <SettingsRow
              label="Your key"
              description="Stays on this computer"
              control={
                !isEditingKey && (
                  <SettingsButton onClick={() => setIsEditingKey(true)}>Replace</SettingsButton>
                )
              }
            >
              {isEditingKey && (
                <KeyForm
                  soloist={soloist}
                  inputLabel="New Soloist key"
                  submitLabel="Save"
                  autoFocus
                  onSaved={() => setIsEditingKey(false)}
                >
                  {actionError && <SettingsHint tone="danger">{actionError}</SettingsHint>}
                  <button
                    type="button"
                    onClick={() => {
                      setIsEditingKey(false);
                      soloist.clearActionError();
                    }}
                    className={TEXT_LINK_CLASS}
                  >
                    Cancel
                  </button>
                </KeyForm>
              )}
            </SettingsRow>
          )}
          <SettingsRow
            label="Remove the player"
            description="With its key and its sign-in"
            control={
              <span className="flex items-center gap-4">
                {isAskingToRemove && (
                  <button
                    type="button"
                    onClick={() => setIsAskingToRemove(false)}
                    className={TEXT_LINK_CLASS}
                  >
                    Cancel
                  </button>
                )}
                <SettingsButton
                  variant={isAskingToRemove ? 'danger' : 'default'}
                  disabled={busy}
                  onClick={() => {
                    setIsAskingToRemove(!isAskingToRemove);
                    if (isAskingToRemove) void soloist.removeKey();
                  }}
                >
                  {isAskingToRemove ? 'Yes, remove' : 'Remove'}
                </SettingsButton>
              </span>
            }
          />
        </SettingsGroup>
      </SettingsSection>
    </div>
  );
}
