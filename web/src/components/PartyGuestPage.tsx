import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { MotionConfig, motion, useReducedMotion } from 'motion/react';
import { Users } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { CoverArt } from '@/components/CoverArt';
import { JamLabel } from '@/components/jam/JamLabel';
import { ListenToo } from '@/components/jam/ListenToo';
import { GuestLyrics } from '@/components/party/GuestLyrics';
import { GuestActions } from '@/components/party/GuestActions';
import { GuestAvatar } from '@/components/party/GuestAvatar';
import { GuestFooter } from '@/components/party/GuestFooter';
import { GuestProgress, GuestTransport } from '@/components/party/GuestPlayer';
import { GuestGreeting, GuestWelcome } from '@/components/party/GuestWelcome';
import { GuestRowPlaceholders, GuestTrackRow } from '@/components/party/GuestTrackRow';
import { PixelEq } from '@/components/PixelEq';
import { StageRecord } from '@/components/settings/StageRecord';
import { EASE_SMOOTH_OUT } from '@/components/ui/motion';
import { useGuestControl } from '@/hooks/useGuestControl';
import { useCoverAccent } from '@/lib/extractColor';
import type { PartyGuestApi } from '@/lib/partyGuest';
import { cn } from '@/lib/utils';
import type { PartyGuestRequest, PartyGuestRoom } from '@/types/party';

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export interface PartyGuestPageProps {
  /** The way to the party. */
  api: PartyGuestApi;
  /** In a Jam, back to the way into somebody's own bside. Missing where there cannot be one. */
  onListen?: () => void;
  /** They have seen from outside that this is a Jam. */
  wasJam?: boolean;
}

export function PartyGuestPage(props: PartyGuestPageProps) {
  return (
    <MotionConfig reducedMotion="user">
      <PartyGuestPageInner {...props} />
    </MotionConfig>
  );
}

