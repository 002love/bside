import { useState } from 'react';
import { LinkMap, type LinkRoute } from '@/components/settings/LinkMap';
import { JamProtocolLabel } from '@/components/jam/JamProtocolBadge';
import { AddressRow, Pick } from '@/components/settings/fields';
import { SettingsGroup, SettingsHint } from '@/components/settings/primitives';
import { SettingsScene } from '@/components/settings/SettingsScene';
import { TEXT_LINK_CLASS, useSettingsSave } from '@/components/settings/shared';
import { useEmbedSettings } from '@/hooks/useEmbedSettings';
import type { UseJamResult } from '@/hooks/useJam';
import { WHO_CAN_OPEN, bareAddress, isOwnAddress, reachOf } from '@/lib/addresses';
import { readmeServer } from '@/lib/cardSharing';
import { isRelayUrl } from '@/lib/embedsApi';
import { canStartProtocol, preferredJamProtocol } from '@/lib/jamApi';
import { localAddress } from '@/lib/partyApi';
import { bsideOrigin } from '@/lib/server';
import type { EmbedSettingsPatch, EmbedSettingsResponse } from '@/types/embeds';
import type { JamProtocol } from '@/types/jam';
import type { PartyHostState } from '@/types/party';

const TITLE = 'Links';

export interface LinksSettingsProps {
  party: PartyHostState | null;
  jam?: UseJamResult;
  onOpenParty: () => void;
  onOpenCards: () => void;
}

/** Parties and cards can choose a route. Jams always go through a relay. */
export function LinksSettings(props: LinksSettingsProps) {
  const { data, error, update } = useEmbedSettings(true);
  if (!data) {
    return (
      <SettingsScene
        title={TITLE}
        lead={
          error && (
            <SettingsHint tone="danger">
              Couldn&apos;t load these settings. {error.message}
            </SettingsHint>
          )
        }
        stage={null}
      >
        {null}
      </SettingsScene>
    );
  }
  return <LoadedLinks {...props} data={data} problem={error?.message ?? null} update={update} />;
}

