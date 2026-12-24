import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Maximize2,
  Pause,
  Play,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { CoverArt } from '@/components/CoverArt';
import { PixelEq } from '@/components/PixelEq';
import { QrCode } from '@/components/QrCode';
import { RollingNumber } from '@/components/RollingNumber';
import { UserAvatar } from '@/components/UserAvatar';
import { localProblem } from '@/components/party/LocalProblem';
import { PartyPresent } from '@/components/party/PartyPresent';
import { PartyRoomSettings, type PartyRuleValues } from '@/components/party/PartyRoomSettings';
import { PartySettingsDialog } from '@/components/party/PartySettingsDialog';
import { SettingsNotice } from '@/components/settings/primitives';
import { AmbientArtGlow, StaggerItem } from '@/components/ui/motion';
import { usePlayerState } from '@/headless';
import type { UsePartyHostResult } from '@/hooks/usePartyHost';
import { copyText } from '@/lib/clipboard';
import { useCoverAccent, type AccentPalette } from '@/lib/extractColor';
import { partyLink } from '@/lib/partyApi';
import { bsideOrigin } from '@/lib/server';
import { cn, formatDuration } from '@/lib/utils';
import type {
  PartyGuestInfo,
  PartyHostState,
  PartyQueueEntry,
  PartyRelayStatus,
} from '@/types/party';

export interface PartyTabProps {
  party: UsePartyHostResult;
  /** To where the addresses of the relay and of this bside are entered. */
  onOpenLinks: () => void;
}

const DEFAULT_RULES: PartyRuleValues = {
  max_tracks_per_guest: 3,
  cooldown_secs: 15,
  allow_duplicates: false,
  require_name: false,
};

/* Hero buttons sit on the cover-colored wash, so they use solid surfaces, not translucent fills. */
const heroButton =
  'tactile-press inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-[9px] px-3.5 text-[13px] font-medium whitespace-nowrap select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35 disabled:pointer-events-none disabled:opacity-45';
const heroButtonDefault = cn(
  heroButton,
  'bg-[var(--surface-raised)] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong),inset_0_1px_0_rgba(255,255,255,0.05)] hover:bg-[var(--surface-raised-hover)]',
);

function defaultRoomName(hostName: string | null | undefined): string {
  return hostName ? `${hostName}'s party` : 'Party queue';
}

export function PartyTab({ party, onOpenLinks }: PartyTabProps) {
  const player = usePlayerState();
  const state = party.state;
  const palette = useCoverAccent(player.track?.cover_url, player.track?.uri || 'party-queue');

  if (party.loading && !state) {
    return (
      <div className="flex min-h-[360px] w-full items-center justify-center px-6 py-16">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--ink-muted)]" />
      </div>
    );
  }

  if (!state?.active) {
    return <PartySetup party={party} state={state} palette={palette} onOpenLinks={onOpenLinks} />;
  }

  return <PartyRoom party={party} state={state} palette={palette} onOpenLinks={onOpenLinks} />;
}

/* ------------------------------------------------------------------------------------------ */
/* Before the party                                                                            */
/* ------------------------------------------------------------------------------------------ */

