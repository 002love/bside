import type { KeyboardEvent } from 'react';
import { localProblem } from '@/components/party/LocalProblem';
import { AddressLine } from '@/components/settings/fields';
import {
  SettingsGroup,
  SettingsHint,
  SettingsRow,
  SettingsSection,
  SettingsStepper,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { WHO_CAN_OPEN, reachOf } from '@/lib/addresses';
import { localAddress } from '@/lib/partyApi';
import { bsideOrigin } from '@/lib/server';
import { cn } from '@/lib/utils';
import type { GuestsVia, PartyNetworkInfo, PartyRelayStatus } from '@/types/party';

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

  guestsVia: GuestsVia;
  onGuestsViaChange: (via: GuestsVia) => void;
  relay: PartyRelayStatus | null | undefined;
  ownAddress: string | null;
  network: PartyNetworkInfo | null | undefined;
  /** To where the addresses are entered. */
  onOpenLinks: () => void;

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
  guestsVia,
  onGuestsViaChange,
  relay,
  ownAddress,
  network,
  onOpenLinks,
  devices = [],
  deviceId = null,
  onDeviceChange,
  disabled = false,
  layout = 'stack',
}: PartyRoomSettingsProps) {
  const songs = rules.max_tracks_per_guest;
  // The demo has no relay, so its parties are local ones.
  const hasRelay = Boolean(relay?.server);
  const shownVia = guestsVia === 'relay' && !hasRelay ? 'local' : guestsVia;
  const ways: SegmentedOption<GuestsVia>[] = [
    ...(hasRelay ? [{ value: 'relay' as const, label: 'Relay' }] : []),
    { value: 'own_address', label: 'Own address' },
    // Nothing but this computer gets into the desktop app.
    ...(network?.runs_as !== 'app' || shownVia === 'local'
      ? [{ value: 'local' as const, label: 'Wi-Fi' }]
      : []),
  ];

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
          <SettingsRow
            label="Guests come in through"
            stack
            control={
              <SegmentedControl
                aria-label="Guests come in through"
                variant="plain"
                value={shownVia}
                options={ways}
                onChange={onGuestsViaChange}
              />
            }
          >
            <WayIn
              via={shownVia}
              relay={relay?.server ?? null}
              ownAddress={ownAddress}
              network={network}
              onOpenLinks={onOpenLinks}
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

/** The address guests get, and who can open it. */
function WayIn({
  via,
  relay,
  ownAddress,
  network,
  onOpenLinks,
}: {
  via: GuestsVia;
  relay: string | null;
  ownAddress: string | null;
  network: PartyNetworkInfo | null | undefined;
  onOpenLinks: () => void;
}) {
  if (via === 'relay') {
    return (
      <AddressLine address={relay} onChange={onOpenLinks}>
        <SettingsHint>
          Works from any network. The relay passes the party on and stores none of it.
        </SettingsHint>
      </AddressLine>
    );
  }
  if (via === 'own_address') {
    const reach = ownAddress ? reachOf(ownAddress) : null;
    return (
      <AddressLine address={ownAddress} onChange={onOpenLinks}>
        {reach && (
          <SettingsHint tone={reach === 'computer' ? 'warning' : 'help'}>
            {WHO_CAN_OPEN[reach]}
          </SettingsHint>
        )}
      </AddressLine>
    );
  }
  const { address, reach } = localAddress(network, bsideOrigin());
  const problem = localProblem(network, reach);
  return (
    <AddressLine address={address}>
      {problem ? (
        <SettingsHint tone="warning">{problem}</SettingsHint>
      ) : (
        <SettingsHint>
          {reach === 'network' ? WHO_CAN_OPEN.network : 'The address you have bside open at.'}
        </SettingsHint>
      )}
    </AddressLine>
  );
}
