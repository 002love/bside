import { useMemo, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CoverArt } from '@/components/CoverArt';
import { PixelEq } from '@/components/PixelEq';
import { UserAvatar } from '@/components/UserAvatar';
import { AddedBy } from '@/components/room/AddedBy';
import { ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import { EASE_SMOOTH_OUT, MOTION_DURATION, SPRING_SMOOTH } from '@/components/ui/motion';
import { cn } from '@/lib/utils';
import type { PartyGuestInfo, PartyQueueEntry } from '@/types/party';

const HEADING = 'text-[20px] font-semibold tracking-[-0.02em] text-white';

/** Quiet until the pointer or the keyboard is on the row. Fingers have no pointer, so it stays. */
const ON_THE_ROW =
  'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100';

/** A row that comes, goes and makes room for others. */
function Row({ children }: { children: ReactNode }) {
  return (
    <motion.li
      layout="position"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{
        opacity: 0,
        transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
      }}
      transition={{ duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT, layout: SPRING_SMOOTH }}
      className="group flex items-center gap-3.5 py-2"
    >
      {children}
    </motion.li>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return (
    <p className="py-3 text-[14px] leading-relaxed text-[var(--ink-secondary)]">{children}</p>
  );
}

/** What guests added: the song that plays, then the others in the order Spotify plays them. */
export function PartyQueue({
  requests,
  onRemove,
}: {
  requests: PartyQueueEntry[];
  onRemove: (id: number) => void;
}) {
  const [showsPlayed, setShowsPlayed] = useState(false);
  const { upcoming, played } = useMemo(() => {
    const inOrder = [...requests].sort((a, b) => a.queued_at_ms - b.queued_at_ms);
    const having = (status: PartyQueueEntry['status']) =>
      inOrder.filter((entry) => entry.status === status);
    return {
      upcoming: [...having('playing'), ...having('pending')],
      played: having('played').reverse(),
    };
  }, [requests]);

  return (
    <section aria-labelledby="party-queue-heading" className="min-w-0">
      <h2 id="party-queue-heading" className={HEADING}>
        Next up
      </h2>
      {upcoming.length === 0 && (
        <EmptyLine>Songs that guests add wait here and go into your Spotify queue.</EmptyLine>
      )}
      <ul className="mt-2.5">
        <AnimatePresence initial={false}>
          {upcoming.map((entry) => (
            <SongRow key={entry.id} entry={entry} onRemove={() => onRemove(entry.id)} />
          ))}
        </AnimatePresence>
      </ul>
      {played.length > 0 && (
        <button
          type="button"
          aria-expanded={showsPlayed}
          onClick={() => setShowsPlayed((was) => !was)}
          className={cn(ROOM_QUIET_BUTTON, '-ml-3 text-[14px]')}
        >
          {showsPlayed ? 'Hide' : 'Show'} {played.length} played
        </button>
      )}
      {showsPlayed && (
        <ul aria-label="Played">
          {played.map((entry) => (
            <SongRow key={entry.id} entry={entry} />
          ))}
        </ul>
      )}
    </section>
  );
}

function SongRow({ entry, onRemove }: { entry: PartyQueueEntry; onRemove?: () => void }) {
  const isPlaying = entry.status === 'playing';
  return (
    <Row>
      <CoverArt
        src={entry.cover_url}
        alt={entry.track_name}
        size="md"
        disableCrossfade
        className="rounded-[4px]"
      />
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'flex items-center gap-2.5 text-[15px] font-medium text-white',
            isPlaying && 'text-[var(--accent-ember)]',
          )}
        >
          <span className="truncate">{entry.track_name}</span>
          {isPlaying && (
            <>
              <PixelEq active className="h-3 shrink-0" />
              <span className="sr-only">plays now</span>
            </>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 text-[14px] text-[var(--ink-secondary)]">
          <span className="truncate">{entry.artist_name}</span>
          {/* Guests have no pictures, so phones get the name instead of the initials. */}
          <span className="max-w-[45%] shrink-0 truncate whitespace-pre sm:hidden">
            {' · '}
            {entry.guest_name}
          </span>
        </div>
      </div>
      <AddedBy name={entry.guest_name} className="max-sm:hidden" />
      {onRemove && !isPlaying && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${entry.track_name} from the list`}
          title="Remove from the list. The guest can add another one instead."
          className={cn(
            '-ml-3.5 inline-flex h-10 w-0 shrink-0 cursor-pointer items-center justify-end overflow-hidden rounded-[8px] text-[var(--ink-secondary)] transition-[width,opacity,color] duration-150 group-focus-within:w-11 group-hover:w-11 hover:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none focus-visible:ring-inset [@media(hover:none)]:w-11',
            ON_THE_ROW,
          )}
        >
          <X aria-hidden="true" className="mr-1.5 h-[18px] w-[18px] shrink-0" />
        </button>
      )}
    </Row>
  );
}

export function PartyGuests({
  guests,
  disabled,
  onBlock,
  onUnblock,
}: {
  guests: PartyGuestInfo[];
  disabled: boolean;
  onBlock: (id: string) => void;
  onUnblock: (id: string) => void;
}) {
  return (
    <section aria-labelledby="party-guests-heading" className="min-w-0">
      <h2 id="party-guests-heading" className={HEADING}>
        Guests
      </h2>
      {guests.length === 0 && (
        <EmptyLine>Nobody yet. They show up as soon as they open the link.</EmptyLine>
      )}
      <ul className="mt-2.5">
        <AnimatePresence initial={false}>
          {guests.map((guest) => (
            <GuestRow
              key={guest.id}
              guest={guest}
              disabled={disabled}
              onToggleBlock={() => (guest.blocked ? onUnblock : onBlock)(guest.id)}
            />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

function songCount(guest: PartyGuestInfo): string {
  if (guest.blocked) return 'Blocked';
  if (guest.queued_total === 0) return 'No songs yet';
  return guest.queued_total === 1 ? '1 song' : `${guest.queued_total} songs`;
}

function GuestRow({
  guest,
  disabled,
  onToggleBlock,
}: {
  guest: PartyGuestInfo;
  disabled: boolean;
  onToggleBlock: () => void;
}) {
  return (
    <Row>
      <UserAvatar
        name={guest.name}
        size="xl"
        disableCrossfade
        className={cn('h-12 w-12', guest.blocked && 'opacity-40')}
      />
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'truncate text-[15px] font-medium',
            guest.blocked ? 'text-[var(--ink-secondary)]' : 'text-white',
          )}
        >
          {guest.name}
        </div>
        <div
          className={cn(
            'mt-0.5 truncate text-[14px]',
            guest.blocked ? 'text-[#ff8f94]' : 'text-[var(--ink-secondary)]',
          )}
        >
          {songCount(guest)}
        </div>
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={onToggleBlock}
        aria-label={`${guest.blocked ? 'Unblock' : 'Block'} ${guest.name}`}
        title={guest.blocked ? undefined : 'Stop this guest from adding songs'}
        className={cn(
          'tactile-press inline-flex h-10 shrink-0 cursor-pointer items-center rounded-[8px] px-2 text-[14px] font-medium text-[var(--ink-secondary)] transition-[opacity,color] duration-150 focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none disabled:pointer-events-none',
          guest.blocked ? 'hover:text-white' : cn('hover:text-[#ff8f94]', ON_THE_ROW),
        )}
      >
        {guest.blocked ? 'Unblock' : 'Block'}
      </button>
    </Row>
  );
}
