import { useState, type KeyboardEvent } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsStepper,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { SegmentedControl } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { partyLanCommand } from '@/lib/partyApi';
import { cn } from '@/lib/utils';
import type { PartyNetworkInfo, PartyRelayStatus } from '@/types/party';

export const MIN_SONGS_PER_GUEST = 1;
export const MAX_SONGS_PER_GUEST = 20;

const COOLDOWN_OPTIONS = [
  { value: 0, label: 'Off' },
  { value: 10, label: '10s' },
  { value: 15, label: '15s' },
  { value: 30, label: '30s' },
  { value: 60, label: '1m' },
  { value: 120, label: '2m' },
] as const;

const AUTO_DEVICE = '__auto__';

export interface PartyRuleValues {
  max_tracks_per_guest: number;
  cooldown_secs: number;
  allow_duplicates: boolean;
  require_name: boolean;
}

export interface PartyRoomSettingsProps {
  rules: PartyRuleValues;
  onRulesChange: (patch: Partial<PartyRuleValues>) => void;

  roomName: string;
  onRoomNameChange: (value: string) => void;
  /** Live rooms save text fields on blur or Enter instead of on every key. */
  onRoomNameCommit?: () => void;
  roomNamePlaceholder?: string;

  publicUrl: string;
  onPublicUrlChange: (value: string) => void;
  onPublicUrlCommit?: () => void;

  useRelay: boolean;
  onUseRelayChange: (value: boolean) => void;
  relay: PartyRelayStatus | null | undefined;

  network: PartyNetworkInfo | null | undefined;

  devices?: { id: string; name: string }[];
  deviceId?: string | null;
  onDeviceChange?: (id: string | null) => void;

  disabled?: boolean;
  /** `columns` splits the groups in two on wide screens (setup page). */
  layout?: 'stack' | 'columns';
}

function commitOnEnter(commit?: () => void) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && commit) {
      event.preventDefault();
      commit();
      event.currentTarget.blur();
    }
  };
}

const textInputClass =
  'h-8 w-full rounded-[8px] bg-[var(--surface-raised)] px-2.5 text-[13px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] outline-none transition-shadow placeholder:text-[var(--ink-muted)] hover:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.32)] disabled:opacity-50';