function PartySetup({
  party,
  state,
  palette,
  onOpenLinks,
}: PartyTabProps & {
  state: PartyHostState | null;
  palette: AccentPalette;
}) {
  const player = usePlayerState();
  const [rules, setRules] = useState<PartyRuleValues>(() =>
    state ? pickRules(state.settings) : DEFAULT_RULES,
  );
  const [roomName, setRoomName] = useState(state?.settings.room_name ?? '');

  const start = useCallback(() => {
    void party.start({
      ...rules,
      room_name: roomName.trim(),
      device_id: player.activeDevice?.id,
    });
  }, [party, rules, roomName, player.activeDevice?.id]);

  const starting = party.pendingAction === 'start';

  return (
    <div className="w-full pb-16">
      <section className="relative overflow-hidden border-b border-white/[0.075]">
        <AmbientArtGlow palette={palette} intensity="vivid" />
        <div className="relative z-10 px-6 pt-10 pb-9 lg:px-8 lg:pt-14 lg:pb-11">
          <h1 className="font-display text-[34px] leading-[1.05] font-bold tracking-[-0.04em] text-white sm:text-[44px]">
            Party queue
          </h1>
          <p className="mt-3 max-w-[34rem] text-[15px] leading-relaxed text-white/80">
            Guests scan a QR code and add songs to your Spotify queue from their phones. They
            don&rsquo;t need Spotify or an app.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3">
            <button
              type="button"
              onClick={start}
              disabled={party.pendingAction !== null}
              style={{ backgroundColor: palette.accent, color: 'var(--ink-on-accent)' }}
              className={cn(heroButton, 'h-10 px-5 text-[14px] font-semibold hover:brightness-110')}
            >
              {starting && <Loader2 className="h-4 w-4 animate-spin" />}
              Start the party
            </button>
            {!player.activeDevice && (
              <span className="text-[13px] text-white/70">
                Open Spotify on one of your devices first, so songs have somewhere to play.
              </span>
            )}
          </div>
        </div>
      </section>

      <div className="w-full px-6 pt-8 lg:px-8">
        {party.error && (
          <div className="mb-6 max-w-[44rem]">
            <ErrorNotice message={party.error.message} onDismiss={party.clearError} />
          </div>
        )}
        <div className="mb-5">
          <h2 className="text-[15px] font-semibold text-white">Room settings</h2>
          <p className="mt-0.5 text-[13px] text-[var(--ink-body)]">
            You can change all of these while the party runs.
          </p>
        </div>
        <div className="max-w-[72rem]">
          <PartyRoomSettings
            layout="columns"
            rules={rules}
            onRulesChange={(patch) => setRules((prev) => ({ ...prev, ...patch }))}
            roomName={roomName}
            onRoomNameChange={setRoomName}
            roomNamePlaceholder={defaultRoomName(state?.host_name)}
            guestsVia={state?.settings.guests_via ?? 'relay'}
            // Kept for the next parties too, so it is saved right away.
            onGuestsViaChange={(guests_via) => void party.updateSettings({ guests_via })}
            relay={state?.relay}
            ownAddress={state?.own_address ?? null}
            network={state?.network}
            onOpenLinks={onOpenLinks}
          />
        </div>
      </div>
    </div>
  );
}

function pickRules(settings: PartyRuleValues): PartyRuleValues {
  return {
    max_tracks_per_guest: settings.max_tracks_per_guest,
    cooldown_secs: settings.cooldown_secs,
    allow_duplicates: settings.allow_duplicates,
    require_name: settings.require_name,
  };
}

/* ------------------------------------------------------------------------------------------ */
/* During the party                                                                            */
/* ------------------------------------------------------------------------------------------ */

const STATUS_ORDER: Record<PartyQueueEntry['status'], number> = {
  playing: 0,
  pending: 1,
  played: 2,
  dismissed: 3,
};