function LoadedLinks({
  party,
  jam,
  onOpenParty,
  onOpenCards,
  data,
  problem,
  update,
}: LinksSettingsProps & {
  data: EmbedSettingsResponse;
  problem: string | null;
  update: (patch: EmbedSettingsPatch) => Promise<boolean>;
}) {
  const { track } = useSettingsSave();
  const { settings, default_relay_url: defaultRelay } = data;
  const save = (patch: EmbedSettingsPatch) => track(update(patch));

  const [anotherOpen, setAnotherOpen] = useState(settings.relay_url !== null);
  const isAnother = anotherOpen || settings.relay_url !== null || !defaultRelay;
  const relay = settings.relay_url ?? defaultRelay;
  const jamRelay = relay ?? data.demo_jam_relay_url ?? null;

  const jamState = jam?.state ?? null;
  const preferredJam: JamProtocol = preferredJamProtocol(jamState);
  const canStartBside = jamState ? canStartProtocol(jamState, 'bside') : Boolean(jamRelay);
  const canStartSpotify = jamState ? canStartProtocol(jamState, 'spotify') : false;

  const page = bsideOrigin();
  const pageReach = reachOf(page);
  const ownAddress = settings.public_base_url;
  const ownReach = ownAddress ? reachOf(ownAddress) : null;

  const jamLane =
    jamState && preferredJam === 'spotify'
      ? {
          title: 'Jam',
          from: 'Listeners',
          route: { via: 'spotify' as const, address: canStartSpotify ? 'Spotify Jam' : null },
          label: canStartSpotify ? 'Uses Spotify Jam' : 'Spotify session required',
        }
      : {
          title: 'Jam',
          from: 'Listeners',
          route: { via: 'relay' as const, address: jamRelay },
          label: jamRelay ? 'Always uses a relay' : 'Relay required',
        };

  return (
    <SettingsScene
      title={TITLE}
      stage={
        <LinkMap
          lanes={[
            {
              title: 'Party guests',
              from: 'Phones',
              route: partyRoute(party, relay, ownAddress),
              label: 'Choose in Party queue',
              onAction: onOpenParty,
            },
            jamLane,
            {
              title: 'README cards',
              from: 'GitHub',
              route: cardsRoute(data, relay),
              label: 'Choose in Share',
              onAction: onOpenCards,
            },
          ]}
        />
      }
    >
      <SettingsGroup>
        {jam && jamState && (
          <Pick<JamProtocol>
            label="Jam mode"
            value={preferredJam}
            options={[
              {
                value: 'bside',
                label: <JamProtocolLabel protocol="bside" />,
                ariaLabel: 'bside Jam',
                disabled: !canStartBside,
                title: canStartBside ? undefined : 'Needs a relay address',
              },
              {
                value: 'spotify',
                label: <JamProtocolLabel protocol="spotify" />,
                ariaLabel: 'Spotify Jam',
                disabled: !canStartSpotify,
                title: canStartSpotify ? undefined : 'Needs an active Spotify session',
              },
            ]}
            onChange={(next) => {
              if (next !== preferredJam) track(jam.setPreferredProtocol(next));
            }}
          >
            <SettingsHint>
              {preferredJam === 'spotify'
                ? 'Starts a native Spotify Jam that friends can join from Spotify or bside.'
                : 'Syncs playback through a bside relay so friends listen together.'}
            </SettingsHint>
            {!canStartBside && (
              <SettingsHint tone="warning">
                bside Jam needs a relay configured below.
              </SettingsHint>
            )}
            {!canStartSpotify && (
              <SettingsHint tone="warning">
                Spotify Jam needs an active Spotify session.
              </SettingsHint>
            )}
          </Pick>
        )}
        {defaultRelay && (
          <Pick
            label="Relay"
            value={isAnother ? 'another' : 'default'}
            options={[
              { value: 'default', label: 'bside relay' },
              { value: 'another', label: 'Another' },
            ]}
            onChange={(next) => {
              setAnotherOpen(next === 'another');
              if (next === 'default' && settings.relay_url !== null) save({ relay_url: null });
            }}
          >
            {!isAnother && (
              <SettingsHint>{bareAddress(defaultRelay)}, run by the author of bside.</SettingsHint>
            )}
          </Pick>
        )}
        {isAnother && (
          <AddressRow
            label="Relay address"
            saved={settings.relay_url}
            placeholder="https://relay.example.com"
            isValid={isRelayUrl}
            problem="The address has to start with https://"
            onSave={(relay_url) => save({ relay_url })}
          />
        )}
        <AddressRow
          label="Your own address"
          saved={ownAddress}
          placeholder="https://bside.example.com"
          isValid={isOwnAddress}
          problem="The address has to start with https:// or http://"
          onSave={(public_base_url) => save({ public_base_url })}
        >
          {ownReach && ownReach !== 'internet' && (
            <SettingsHint tone="warning">{WHO_CAN_OPEN[ownReach]}</SettingsHint>
          )}
          {!ownAddress && pageReach === 'internet' && (
            <button
              type="button"
              onClick={() => save({ public_base_url: page })}
              className={TEXT_LINK_CLASS}
            >
              Use {bareAddress(page)}, where you are now
            </button>
          )}
        </AddressRow>
      </SettingsGroup>
      <SettingsHint className="mt-4">
        Your own address is a domain or a tunnel that leads to{' '}
        {pageReach === 'computer' ? bareAddress(page) : 'this bside'}. It only goes into links and
        does not open your dashboard to anyone.
      </SettingsHint>
      {problem && (
        <SettingsHint tone="danger" className="mt-4">
          {problem}
        </SettingsHint>
      )}
    </SettingsScene>
  );
}

function partyRoute(
  party: PartyHostState | null,
  relay: string | null,
  ownAddress: string | null,
): LinkRoute | null {
  if (!party) return null;
  const via = party.settings.guests_via;
  if (via === 'relay' && relay) return { via: 'relay', address: relay };
  if (via === 'own_address') return { via: 'direct', address: ownAddress };
  return { via: 'direct', address: localAddress(party.network, bsideOrigin()).address };
}

function cardsRoute(data: EmbedSettingsResponse, relay: string | null): LinkRoute | null {
  switch (readmeServer(data.settings)) {
    case 'relay':
      return { via: 'relay', address: relay };
    case 'computer':
      return { via: 'direct', address: data.settings.public_base_url };
    case 'nobody':
      return null;
  }
}