function PartyGuestPageInner({ api, onListen, wasJam = false }: PartyGuestPageProps) {
  const reduceMotion = useReducedMotion();
  const [selectedList, setSelectedList] = useState<'Up next' | 'Your songs'>('Up next');
  const [room, setRoom] = useState<PartyGuestRoom | null>(null);
  /** Why the party cannot be reached, while the page tries again. */
  const [awayReason, setAwayReason] = useState<string | null>(null);
  const [isClosed, setIsClosed] = useState(false);
  /** What the link leads to. Null until somebody has said so. */
  const [kind, setKind] = useState<'party' | 'jam' | null>(wasJam ? 'jam' : null);
  const [attempt, setAttempt] = useState(0);

  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [guestName, setGuestName] = useState(() => api.savedName());
  /** The name that is being greeted, for a moment after somebody has joined. */
  const [greeting, setGreeting] = useState<string | null>(null);

  useEffect(() => {
    document.title = room ? `${room.room_name} — bside` : 'bside';
  }, [room]);

  useEffect(
    () =>
      api.watch({
        onRoom: (next) => {
          setRoom(next);
          setKind(next.jam ? 'jam' : 'party');
          setAwayReason(null);
          setCooldownLeft(next.you?.cooldown_remaining_secs ?? 0);
        },
        onAway: setAwayReason,
        onClosed: () => {
          setIsClosed(true);
          setSelectedList('Up next');
          setRoom(null);
          setAwayReason(null);
        },
      }),
    [api, attempt],
  );

  const { player, control } = useGuestControl(api, room, awayReason !== null);
  const isPlaying = Boolean(player?.is_playing && !player.is_paused && !player.is_buffering);

  // Live 1s countdown for guest cooldown
  const coolingDown = cooldownLeft > 0;
  useEffect(() => {
    if (!coolingDown) return;
    const id = window.setInterval(() => {
      setCooldownLeft((prev) => Math.max(0, prev - 1));
    }, 1_000);
    return () => window.clearInterval(id);
  }, [coolingDown]);

  const track = player?.track ?? null;
  const palette = useCoverAccent(track?.cover_url, track?.uri || 'party-queue');

  const durationMs = player?.duration_ms || track?.duration_ms || 0;

  // Where each song sits in the host's Spotify queue, and who asked for it.
  const queueIndexByUri = useMemo(() => {
    const map = new Map<string, number>();
    room?.player.queue_next.forEach((item, idx) => {
      if (!map.has(item.uri)) map.set(item.uri, idx);
    });
    return map;
  }, [room?.player.queue_next]);

  const pickerByUri = useMemo(() => {
    const map = new Map<string, PartyGuestRequest>();
    for (const req of room?.requests ?? []) {
      if (req.status === 'pending' && !map.has(req.track_uri)) map.set(req.track_uri, req);
    }
    return map;
  }, [room?.requests]);

  const mySongs = useMemo(() => {
    const order = { playing: 0, pending: 1, played: 2, dismissed: 3 } as const;
    return (room?.requests ?? [])
      .filter((r) => r.is_mine && r.status !== 'dismissed')
      .sort((a, b) => {
        const byStatus = order[a.status] - order[b.status];
        if (byStatus !== 0) return byStatus;
        if (a.status === 'pending') {
          const ai = queueIndexByUri.get(a.track_uri) ?? Number.MAX_SAFE_INTEGER;
          const bi = queueIndexByUri.get(b.track_uri) ?? Number.MAX_SAFE_INTEGER;
          if (ai !== bi) return ai - bi;
        }
        return b.queued_at_ms - a.queued_at_ms;
      });
  }, [room?.requests, queueIndexByUri]);

  if (isClosed) {
    return (
      <FullScreenNote title={OVER[kind ?? 'unknown'].title}>
        <p>{OVER[kind ?? 'unknown'].text}</p>
        <button
          type="button"
          onClick={() => {
            setIsClosed(false);
            setAttempt((n) => n + 1);
          }}
          className="tactile-press mt-7 inline-flex h-11 cursor-pointer items-center rounded-[12px] bg-[var(--surface-raised)] px-5 text-[14px] font-medium text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] hover:bg-[var(--surface-raised-hover)]"
        >
          Try again
        </button>
      </FullScreenNote>
    );
  }

  if (!room && awayReason) {
    return (
      <FullScreenNote title="Waiting for the host" animated>
        <p role="status">{awayReason} This page keeps trying, so you can leave it open.</p>
      </FullScreenNote>
    );
  }

  if (!room || !player) return <JoiningPlaceholder />;

  // Nobody is just "Guest": the others see who added a song.
  if (!guestName && !room.you?.blocked) {
    return (
      <GuestWelcome
        roomName={room.room_name}
        isJam={kind === 'jam'}
        coverUrl={track?.cover_url}
        isPlaying={isPlaying}
        awayReason={awayReason}
        onJoin={async (name) => {
          await api.rename(name);
          setGuestName(name);
          setGreeting(name);
        }}
      />
    );
  }

  const mine = selectedList === 'Your songs' && mySongs.length > 0;
  const upNext = room.player.queue_next.slice(0, 12);
  // By song and not by place in line, so that a row stays itself while the queue moves up.
  const seen = new Map<string, number>();

  const songStatus = (req: PartyGuestRequest): { label: string; accent?: boolean } => {
    if (req.status === 'playing') return { label: 'Playing now', accent: true };
    if (req.status === 'played') return { label: 'Played' };
    const idx = queueIndexByUri.get(req.track_uri);
    if (idx === 0) return { label: 'Up next', accent: true };
    if (idx != null) return { label: `${ordinal(idx + 1)} in line` };
    return { label: 'In the queue' };
  };

  return (
    <div className="edge-x edge-b min-h-dvh bg-[var(--bg-canvas)] text-white">
      <div className="mx-auto flex min-h-dvh max-w-xl animate-[bsideFadeIn_240ms_ease-out] flex-col px-5 pt-[max(env(safe-area-inset-top),18px)] pb-10">
        <header className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-2">
            <BrandMark size={24} />
            <h1 className="truncate text-[16px] font-semibold tracking-[-0.02em]">
              {room.room_name}
            </h1>
          </div>
          <span className="flex shrink-0 items-center gap-1.5 text-[14px] text-[var(--ink-secondary)]">
            <Users className="size-4" aria-hidden="true" />
            {room.guest_count}
            <span className="sr-only">{room.guest_count === 1 ? ' guest' : ' guests'}</span>
          </span>
        </header>

        <main className="flex-1">
          <section aria-label="Player" className="py-6 short:py-4">
            <div className="flex flex-col items-center gap-5 short:flex-row">
              {track ? (
                <div className="relative aspect-[1.62] w-[min(74%,32svh,19rem)] shrink-0 short:w-[32%]">
                  <motion.div
                    initial={reduceMotion ? false : { x: '-60%' }}
                    animate={{ x: 0 }}
                    transition={{ duration: 0.8, ease: EASE_SMOOTH_OUT }}
                    className="absolute top-[2.5%] right-0 aspect-square h-[95%]"
                  >
                    <StageRecord
                      label={<JamLabel coverUrl={track.cover_url} isTurning={isPlaying} />}
                      className="h-full"
                    />
                  </motion.div>
                  <CoverArt
                    src={track.cover_url}
                    alt=""
                    size="xl"
                    className="absolute inset-y-0 left-0 aspect-square h-full w-auto rounded-[5px] shadow-[8px_0_24px_rgba(0,0,0,0.55)]"
                  />
                </div>
              ) : (
                <StageRecord
                  label={<JamLabel coverUrl={null} isTurning={false} />}
                  className="w-[min(40%,17svh,9rem)] shrink-0 short:w-[20%]"
                />
              )}
              <div
                key={track?.uri ?? 'nothing'}
                className="animate-fade-up w-full min-w-0 text-center short:flex-1 short:text-left"
              >
                {track && (
                  <div
                    className="mb-1 flex items-center justify-center gap-2 text-[13px] font-medium short:justify-start"
                    style={{ color: isPlaying ? palette.accent : 'var(--ink-secondary)' }}
                  >
                    {isPlaying && <PixelEq color={palette.accent} />}
                    {isPlaying
                      ? 'Now playing'
                      : player.is_buffering && !player.is_paused
                        ? 'Buffering…'
                        : 'Paused'}
                  </div>
                )}
                <h2 className="line-clamp-2 font-display text-[26px] leading-tight font-bold [overflow-wrap:anywhere]">
                  {track?.name ?? 'Nothing playing yet'}
                </h2>
                {track && (
                  <p className="mt-1 truncate text-[16px] text-[var(--ink-secondary)]">
                    {track.all_artists}
                  </p>
                )}
              </div>
              {control.isAllowed && (
                <GuestTransport control={control} size="row" className="hidden short:flex" />
              )}
            </div>
            {track && durationMs > 0 && (
              <GuestProgress
                player={player}
                accent={palette.accent}
                onSeek={control.isAllowed ? control.seek : undefined}
                className={control.isAllowed ? 'mt-1' : 'mt-3'}
              />
            )}
            {control.isAllowed && <GuestTransport control={control} className="short:hidden" />}
            {control.problem && (
              <p role="status" className="mt-2 text-center text-[14px] text-[var(--warning)]">
                {control.problem}
              </p>
            )}
          </section>

          {room.you?.blocked ? (
            <p role="status" className="text-[15px] text-[var(--ink-secondary)]">
              The host turned off requests from you. You can still see what’s playing.
            </p>
          ) : (
            <GuestActions
              api={api}
              room={room}
              accent={palette.accent}
              awayReason={awayReason}
              cooldownLeft={cooldownLeft}
              onCooldown={setCooldownLeft}
              onAdded={() => setSelectedList('Your songs')}
              arriving={greeting !== null}
              lyrics={
                room.supports_lyrics !== false && (
                  <GuestLyrics
                    api={api}
                    player={player}
                    control={control}
                    field={palette.field}
                    awayReason={awayReason}
                  />
                )
              }
            />
          )}
          {room.jam && <ListenToo people={room.jam.people} onListen={onListen} />}

          <section className="mt-4" aria-label="Queue">
            <div className="mb-2 flex items-center gap-5 text-[19px] font-semibold tracking-[-0.025em]">
              {mySongs.length > 0 ? (
                (['Up next', 'Your songs'] as const).map((label) => {
                  const active = selectedList === label;
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedList(label)}
                      className={cn(
                        'h-11 cursor-pointer transition-colors',
                        !active && 'text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]',
                      )}
                    >
                      {label}
                    </button>
                  );
                })
              ) : (
                <h2 className="leading-11">Up next</h2>
              )}
            </div>
            {mine ? (
              mySongs.map((req, place) => {
                const status = songStatus(req);
                return (
                  <GuestTrackRow
                    key={req.id}
                    place={place}
                    muted={req.status === 'played'}
                    coverUrl={req.cover_url}
                    title={req.track_name}
                    subtitle={req.artist_name}
                    action={
                      <span
                        className="max-w-[35%] shrink-0 text-right text-[13px] font-medium text-[var(--ink-secondary)]"
                        style={status.accent ? { color: palette.accent } : undefined}
                      >
                        {status.label}
                      </span>
                    }
                  />
                );
              })
            ) : upNext.length === 0 ? (
              <p className="text-[15px] text-[var(--ink-secondary)]">The queue is empty.</p>
            ) : (
              upNext.map((item, idx) => {
                const picker = pickerByUri.get(item.uri);
                const nth = seen.get(item.uri) ?? 0;
                seen.set(item.uri, nth + 1);
                return (
                  <GuestTrackRow
                    key={`${item.uri}-${nth}`}
                    place={idx}
                    coverUrl={item.cover_url}
                    title={item.name}
                    subtitle={item.artist_name}
                    action={
                      picker && (
                        <span
                          className="flex max-w-[34%] shrink-0 items-center gap-1.5 text-[13px] text-[var(--ink-secondary)]"
                          style={picker.is_mine ? { color: palette.accent } : undefined}
                        >
                          <GuestAvatar name={picker.guest_name} className="size-5" />
                          <span className="truncate">
                            {picker.is_mine ? 'You' : picker.guest_name}
                          </span>
                        </span>
                      )
                    }
                  />
                );
              })
            )}
          </section>
        </main>
        <GuestFooter className="mt-10 pt-2" />
      </div>
      {greeting !== null && <GuestGreeting name={greeting} onDone={() => setGreeting(null)} />}
    </div>
  );
}