function PartyRoom({
  party,
  state,
  palette,
  onOpenLinks,
}: PartyTabProps & {
  state: PartyHostState;
  palette: AccentPalette;
}) {
  const player = usePlayerState();
  const [presenting, setPresenting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const isPaused = state.status === 'paused';
  const busy = party.pendingAction !== null;
  const roomName = state.settings.room_name || defaultRoomName(state.host_name);

  // Until the relay has answered there is no telling which link is right, and a wrong QR code would
  // be scanned at once.
  const isConnecting = state.relay.state === 'connecting';
  const share =
    state.code && !isConnecting
      ? partyLink({ ...state, code: state.code }, bsideOrigin())
      : null;
  const problem = share?.via === 'local' ? localProblem(state.network, share.reach) : null;

  const copyLink = async (url: string) => {
    // If the browser does not allow it, the link is still on screen.
    if (!(await copyText(url))) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  // Playing first, then the queue in the order Spotify will play it, then what already played.
  const requests = useMemo(
    () =>
      state.requests
        .filter((r) => r.status !== 'dismissed')
        .sort((a, b) => {
          const byStatus = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
          if (byStatus !== 0) return byStatus;
          return a.status === 'played'
            ? b.queued_at_ms - a.queued_at_ms
            : a.queued_at_ms - b.queued_at_ms;
        }),
    [state.requests],
  );

  const latest = useMemo(() => {
    const newest = state.requests.reduce<PartyQueueEntry | null>(
      (acc, r) => (!acc || r.queued_at_ms > acc.queued_at_ms ? r : acc),
      null,
    );
    return newest ? { guestName: newest.guest_name, trackName: newest.track_name } : null;
  }, [state.requests]);

  const devices = useMemo(
    () => player.devices.map((d) => ({ id: d.id, name: d.name })),
    [player.devices],
  );

  const waiting = state.stats.pending_queued;

  return (
    <div className="w-full pb-16">
      <section className="relative overflow-hidden border-b border-white/[0.075]">
        <AmbientArtGlow palette={palette} intensity="vivid" />
        <div className="relative z-10 flex flex-col gap-7 px-6 pt-8 pb-8 sm:flex-row sm:items-center lg:gap-9 lg:px-8 lg:pt-10 lg:pb-10">
          {!share && (
            <div className="flex h-[152px] w-[152px] shrink-0 items-center justify-center self-start rounded-[14px] bg-[#09090b]/70 shadow-[inset_0_0_0_1px_var(--hairline-strong)] sm:self-center">
              <Loader2 className="h-6 w-6 animate-spin text-white/70" aria-hidden="true" />
            </div>
          )}
          {share && (
            <button
              type="button"
              onClick={() => setPresenting(true)}
              aria-label="Show the QR code full screen"
              className="group relative shrink-0 cursor-pointer self-start rounded-[14px] shadow-[0_24px_60px_-18px_rgba(0,0,0,0.85)] transition-transform duration-200 ease-[var(--motion-ease)] hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:ring-offset-4 focus-visible:ring-offset-transparent sm:self-center"
            >
              <QrCode value={share.url} size={152} />
              <span className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center justify-center gap-1.5 rounded-[8px] bg-[#09090b]/90 py-1.5 text-[12px] font-medium text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
                <Maximize2 className="h-3 w-3" />
                Full screen
              </span>
            </button>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-white/75">
              {isPaused ? (
                <span className="font-semibold text-[var(--warning)]">Requests paused</span>
              ) : (
                <span
                  className="inline-flex items-center gap-1.5 font-semibold"
                  style={{ color: palette.accent }}
                >
                  <PixelEq active={player.isPlaying} color={palette.accent} className="h-2.5" />
                  Taking requests
                </span>
              )}
              <span aria-hidden="true" className="text-white/30">
                ·
              </span>
              <span>
                <RollingNumber value={state.stats.active_guests} />{' '}
                {state.stats.active_guests === 1 ? 'guest' : 'guests'}
              </span>
              <span aria-hidden="true" className="text-white/30">
                ·
              </span>
              <span>
                <RollingNumber value={waiting} /> {waiting === 1 ? 'song' : 'songs'} waiting
              </span>
            </div>

            <h1 className="mt-2 truncate font-display text-[32px] leading-[1.08] font-bold tracking-[-0.04em] text-white sm:text-[40px]">
              {roomName}
            </h1>

            {share && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void copyLink(share.url)}
                  className="tactile-press group inline-flex h-9 max-w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[9px] bg-[#09090b]/70 pr-2.5 pl-3 text-left shadow-[inset_0_0_0_1px_var(--hairline-strong)] transition-colors hover:bg-[#09090b]/85"
                  title="Copy the guest link"
                >
                  <span className="truncate font-mono text-[12.5px] text-white/90">
                    {share.url.replace(/^https?:\/\//, '')}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[var(--ink-secondary)] group-hover:text-white">
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[var(--accent-sage)]" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy
                      </>
                    )}
                  </span>
                </button>
                <a
                  href={`/party/${encodeURIComponent(state.code ?? '')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="tactile-press inline-flex h-9 items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-medium text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white"
                >
                  Open guest page
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            )}

            {!share && (
              <p role="status" className="mt-4 flex h-9 items-center text-[13px] text-white/75">
                Making a link that opens from any network…
              </p>
            )}

            <RelayNotice relay={state.relay} />

            {share && state.settings.guests_via === 'own_address' && !state.own_address && (
              <p className="mt-3 max-w-[40rem] text-[13px] leading-relaxed text-white/85">
                <span className="font-semibold text-[var(--warning)]">
                  Your own address is not entered yet,
                </span>{' '}
                so this is the local link.{' '}
                <button
                  type="button"
                  onClick={onOpenLinks}
                  className="cursor-pointer font-medium text-white underline underline-offset-4"
                >
                  Enter it
                </button>
              </p>
            )}
            {problem && (
              <p className="mt-3 max-w-[40rem] text-[13px] leading-relaxed text-white/85">
                {problem}
              </p>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setPresenting(true)}
                disabled={!share}
                style={{ backgroundColor: palette.accent, color: 'var(--ink-on-accent)' }}
                className={cn(heroButton, 'font-semibold hover:brightness-110')}
              >
                <Maximize2 className="h-3.5 w-3.5" />
                Show QR code
              </button>
              {isPaused ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void party.resume()}
                  className={heroButtonDefault}
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Resume requests
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void party.pause()}
                  className={heroButtonDefault}
                >
                  <Pause className="h-3.5 w-3.5" />
                  Pause requests
                </button>
              )}
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className={heroButtonDefault}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Room settings
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void party.stop()}
                className={cn(
                  heroButton,
                  'text-white/65 hover:bg-[var(--danger-soft)] hover:text-[#ff8f94]',
                )}
              >
                {party.pendingAction === 'stop' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                End party
              </button>
            </div>
          </div>
        </div>
      </section>

      {party.error && (
        <div className="max-w-[44rem] px-6 pt-6 lg:px-8">
          <ErrorNotice message={party.error.message} onDismiss={party.clearError} />
        </div>
      )}

      <div className="grid w-full grid-cols-1 gap-10 px-6 pt-8 lg:px-8 xl:grid-cols-12 xl:gap-12">
        <section className="xl:col-span-8" aria-labelledby="party-requests-heading">
          <SectionHeading
            id="party-requests-heading"
            title="Requests"
            detail={requests.length > 0 ? `${requests.length} tonight` : undefined}
          />
          {requests.length === 0 ? (
            <EmptyLine>
              Songs guests add show up here and go straight into your Spotify queue.
            </EmptyLine>
          ) : (
            <div className="border-t border-white/[0.075]">
              {requests.map((entry, index) => (
                <StaggerItem key={entry.id} index={index}>
                  <RequestRow
                    entry={entry}
                    accent={palette.accent}
                    onDismiss={() => void party.dismissRequest(entry.id)}
                  />
                </StaggerItem>
              ))}
            </div>
          )}
        </section>

        <aside className="grid grid-cols-1 content-start gap-10 md:grid-cols-2 xl:col-span-4 xl:grid-cols-1">
          <section aria-labelledby="party-guests-heading">
            <SectionHeading
              id="party-guests-heading"
              title="Guests"
              detail={state.guests.length > 0 ? String(state.guests.length) : undefined}
            />
            {state.guests.length === 0 ? (
              <EmptyLine>Nobody has joined yet. Guests show up as soon as they open the link.</EmptyLine>
            ) : (
              <ul className="border-t border-white/[0.075]">
                {state.guests.map((guest) => (
                  <GuestRow
                    key={guest.id}
                    guest={guest}
                    limit={state.settings.max_tracks_per_guest}
                    disabled={busy}
                    onBlock={() => void party.blockGuest(guest.id)}
                    onUnblock={() => void party.unblockGuest(guest.id)}
                  />
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="party-rules-heading">
            <SectionHeading
              id="party-rules-heading"
              title="Rules"
              action={
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="tactile-press cursor-pointer rounded-[6px] px-1.5 py-0.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white"
                >
                  Change
                </button>
              }
            />
            <dl className="divide-y divide-white/[0.06] border-y border-white/[0.075] text-[13px]">
              <RuleLine
                label="Songs per guest"
                value={String(state.settings.max_tracks_per_guest)}
              />
              <RuleLine
                label="Wait between requests"
                value={formatCooldown(state.settings.cooldown_secs)}
              />
              <RuleLine label="Repeats" value={state.settings.allow_duplicates ? 'Allowed' : 'Off'} />
              <RuleLine label="Names" value={state.settings.require_name ? 'Required' : 'Optional'} />
            </dl>
          </section>
        </aside>
      </div>

      <PartySettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        party={party}
        state={state}
        devices={devices}
        defaultRoomName={defaultRoomName(state.host_name)}
        onOpenLinks={onOpenLinks}
      />

      {share && (
        <PartyPresent
          open={presenting}
          onClose={() => setPresenting(false)}
          url={share.url}
          roomName={roomName}
          palette={palette}
          isPlaying={player.isPlaying}
          isPaused={isPaused}
          latest={latest}
          track={
            player.track
              ? {
                  name: player.track.name,
                  artists: player.track.all_artists,
                  coverUrl: player.track.cover_url,
                }
              : null
          }
        />
      )}
    </div>
  );
}

function formatCooldown(secs: number): string {
  if (secs <= 0) return 'None';
  if (secs < 60) return `${secs}s`;
  return secs % 60 === 0 ? `${secs / 60} min` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

/* ------------------------------------------------------------------------------------------ */
/* Pieces                                                                                      */
/* ------------------------------------------------------------------------------------------ */

function RelayNotice({ relay }: { relay: PartyRelayStatus }) {
  const isReconnecting = relay.state === 'reconnecting';
  if (!isReconnecting && relay.state !== 'unavailable') return null;
  return (
    <p role="status" className="mt-3 max-w-[40rem] text-[12.5px] leading-relaxed text-white/85">
      <span className="font-semibold text-[var(--warning)]">
        {isReconnecting ? 'Guests can’t reach the party right now.' : 'No link for other networks yet.'}
      </span>{' '}
      {relay.message}{' '}
      {isReconnecting
        ? 'bside is reconnecting, and the link and QR code stay the same.'
        : 'bside keeps trying. Until then, this is the local link.'}
    </p>
  );
}

function SectionHeading({
  id,
  title,
  detail,
  action,
}: {
  id: string;
  title: string;
  detail?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-3">
      <h2 id={id} className="text-[15px] font-semibold text-white">
        {title}
      </h2>
      {action ?? (detail && <span className="text-[12.5px] text-[var(--ink-muted)]">{detail}</span>)}
    </div>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return (
    <p className="border-y border-white/[0.075] py-6 text-[13px] leading-relaxed text-[var(--ink-muted)]">
      {children}
    </p>
  );
}

function RuleLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <dt className="text-[var(--ink-secondary)]">{label}</dt>
      <dd className="font-medium text-white">{value}</dd>
    </div>
  );
}

function ErrorNotice({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <SettingsNotice
      tone="danger"
      action={
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss error"
          className="tactile-press inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] text-[#ffb1b4] hover:bg-white/[0.08] hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      }
    >
      {message}
    </SettingsNotice>
  );
}

function RequestRow({
  entry,
  accent,
  onDismiss,
}: {
  entry: PartyQueueEntry;
  accent: string;
  onDismiss: () => void;
}) {
  const playing = entry.status === 'playing';
  const played = entry.status === 'played';
  return (
    <div
      className={cn(
        'group flex items-center gap-3.5 border-b border-white/[0.06] py-2.5 transition-opacity',
        played && 'opacity-50',
      )}
    >
      <CoverArt src={entry.cover_url} alt={entry.track_name} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span
            className="truncate text-[14px] font-medium text-white"
            style={playing ? { color: accent } : undefined}
          >
            {entry.track_name}
          </span>
          {playing && <PixelEq active color={accent} className="h-2.5 shrink-0" />}
        </div>
        <div className="truncate text-[13px] text-[var(--ink-secondary)]">
          {entry.artist_name}
          <span className="text-[var(--ink-muted)] lg:hidden"> · {entry.guest_name}</span>
        </div>
      </div>

      <div className="hidden w-40 min-w-0 items-center gap-2 lg:flex">
        <UserAvatar name={entry.guest_name} size="sm" />
        <span className="truncate text-[13px] text-white/85">{entry.guest_name}</span>
      </div>

      <span className="hidden w-12 text-right font-mono text-[12px] text-[var(--ink-muted)] lg:inline">
        {entry.duration_ms ? formatDuration(entry.duration_ms) : ''}
      </span>

      <div className="relative flex h-7 w-[88px] shrink-0 items-center justify-end">
        {entry.status === 'pending' ? (
          <>
            <span className="text-[12.5px] text-[var(--ink-secondary)] transition-opacity group-focus-within:opacity-0 group-hover:opacity-0">
              Queued
            </span>
            <button
              type="button"
              onClick={onDismiss}
              aria-label={`Remove ${entry.track_name} from the list`}
              title="Remove from the list. The guest gets their slot back."
              className="tactile-press absolute inset-y-0 right-0 inline-flex cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[12.5px] font-medium text-[var(--ink-secondary)] opacity-0 transition-opacity group-hover:opacity-100 hover:bg-white/[0.08] hover:text-white focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
            >
              <X className="h-3.5 w-3.5" />
              Remove
            </button>
          </>
        ) : (
          <span
            className={cn('text-[12.5px]', playing ? 'font-semibold' : 'text-[var(--ink-muted)]')}
            style={playing ? { color: accent } : undefined}
          >
            {playing ? 'Playing' : 'Played'}
          </span>
        )}
      </div>
    </div>
  );
}

function GuestRow({
  guest,
  limit,
  disabled,
  onBlock,
  onUnblock,
}: {
  guest: PartyGuestInfo;
  limit: number;
  disabled: boolean;
  onBlock: () => void;
  onUnblock: () => void;
}) {
  const detail = guest.blocked
    ? 'Blocked'
    : guest.queued_total === 0
      ? 'No songs yet'
      : `${guest.active_queued} of ${limit} waiting · ${guest.queued_total} added`;

  return (
    <li className="group flex items-center gap-3 border-b border-white/[0.06] py-2.5">
      <UserAvatar name={guest.name} size="md" className={cn(guest.blocked && 'opacity-40')} />
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'truncate text-[14px] font-medium',
            guest.blocked ? 'text-[var(--ink-muted)]' : 'text-white',
          )}
        >
          {guest.name}
        </div>
        <div
          className={cn(
            'truncate text-[12.5px]',
            guest.blocked ? 'text-[#ff8f94]' : 'text-[var(--ink-muted)]',
          )}
        >
          {detail}
        </div>
      </div>
      {guest.blocked ? (
        <button
          type="button"
          disabled={disabled}
          onClick={onUnblock}
          className="tactile-press inline-flex h-7 cursor-pointer items-center rounded-[7px] px-2.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-white/[0.08] hover:text-white disabled:opacity-45"
        >
          Unblock
        </button>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={onBlock}
          title="Stop this guest from adding songs"
          className="tactile-press inline-flex h-7 cursor-pointer items-center rounded-[7px] px-2.5 text-[12.5px] font-medium text-[var(--ink-muted)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-[var(--danger-soft)] hover:text-[#ff8f94] focus-visible:opacity-100 disabled:opacity-45 [@media(hover:none)]:opacity-100"
        >
          Block
        </button>
      )}
    </li>
  );
}