export function PartyRoomSettings({
  rules,
  onRulesChange,
  roomName,
  onRoomNameChange,
  onRoomNameCommit,
  roomNamePlaceholder = 'Party queue',
  publicUrl,
  onPublicUrlChange,
  onPublicUrlCommit,
  useRelay,
  onUseRelayChange,
  relay,
  network,
  devices = [],
  deviceId = null,
  onDeviceChange,
  disabled = false,
  layout = 'stack',
}: PartyRoomSettingsProps) {
  const songs = rules.max_tracks_per_guest;
  const hasOwnAddress = publicUrl.trim() !== '';
  const relayName = relay?.server?.replace(/^https?:\/\//, '');
  const isShared = Boolean(relayName) && useRelay && !hasOwnAddress;

  const roomAndRules = (
    <>
      <SettingsSection title="Room">
        <SettingsGroup disabled={disabled}>
          <SettingsRow
            htmlFor="party-room-name"
            label="Name"
            description="Guests see it at the top of their page."
            stack
            control={
              <input
                id="party-room-name"
                value={roomName}
                onChange={(e) => onRoomNameChange(e.target.value)}
                onBlur={onRoomNameCommit}
                onKeyDown={commitOnEnter(onRoomNameCommit)}
                placeholder={roomNamePlaceholder}
                maxLength={64}
                autoComplete="off"
                className={cn(textInputClass, 'sm:w-56')}
              />
            }
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Requests">
        <SettingsGroup disabled={disabled}>
          <SettingsRow
            label="Songs per guest"
            description="How many of a guest's songs can wait in the queue at once."
            control={
              <SettingsStepper
                value={songs}
                minWidth={40}
                canDecrement={songs > MIN_SONGS_PER_GUEST}
                canIncrement={songs < MAX_SONGS_PER_GUEST}
                onDecrement={() => onRulesChange({ max_tracks_per_guest: songs - 1 })}
                onIncrement={() => onRulesChange({ max_tracks_per_guest: songs + 1 })}
                decrementLabel="One song fewer per guest"
                incrementLabel="One song more per guest"
              />
            }
          />
          <SettingsRow
            label="Wait between requests"
            description="Time a guest waits before adding another song."
            stack
            control={
              <SegmentedControl
                aria-label="Wait between requests"
                size="sm"
                value={rules.cooldown_secs}
                options={COOLDOWN_OPTIONS}
                onChange={(value) => onRulesChange({ cooldown_secs: value })}
                className="w-full sm:w-[264px]"
              />
            }
          />
          <SettingsSwitchRow
            label="Allow repeats"
            description="Guests can add a song that is already playing or queued."
            checked={rules.allow_duplicates}
            onCheckedChange={(checked) => onRulesChange({ allow_duplicates: checked })}
          />
          <SettingsSwitchRow
            label="Ask for a name"
            description="Guests type a name before adding songs, so you know who picked what."
            checked={rules.require_name}
            onCheckedChange={(checked) => onRulesChange({ require_name: checked })}
          />
        </SettingsGroup>
      </SettingsSection>
    </>
  );

  const sharing = (
    <>
      <SettingsSection title="Sharing">
        <SettingsGroup disabled={disabled}>
          {relayName && (
            <SettingsSwitchRow
              label="Open to any network"
              description={
                hasOwnAddress ? (
                  'Not needed while you use your own address.'
                ) : (
                  <>
                    Guests come in through{' '}
                    <span className="font-mono text-[12px] text-white">{relayName}</span>, so they
                    don&rsquo;t need your Wi-Fi. It passes on the party and stores none of it.
                  </>
                )
              }
              checked={useRelay && !hasOwnAddress}
              disabled={hasOwnAddress}
              onCheckedChange={onUseRelayChange}
            />
          )}
          {/* With a relay nobody has to restart bside, so this only matters without one. */}
          {!isShared && <WifiRow network={network} />}
          <SettingsRow
            htmlFor="party-public-url"
            label="Your own address"
            description="Optional: a domain, Tailscale Funnel or Cloudflare Tunnel that leads to this bside. Only the party page is reachable through it."
          >
            <input
              id="party-public-url"
              value={publicUrl}
              onChange={(e) => onPublicUrlChange(e.target.value)}
              onBlur={onPublicUrlCommit}
              onKeyDown={commitOnEnter(onPublicUrlCommit)}
              placeholder="https://jukebox.example.com"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              className={cn(textInputClass, 'font-mono text-[12px]')}
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      {onDeviceChange && devices.length > 0 && (
        <SettingsSection title="Playback">
          <SettingsGroup disabled={disabled}>
            <SettingsRow
              label="Spotify device"
              description="Where guests' songs are queued."
              stack
              control={
                <Select
                  value={deviceId ?? AUTO_DEVICE}
                  onValueChange={(value) => onDeviceChange(value === AUTO_DEVICE ? null : value)}
                >
                  <SelectTrigger
                    aria-label="Spotify device"
                    className="h-8 w-full bg-[var(--surface-raised)] text-[12.5px] shadow-[inset_0_0_0_1px_var(--hairline-strong)] hover:bg-[var(--surface-raised-hover)] sm:w-52"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-[100]">
                    <SelectItem value={AUTO_DEVICE}>Whichever is playing</SelectItem>
                    {devices.map((device) => (
                      <SelectItem key={device.id} value={device.id}>
                        {device.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              }
            />
          </SettingsGroup>
        </SettingsSection>
      )}
    </>
  );

  if (layout === 'columns') {
    return (
      <div className="grid grid-cols-1 gap-x-8 gap-y-6 xl:grid-cols-2">
        <div className="space-y-6">{roomAndRules}</div>
        <div className="space-y-6">{sharing}</div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {roomAndRules}
      {sharing}
    </div>
  );
}

function WifiRow({ network }: { network: PartyNetworkInfo | null | undefined }) {
  const [copied, setCopied] = useState(false);
  const ready = Boolean(network?.is_lan_accessible && network.suggested_lan_url);

  if (ready) {
    return (
      <SettingsRow
        label="Same Wi-Fi"
        description={
          <>
            Phones on your network open{' '}
            <span className="font-mono text-[12px] text-white">
              {network!.suggested_lan_url!.replace(/^https?:\/\//, '')}
            </span>
          </>
        }
        control={
          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--accent-sage)]">
            <Check className="h-3.5 w-3.5" />
            Ready
          </span>
        }
      />
    );
  }

  const command = partyLanCommand(network?.port);
  return (
    <SettingsRow label="Same Wi-Fi">
      <SettingsNotice
        tone="warning"
        action={
          <SettingsButton
            onClick={() => {
              void navigator.clipboard
                ?.writeText(command)
                .then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1600);
                })
                .catch(() => {});
            }}
            aria-label="Copy command"
            className="h-7 px-2"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </SettingsButton>
        }
      >
        Phones can&rsquo;t reach this computer yet. Restart bside with{' '}
        <code className="font-mono text-[12px] text-white">{command}</code>
      </SettingsNotice>
    </SettingsRow>
  );
}
