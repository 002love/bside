import { useId, useState, type FormEvent } from 'react';
import {
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHint,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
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
import { useSoloist } from '@/hooks/useSoloist';
import {
  AUDIO_QUALITY_OPTIONS,
  NORMALIZATION_OPTIONS,
  qualityOption,
  type AudioQuality,
  type LoudnessNormalization,
  type SoloistSettingsPatch,
} from '@/lib/soloistApi';

const SYSTEM_DEFAULT_AUDIO = '__system_default__';

const SETUP_STEPS = [
  {
    icon: KeyRound,
    title: '1. Create your personal key',
    text: 'Spotify gives every Premium listener a personal Soloist key. It stays private on this computer.',
  },
  {
    icon: Download,
    title: '2. Paste it below',
    text: 'bside downloads the official Spotify Soloist player directly from Spotify and checks it before starting.',
  },
  {
    icon: Sparkles,
    title: '3. Paired automatically',
    text: 'bside connects the player to your Spotify account for you. If needed, you can also pick it once in Spotify.',
  },
] as const;

export function PlayerSettings() {
  const soloist = useSoloist();
  const { track } = useSettingsSave();
  const { status, devices, devicesLoading, busy, actionError } = soloist;

  const keyInputId = useId();
  const nameInputId = useId();

  const [apiKey, setApiKey] = useState('');
  const [editingKey, setEditingKey] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  if (!status || !status.available) {
    return (
      <SettingsScene
        title="Player"
        stage={
          <div className="flex h-full items-center justify-center px-8 text-center text-[15px] text-[var(--ink-secondary)]">
            Built-in audio playback is available in the bside desktop app.
          </div>
        }
      >
        <SettingsHint>
          Open the desktop app on Apple Silicon Mac, Windows x64, or Linux to play Spotify audio
          directly inside bside.
        </SettingsHint>
      </SettingsScene>
    );
  }

  const save = (patch: SoloistSettingsPatch) => {
    const promise = soloist.updateSettings(patch);
    track(promise);
    return promise;
  };

  const handleSaveKey = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = apiKey.trim();
    if (!cleaned || busy) return;
    const ok = await soloist.saveKey(cleaned, true);
    if (ok) {
      setApiKey('');
      setEditingKey(false);
    }
  };

  const handleNameCommit = async () => {
    if (draftName == null) return;
    const cleaned = draftName.trim();
    setDraftName(null);
    if (!cleaned || cleaned === status.settings.device_name) return;
    await save({ device_name: cleaned });
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      await soloist.checkUpdate();
    } finally {
      setCheckingUpdate(false);
    }
  };

  const showOnboarding = !status.has_key || status.phase === 'needs_key';
  const chosenQuality = qualityOption(status.settings.quality);

  return (
    <SettingsScene
      title="Player"
      stageFirst
      stage={<PlayerStage status={status} devices={devices} />}
    >
      {!status.supported ? (
        <div className="space-y-4">
          <SettingsHint>
            Spotify does not publish Soloist for {status.platform} yet. Built-in playback is
            supported on Apple Silicon Mac, Windows (x64), and Linux.
          </SettingsHint>
          <SettingsHint>
            bside still works as a full remote control for Spotify on this computer or any other
            device.
          </SettingsHint>
        </div>
      ) : showOnboarding ? (
        <div className="space-y-7">
          <p className="text-[15.5px] leading-relaxed text-[var(--ink-secondary)]">
            Play Spotify right inside bside — up to Lossless FLAC — with no separate Spotify window
            needed. Powered by Spotify Soloist.
          </p>

          {/* 3-step visual onboarding guide */}
          <div className="space-y-5">
            {SETUP_STEPS.map(({ icon: Icon, title, text }) => (
              <div key={title} className="flex gap-3.5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-white">
                  <Icon className="h-[18px] w-[18px]" />
                </span>
                <div className="min-w-0 pt-0.5">
                  <div className="text-[15px] font-semibold tracking-[-0.015em] text-white">
                    {title}
                  </div>
                  <p className="mt-0.5 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
                    {text}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <SettingsButton onClick={() => void soloist.openDashboard()}>
              <ExternalLink className="h-4 w-4" />
              Open Spotify Soloist page
            </SettingsButton>
            <span className="text-[13px] text-[var(--ink-muted)]">Requires Spotify Premium</span>
          </div>

          <form onSubmit={(e) => void handleSaveKey(e)} className="space-y-3 border-t border-[var(--hairline)] pt-5">
            <label
              htmlFor={keyInputId}
              className="block text-[14px] font-medium text-[var(--ink-secondary)]"
            >
              Your Spotify Soloist API key
            </label>
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <input
                id={keyInputId}
                type="password"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (actionError) soloist.clearActionError();
                }}
                placeholder="Paste your Soloist key"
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
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Connecting
                  </>
                ) : (
                  'Connect player'
                )}
              </SettingsButton>
            </div>
            {(actionError || status.error) && (
              <SettingsHint tone="danger">{actionError ?? status.error}</SettingsHint>
            )}
          </form>
        </div>
      ) : (
        <div className="space-y-7">
          {/* Status / Error / Rollback notices */}
          {status.demo && (
            <SettingsHint>
              Interactive demo preview — changes update the studio stage live without contacting
              Spotify.
            </SettingsHint>
          )}
          {status.rolled_back && (
            <SettingsNotice tone="warning">
              Spotify’s latest Soloist build crashed on startup, so bside automatically rolled back
              to the previous working build.
            </SettingsNotice>
          )}
          {(status.phase === 'error' || actionError) && (
            <SettingsNotice
              tone="danger"
              action={
                <SettingsButton onClick={() => void save({ enabled: true })} disabled={busy}>
                  Retry
                </SettingsButton>
              }
            >
              {actionError ?? status.error ?? 'The built-in player stopped unexpectedly.'}
            </SettingsNotice>
          )}
          {status.phase === 'pairing' && (
            <SettingsNotice
              tone="warning"
              action={
                <SettingsButton onClick={() => void soloist.rePair()} disabled={busy}>
                  Retry
                </SettingsButton>
              }
            >
              {status.pairing_mode === 'auto'
                ? 'Pairing automatically with your Spotify account…'
                : `Open Spotify on your phone or computer and select “${status.settings.device_name}” once to finish pairing.`}
            </SettingsNotice>
          )}

          {/* Primary controls */}
          <SettingsGroup>
            <SettingsSwitchRow
              label="Built-in player"
              description={
                status.phase === 'ready'
                  ? status.playback.is_active
                    ? 'Playing audio on this computer'
                    : `Ready as “${status.settings.device_name}”`
                  : status.phase === 'downloading'
                    ? 'Downloading official Spotify Soloist build…'
                    : status.phase === 'starting'
                      ? 'Starting player…'
                      : 'Play Spotify audio directly inside bside'
              }
              checked={status.settings.enabled}
              disabled={busy}
              onCheckedChange={(enabled) => void save({ enabled })}
            >
              {status.phase === 'ready' && !status.playback.is_active && (
                <SettingsButton onClick={() => void soloist.activate()} disabled={busy}>
                  <Play className="h-3.5 w-3.5" />
                  Play on this computer
                </SettingsButton>
              )}
            </SettingsSwitchRow>

            <SettingsRow
              label="Audio quality"
              description={`${chosenQuality.bitrateLabel} · ${chosenQuality.trafficPerHour}`}
              stack
              control={
                <SegmentedControl<AudioQuality>
                  aria-label="Audio quality"
                  variant="plain"
                  value={status.settings.quality}
                  options={AUDIO_QUALITY_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                  }))}
                  onChange={(quality) => void save({ quality })}
                />
              }
            />

            <SettingsRow
              label="Loudness normalization"
              description={
                NORMALIZATION_OPTIONS.find((n) => n.value === status.settings.normalization)?.detail
              }
              stack
              control={
                <SegmentedControl<LoudnessNormalization>
                  aria-label="Loudness normalization"
                  variant="plain"
                  value={status.settings.normalization}
                  options={NORMALIZATION_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                  }))}
                  onChange={(normalization) => void save({ normalization })}
                />
              }
            />

            <SettingsRow
              label="Audio output"
              stack
              control={
                <div className="flex items-center gap-1.5">
                  <Select
                    value={status.settings.audio_device ?? SYSTEM_DEFAULT_AUDIO}
                    onValueChange={(val) =>
                      void save({
                        audio_device: val === SYSTEM_DEFAULT_AUDIO ? null : val,
                      })
                    }
                  >
                    <SelectTrigger
                      aria-label="Audio output"
                      className="h-9 max-w-[240px] min-w-[160px] bg-transparent text-[14.5px] font-medium hover:bg-[var(--surface-raised)] focus:bg-transparent focus-visible:ring-2 focus-visible:ring-white/50 max-sm:h-10"
                    >
                      <span className="truncate">
                        <SelectValue />
                      </span>
                    </SelectTrigger>
                    <SelectContent className="z-[120]">
                      <SelectItem value={SYSTEM_DEFAULT_AUDIO}>System default</SelectItem>
                      {status.settings.audio_device &&
                        !devices.some((dev) => dev.id === status.settings.audio_device) && (
                          <SelectItem value={status.settings.audio_device}>
                            {status.settings.audio_device} (unavailable)
                          </SelectItem>
                        )}
                      {devices.map((dev) => (
                        <SelectItem key={dev.id} value={dev.id}>
                          {dev.name}
                          {dev.is_default ? ' (default)' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <button
                    type="button"
                    aria-label="Refresh audio devices"
                    disabled={devicesLoading}
                    onClick={() => void soloist.refreshDevices()}
                    className="tactile-press inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-[var(--surface-raised)] hover:text-white disabled:opacity-40"
                  >
                    <RefreshCw className={devicesLoading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
                  </button>
                </div>
              }
            />

            <SettingsSwitchRow
              label="Exclusive output"
              description="Send audio straight to the selected device without system mixing. Other apps may lose sound while playing."
              checked={status.settings.exclusive}
              disabled={busy}
              onCheckedChange={(exclusive) => void save({ exclusive })}
            />

            <SettingsRow
              htmlFor={nameInputId}
              label="Device name"
              description="How this player appears in Spotify Connect."
              stack
              control={
                <input
                  id={nameInputId}
                  type="text"
                  value={draftName ?? status.settings.device_name}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={() => void handleNameCommit()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape' && draftName !== null) {
                      e.stopPropagation();
                      setDraftName(null);
                    }
                  }}
                  maxLength={48}
                  className="h-9 w-full max-w-[220px] rounded-[9px] bg-[var(--surface-group)] px-3 text-[14.5px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] outline-none focus:shadow-[inset_0_0_0_2px_rgba(255,255,255,0.65)]"
                />
              }
            />
          </SettingsGroup>

          {/* Engine maintenance & key section */}
          <SettingsSection title="Engine & key">
            <SettingsGroup>
              <SettingsRow
                label="Spotify Soloist"
                description={
                  status.version
                    ? `Version ${status.version}${
                        status.days_remaining != null
                          ? ` · ${status.days_remaining} days before build expiry`
                          : ''
                      }`
                    : 'Managed automatically from Spotify'
                }
                control={
                  <SettingsButton
                    disabled={checkingUpdate || busy}
                    onClick={() => void handleCheckUpdate()}
                  >
                    {checkingUpdate ? 'Checking…' : 'Check for update'}
                  </SettingsButton>
                }
              />

              <SettingsRow
                label="Spotify Connect link"
                description="Re-pair if this computer stops appearing in your devices."
                control={
                  <SettingsButton disabled={busy} onClick={() => void soloist.rePair()}>
                    Re-pair
                  </SettingsButton>
                }
              />

              <SettingsRow
                label="Personal API key"
                description="Saved privately on this computer."
                control={
                  !editingKey && (
                    <span className="flex items-center gap-3">
                      <SettingsButton onClick={() => setEditingKey(true)}>Replace key</SettingsButton>
                    </span>
                  )
                }
              >
                {editingKey && (
                  <form
                    onSubmit={(e) => void handleSaveKey(e)}
                    className="max-w-[380px] space-y-3"
                  >
                    <input
                      type="password"
                      aria-label="New Spotify Soloist API key"
                      autoFocus
                      value={apiKey}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        if (actionError) soloist.clearActionError();
                      }}
                      placeholder="Paste new Soloist API key"
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      disabled={busy}
                      className={TEXT_INPUT_CLASS}
                    />
                    <div className="flex items-center gap-4">
                      <SettingsButton
                        type="submit"
                        variant="accent"
                        disabled={busy || !apiKey.trim()}
                      >
                        Save key
                      </SettingsButton>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingKey(false);
                          setApiKey('');
                        }}
                        className={TEXT_LINK_CLASS}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </SettingsRow>

              <SettingsRow
                label="Remove built-in player"
                description="Deletes the saved key and Spotify Connect session on this computer."
                control={
                  <span className="flex items-center gap-4">
                    {confirmRemove && (
                      <button
                        type="button"
                        onClick={() => setConfirmRemove(false)}
                        className={TEXT_LINK_CLASS}
                      >
                        Cancel
                      </button>
                    )}
                    <SettingsButton
                      variant={confirmRemove ? 'danger' : 'default'}
                      disabled={busy}
                      onClick={() => {
                        if (!confirmRemove) {
                          setConfirmRemove(true);
                          return;
                        }
                        setConfirmRemove(false);
                        void soloist.removeKey();
                      }}
                    >
                      {confirmRemove ? 'Yes, remove' : 'Remove'}
                    </SettingsButton>
                  </span>
                }
              />
            </SettingsGroup>
          </SettingsSection>
        </div>
      )}
    </SettingsScene>
  );
}
