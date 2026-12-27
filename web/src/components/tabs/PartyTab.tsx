import { useMemo, useState } from 'react';
import { Check, ExternalLink, Link2, Loader2, Maximize2, Power, SlidersHorizontal } from 'lucide-react';
import { localProblem } from '@/components/party/LocalProblem';
import { PartyGuests, PartyQueue } from '@/components/party/PartyLists';
import { PartyError, PartyNotices } from '@/components/party/PartyNotices';
import { PartyPresent } from '@/components/party/PartyPresent';
import { PartySettingsDialog } from '@/components/party/PartySettingsDialog';
import { PartyStage } from '@/components/party/PartyStage';
import { ROOM_ACCENT_BUTTON, ROOM_BUTTON, ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import { RoomMenu, RoomMenuItem, RoomMenuSeparator } from '@/components/room/RoomMenu';
import { usePlayerState } from '@/headless';
import type { UsePartyHostResult } from '@/hooks/usePartyHost';
import { useSoloist } from '@/hooks/useSoloist';
import { copyText } from '@/lib/clipboard';
import { useCoverAccent } from '@/lib/extractColor';
import { partyLink } from '@/lib/partyApi';
import { bsideOrigin } from '@/lib/server';
import { canOfferBuiltInPlayer } from '@/lib/soloistApi';
import { cn } from '@/lib/utils';
import type { PartyHostState, PartyQueueEntry, PartyStats } from '@/types/party';

export interface PartyTabProps {
  party: UsePartyHostResult;
  onExit: () => void;
  /** To where the addresses of the relay and of this bside are entered. */
  onOpenLinks: () => void;
  /** Opens Settings directly on the built-in Player tab. */
  onOpenPlayerSettings?: () => void;
}

function defaultRoomName(hostName: string | null | undefined): string {
  return hostName ? `${hostName}’s party` : 'Party queue';
}

export function PartyTab({ party, onExit, onOpenLinks, onOpenPlayerSettings }: PartyTabProps) {
  const player = usePlayerState();
  const soloist = useSoloist();
  const offerBuiltInPlayer = canOfferBuiltInPlayer(soloist.status) && Boolean(onOpenPlayerSettings);
  const [isPresenting, setIsPresenting] = useState(false);
  const [areSettingsOpen, setAreSettingsOpen] = useState(false);
  const { state } = party;
  const devices = useMemo(
    () => player.devices.map((device) => ({ id: device.id, name: device.name })),
    [player.devices],
  );

  if (party.loading && !state) {
    return (
      <div className="flex min-h-[360px] w-full items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--ink-muted)]" />
      </div>
    );
  }

  // A Jam uses the same room, and has its own page.
  const room = state?.active && !state.is_jam ? state : null;
  const isOn = room !== null || (party.pendingAction === 'start' && !state?.is_jam);
  // Until the relay has answered there is no telling which link is right, and a wrong QR code would
  // be scanned at once.
  const share =
    room?.code && room.relay.state !== 'connecting'
      ? partyLink({ ...room, code: room.code }, bsideOrigin())
      : null;
  const name = state?.settings.room_name || defaultRoomName(state?.host_name);

  return (
    <div className="w-full pb-16">
      <section className="relative px-6 pt-6 sm:flex sm:items-center sm:gap-8 sm:pt-12 lg:px-8 xl:gap-12">
        <PartyStage
          isOn={isOn}
          url={share?.url ?? null}
          onPresent={() => setIsPresenting(true)}
          className="w-full max-w-[480px] sm:w-[46%] 2xl:max-w-[560px]"
        />
        <div className="mt-6 min-w-0 flex-1 sm:mt-0">
          {isOn ? (
            <RoomHero
              party={party}
              onExit={onExit}
              room={room}
              name={name}
              url={share?.url ?? null}
              onPresent={() => setIsPresenting(true)}
              onOpenSettings={() => setAreSettingsOpen(true)}
            />
          ) : (
            <StartHero
              party={party}
              onOpenSettings={state ? () => setAreSettingsOpen(true) : undefined}
            />
          )}
        </div>
      </section>

      {room && (
        <>
          <PartyNotices
            error={party.error}
            onDismissError={party.clearError}
            relay={room.relay}
            needsDevice={!player.loading && !player.activeDevice && !room.settings.device_id}
            needsOwnAddress={
              share !== null && room.settings.guests_via === 'own_address' && !room.own_address
            }
            problem={share?.via === 'local' ? localProblem(room.network, share.reach) : null}
            onOpenLinks={onOpenLinks}
            onOpenPlayerSettings={offerBuiltInPlayer ? onOpenPlayerSettings : undefined}
          />
          <div className="mt-10 grid grid-cols-1 gap-x-12 gap-y-9 px-6 md:grid-cols-[minmax(0,1fr)_220px] lg:mt-12 lg:px-8 xl:grid-cols-[minmax(0,1fr)_300px] xl:gap-x-[72px]">
            <PartyQueue
              requests={room.requests}
              onRemove={(id) => void party.dismissRequest(id)}
            />
            <PartyGuests
              guests={room.guests}
              disabled={party.pendingAction !== null}
              onBlock={(id) => void party.blockGuest(id)}
              onUnblock={(id) => void party.unblockGuest(id)}
            />
          </div>
        </>
      )}

      {state && (
        <PartySettingsDialog
          open={areSettingsOpen}
          onOpenChange={setAreSettingsOpen}
          party={party}
          state={state}
          devices={devices}
          defaultRoomName={defaultRoomName(state.host_name)}
          onOpenLinks={onOpenLinks}
        />
      )}
      {room && share && (
        <BigScreen
          open={isPresenting}
          onClose={() => setIsPresenting(false)}
          url={share.url}
          name={name}
          room={room}
        />
      )}
    </div>
  );
}

const TITLE =
  'font-display text-[36px] leading-[1.18] font-bold tracking-[-0.04em] text-white xl:text-[50px]';

function StartHero({
  party,
  onOpenSettings,
}: {
  party: UsePartyHostResult;
  onOpenSettings?: () => void;
}) {
  const isInJam = party.state?.active === true;
  return (
    <>
      <h1 className={TITLE}>Party</h1>
      <p className="mt-2 max-w-[30rem] text-[16px] leading-relaxed text-[var(--ink-secondary)] xl:text-[17px]">
        {isInJam
          ? 'You have a Jam on. End it first, then you can start a party.'
          : 'Guests scan a QR code with their phones and add songs to your queue, without Spotify or an app.'}
      </p>
      <div className="mt-7 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void party.start()}
          disabled={isInJam || party.pendingAction !== null}
          className={ROOM_ACCENT_BUTTON}
        >
          Start a party
        </button>
        {onOpenSettings && !isInJam && (
          <button type="button" onClick={onOpenSettings} className={ROOM_QUIET_BUTTON}>
            Room settings
          </button>
        )}
      </div>
      {party.error && (
        <div className="mt-5">
          <PartyError error={party.error} onDismiss={party.clearError} />
        </div>
      )}
    </>
  );
}

function RoomHero({
  party,
  onExit,
  room,
  name,
  url,
  onPresent,
  onOpenSettings,
}: {
  party: UsePartyHostResult;
  onExit: () => void;
  /** `null` until the party has started. */
  room: PartyHostState | null;
  name: string;
  url: string | null;
  onPresent: () => void;
  onOpenSettings: () => void;
}) {
  const isPaused = room?.status === 'paused';
  const isBusy = party.pendingAction !== null;
  return (
    <>
      <h1 className={cn(TITLE, 'line-clamp-2 break-words sm:pr-10 2xl:pr-0')}>{name}</h1>
      <p className="mt-1.5 text-[16px] text-[var(--ink-secondary)] xl:mt-2 xl:text-[17px]">
        {isPaused && (
          <span className="mr-3 font-semibold text-[var(--warning)]">Requests are paused</span>
        )}
        <span className="inline-block">{whoIsThere(room?.stats)}</span>
      </p>

      <div className="mt-2 flex min-h-11 items-center xl:mt-3">
        {url ? (
          <CopyLink url={url} />
        ) : (
          <p role="status" className="text-[16px] text-[var(--ink-secondary)]">
            Making a link…
          </p>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-1 gap-y-2 sm:gap-x-2 xl:mt-5">
        <button
          type="button"
          onClick={onPresent}
          disabled={!url}
          className={cn(ROOM_ACCENT_BUTTON, 'mr-1 sm:mr-0')}
        >
          <Maximize2 aria-hidden="true" className="h-[17px] w-[17px]" />
          {/* On a phone, its own screen is the one guests look at. */}
          <span className="md:hidden">Full screen</span>
          <span className="max-md:hidden">Show on the big screen</span>
        </button>
        <button
          type="button"
          disabled={isBusy || !room}
          onClick={() => void (isPaused ? party.resume() : party.pause())}
          aria-label={isPaused ? 'Resume requests' : 'Pause requests'}
          title={isPaused ? undefined : 'Guests can’t add songs until you resume'}
          className={isPaused ? ROOM_BUTTON : ROOM_QUIET_BUTTON}
        >
          {isPaused ? 'Resume' : 'Pause'}
        </button>
        {room && (
          <RoomMenu
            label="More about the party"
            className="max-sm:ml-auto sm:absolute sm:top-6 sm:right-5 lg:right-6"
          >
            <RoomMenuItem icon={<SlidersHorizontal />} onSelect={onOpenSettings}>
              Room settings
            </RoomMenuItem>
            <RoomMenuItem
              icon={<ExternalLink />}
              onSelect={() =>
                window.open(
                  `/party/${encodeURIComponent(room.code ?? '')}`,
                  '_blank',
                  'noopener,noreferrer',
                )
              }
            >
              Open guest page
            </RoomMenuItem>
            <RoomMenuSeparator />
            <RoomMenuItem
              icon={<Power />}
              isDangerous
              disabled={isBusy}
              onSelect={async () => {
                const next = await party.stop();
                if (next && !next.active) onExit();
              }}
            >
              End party
            </RoomMenuItem>
          </RoomMenu>
        )}
      </div>
    </>
  );
}

function whoIsThere(stats: PartyStats | undefined): string {
  const count = (many: number, thing: string) => `${many} ${thing}${many === 1 ? '' : 's'}`;
  const guests = stats?.active_guests ? count(stats.active_guests, 'guest') : 'No guests yet';
  return stats?.pending_queued
    ? `${guests}, ${count(stats.pending_queued, 'song')} waiting`
    : guests;
}

function CopyLink({ url }: { url: string }) {
  const [isCopied, setIsCopied] = useState(false);
  const copy = async () => {
    // If the browser does not allow it, the link is still on screen.
    if (!(await copyText(url))) return;
    setIsCopied(true);
    window.setTimeout(() => setIsCopied(false), 1_600);
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      title="Copy the link"
      className="tactile-press group/link flex min-h-11 max-w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[8px] text-left text-[16px] text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
    >
      <span className="sr-only">Copy the link</span>
      <span className="truncate">{url.replace(/^https?:\/\//, '')}</span>
      <span
        role="status"
        className="inline-flex shrink-0 items-center gap-1.5 text-[14px] text-[var(--ink-secondary)] group-hover/link:text-white"
      >
        {isCopied ? (
          <>
            <Check aria-hidden="true" className="h-[18px] w-[18px]" />
            Copied
          </>
        ) : (
          <Link2 aria-hidden="true" className="h-[18px] w-[18px]" />
        )}
      </span>
    </button>
  );
}

function BigScreen({
  open,
  onClose,
  url,
  name,
  room,
}: {
  open: boolean;
  onClose: () => void;
  url: string;
  name: string;
  room: PartyHostState;
}) {
  const { track, isPlaying } = usePlayerState();
  const palette = useCoverAccent(track?.cover_url, track?.uri || 'party-queue');
  const newest = room.requests.reduce<PartyQueueEntry | null>(
    (latest, entry) => (latest && latest.queued_at_ms >= entry.queued_at_ms ? latest : entry),
    null,
  );
  return (
    <PartyPresent
      open={open}
      onClose={onClose}
      url={url}
      roomName={name}
      palette={palette}
      isPlaying={isPlaying}
      isPaused={room.status === 'paused'}
      latest={newest && { guestName: newest.guest_name, trackName: newest.track_name }}
      track={
        track && { name: track.name, artists: track.all_artists, coverUrl: track.cover_url }
      }
    />
  );
}