/** The shape of the party while the phone is still joining it, so that nothing jumps. */
function JoiningPlaceholder() {
  return (
    <div className="edge-x min-h-dvh bg-[var(--bg-canvas)]">
      <p role="status" className="sr-only">
        Joining…
      </p>
      <div
        aria-hidden="true"
        className="mx-auto max-w-xl animate-pulse px-5 pt-[max(env(safe-area-inset-top),18px)] motion-reduce:animate-none"
      >
        <div className="flex h-6 items-center gap-2">
          <span className="size-6 rounded-full bg-white/[0.07]" />
          <span className="h-3.5 w-40 rounded bg-white/[0.07]" />
        </div>
        <div className="flex flex-col items-center gap-5 py-6 short:flex-row short:py-4">
          <div className="relative aspect-[1.62] w-[min(74%,32svh,19rem)] shrink-0 short:w-[32%]">
            <span className="absolute top-[2.5%] right-0 aspect-square h-[95%] rounded-full bg-white/[0.03]" />
            <span className="absolute inset-y-0 left-0 aspect-square h-full rounded-[5px] bg-[#151519]" />
          </div>
          <div className="flex w-full flex-col items-center gap-3 short:items-start">
            <span className="h-6 w-52 rounded bg-white/[0.07]" />
            <span className="h-4 w-32 rounded bg-white/[0.05]" />
          </div>
        </div>
        <span className="block h-[52px] rounded-full bg-white/[0.05]" />
        <div className="mt-12">
          <GuestRowPlaceholders count={4} />
        </div>
      </div>
    </div>
  );
}

/** What is behind a link that leads nowhere anymore. */
const OVER = {
  party: {
    title: 'This party is over',
    text: 'The host ended it or made a new link. If there is a new one, scan their QR code again.',
  },
  jam: {
    title: 'This Jam is over',
    text: 'The host ended it. If there is a new one, ask them for the link.',
  },
  unknown: {
    title: 'This link has ended',
    text: 'The party or Jam behind it is over, or there is a new link. Ask the host for it.',
  },
};

function FullScreenNote({
  title,
  animated = false,
  children,
}: {
  title: string;
  animated?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="edge-x edge-b flex min-h-[100dvh] w-full flex-col items-center bg-[var(--bg-canvas)] px-8 py-6 text-center text-white">
      <div className="my-auto flex flex-col items-center">
        <BrandMark size={32} animated={animated} />
        <h1 className="mt-5 font-display text-[26px] font-bold tracking-[-0.035em] text-white">
          {title}
        </h1>
        <div className="mt-2 max-w-[20rem] text-[14px] leading-relaxed text-[var(--ink-secondary)]">
          {children}
        </div>
      </div>
      <GuestFooter className="pt-6" />
    </div>
  );
}
