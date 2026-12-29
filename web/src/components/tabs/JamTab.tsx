import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeftRight, Check, Link2, Loader2, LogOut, QrCode, Users } from 'lucide-react';
import { JAM_DIALOG_TITLE, JamDialog } from '@/components/jam/JamDialog';
import { JamPeopleDialog } from '@/components/jam/JamPeopleDialog';
import { JamProtocolBadge } from '@/components/jam/JamProtocolBadge';
import { JamQrDialog } from '@/components/jam/JamQrDialog';
import { JamQueue } from '@/components/jam/JamQueue';
import { JamRecord, type FreeSeat } from '@/components/jam/JamRecord';
import { JamStart } from '@/components/jam/JamStart';
import { planRoom, type RoomPlan } from '@/components/jam/rim';
import { PixelEq } from '@/components/PixelEq';
import { ROOM_ACCENT_BUTTON, ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import {
  RoomMenu,
  RoomMenuItem,
  RoomMenuSeparator,
  RoomMenuSwitch,
} from '@/components/room/RoomMenu';
import type { UseJamResult } from '@/hooks/useJam';
import { useSoloist } from '@/hooks/useSoloist';
import { copyText } from '@/lib/clipboard';
import { useCoverAccent } from '@/lib/extractColor';
import {
  activeJamProtocol,
  canStartProtocol,
  jamProtocolLabel,
  jamStatus,
  preferredJamProtocol,
} from '@/lib/jamApi';
import { builtInPlayerActionLabel, canOfferBuiltInPlayer } from '@/lib/soloistApi';
import { cn } from '@/lib/utils';
import type { AccountProfile } from '@/types/api';
import type { JamPerson, JamProtocol, JamState } from '@/types/jam';

export interface JamTabProps {
  jam: UseJamResult;
  onExit: () => void;
  profile: AccountProfile | null;
  /** Opens the window that asks before joining, or asks for the link with `null`. */
  onOpenLink: (link: string | null) => void;
  /** Opens Settings directly on the built-in Player tab. */
  onOpenPlayerSettings?: () => void;
}

const TITLE =
  'font-display text-[32px] leading-[1.06] font-bold tracking-[-0.04em] break-words text-white @min-[380px]:text-[38px] @min-[440px]:text-[50px]';

export function JamTab({ jam, profile, onExit, onOpenLink, onOpenPlayerSettings }: JamTabProps) {
  const { state } = jam;
  const roomRef = useRef<HTMLDivElement>(null);
  const plan = useRoomPlan(roomRef);
  const ownImageUrl = profile?.image_url ?? null;

  let content: ReactNode;
  if (!state) {
    content = (
      <div className="flex min-h-[360px] w-full items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--ink-muted)]" />
      </div>
    );
  } else {
    const you: JamPerson = {
      id: 0,
      name: profile?.display_name || 'You',
      sync: 'waiting',
      is_host: true,
      is_you: true,
    };
    if (state.role !== 'none') {
      content = (
        <JamRoom
          jam={jam}
          state={state}
          onExit={onExit}
          plan={plan}
          ownImageUrl={ownImageUrl}
          onOpenLink={onOpenLink}
          onOpenPlayerSettings={onOpenPlayerSettings}
        />
      );
    } else if (jam.pending === 'start') {
      // The room as it is a moment later, so that nothing jumps when it is there.
      const soon: JamState = {
        ...state,
        role: 'host',
        protocol: preferredJamProtocol(state),
        connection: 'connecting',
        everyone_controls: true,
        can_control: true,
        people: [you],
      };
      content = (
        <JamRoom
          jam={jam}
          state={soon}
          onExit={onExit}
          plan={plan}
          ownImageUrl={ownImageUrl}
          onOpenLink={onOpenLink}
        />
      );
    } else {
      content = (
        <RoomFrame
          plan={plan}
          record={
            <JamRecord
              plan={plan}
              song={state}
              people={[you]}
              ownImageUrl={ownImageUrl}
              accent="var(--accent-ember)"
              freeSeat={{ label: 'A friend' }}
            />
          }
        >
          <div className={plan.isSide ? 'pt-[max(48px,16vh)]' : 'pt-3'}>
            <JamStart jam={jam} state={state} titleClass={TITLE} onOpenLink={onOpenLink} />
          </div>
        </RoomFrame>
      );
    }
  }
  return (
    <div ref={roomRef} className="w-full">
      {content}
    </div>
  );
}

/** How the record fits between the bars of the app, also after the window changed. */
function useRoomPlan(ref: RefObject<HTMLElement | null>): RoomPlan {
  const [plan, setPlan] = useState(() => planRoom(1204, 820));
  useLayoutEffect(() => {
    const view = ref.current?.closest('main');
    if (!view) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = view;
      if (width === 0) return;
      setPlan((was) => {
        const next = planRoom(width, height);
        return JSON.stringify(next) === JSON.stringify(was) ? was : next;
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    return () => observer.disconnect();
  }, [ref]);
  return plan;
}

/** The record stays where it is while the text next to it scrolls. */
function RoomFrame({
  plan,
  accent,
  record,
  children,
}: {
  plan: RoomPlan;
  /** Of the song here. Somebody who stepped out hears another one in their own player. */
  accent?: string;
  record: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn('w-full', plan.isSide ? 'flex items-start' : 'overflow-x-clip')}
      style={accent ? { ['--accent-ember' as string]: accent } : undefined}
    >
      <div
        className={cn(plan.isSide ? 'sticky top-0 shrink-0' : 'w-full')}
        style={{ width: plan.isSide ? plan.space : undefined, height: plan.height }}
      >
        {record}
      </div>
      <div
        className={cn('@container relative min-w-0 flex-1', plan.isSide ? 'pr-8' : 'px-6')}
        style={{ minHeight: plan.isSide ? plan.height : undefined }}
      >
        {children}
      </div>
    </div>
  );
}

function JamRoom({
  jam,
  state,
  onExit,
  plan,
  ownImageUrl,
  onOpenLink,
  onOpenPlayerSettings,
}: {
  jam: UseJamResult;
  state: JamState;
  onExit: () => void;
  plan: RoomPlan;
  ownImageUrl: string | null;
  onOpenLink: (link: string | null) => void;
  onOpenPlayerSettings?: () => void;
}) {
  const { track, people } = state;
  const protocol = activeJamProtocol(state) ?? 'bside';
  const isSpotify = protocol === 'spotify';
  const otherProtocol: JamProtocol = isSpotify ? 'bside' : 'spotify';
  const canSwitchProtocol = canStartProtocol(state, otherProtocol);
  const isHost = state.role === 'host';
  const isAlone = people.length < 2;
  const cover = useCoverAccent(track?.cover_url, track?.uri || 'jam').accent;
  const accent = track ? cover : 'var(--accent-ember)';
  const host = people.find((person) => person.is_host)?.name ?? 'The host';
  const [dialog, setDialog] = useState<'people' | 'qr' | 'switch' | null>(null);
  const invite = useInvite(state.link);

  const freeSeat: FreeSeat | null = isAlone
    ? {
        label: invite.isCopied ? 'Copied' : 'Invite',
        onTake: () => void invite.copy(),
        isDisabled: !state.link,
      }
    : null;
  const actions = (
    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        onClick={() => void invite.copy()}
        disabled={!state.link}
        title={state.link ?? undefined}
        className={cn(ROOM_ACCENT_BUTTON, invite.isCopied && 'px-4')}
      >
        {invite.isCopied ? (
          <Check aria-hidden="true" className="h-[18px] w-[18px]" />
        ) : (
          <Link2 aria-hidden="true" className="h-[18px] w-[18px]" />
        )}
        <span aria-live="polite">{invite.isCopied ? 'Link copied' : 'Invite'}</span>
      </button>
      <RoomMenu label="More about this Jam" className="-mr-2.5">
        {isHost && (
          <RoomMenuSwitch
            checked={state.everyone_controls}
            onChange={(everyone) => void jam.setEveryoneControls(everyone)}
          >
            Everyone can control playback
          </RoomMenuSwitch>
        )}
        {state.link && (
          <RoomMenuItem icon={<QrCode />} onSelect={() => setDialog('qr')}>
            Show QR code
          </RoomMenuItem>
        )}
        <RoomMenuItem icon={<Users />} onSelect={() => setDialog('people')}>
          {isAlone ? 'Who is here' : `Who is here (${people.length})`}
        </RoomMenuItem>
        {canSwitchProtocol && (
          <RoomMenuItem
            icon={<ArrowLeftRight />}
            onSelect={() => {
              if (jam.error) jam.clearError();
              setDialog('switch');
            }}
          >
            Switch to {jamProtocolLabel(otherProtocol)}
          </RoomMenuItem>
        )}
        <RoomMenuSeparator />
        <RoomMenuItem
          icon={<LogOut />}
          isDangerous={isHost}
          disabled={jam.pending === 'leave'}
          onSelect={async () => {
            if (await jam.leave()) onExit();
          }}
        >
          {isHost ? 'End Jam' : 'Leave'}
        </RoomMenuItem>
      </RoomMenu>
    </div>
  );

  return (
    <>
      <RoomFrame
        plan={plan}
        accent={track ? accent : undefined}
        record={
          <JamRecord
            plan={plan}
            song={state}
            people={people}
            ownImageUrl={ownImageUrl}
            accent={accent}
            protocol={protocol}
            freeSeat={freeSeat}
            onOpenPeople={() => setDialog('people')}
          />
        }
      >
        {plan.isSide && <div className="flex justify-end pt-8">{actions}</div>}
        <div className={plan.isSide ? (plan.height < 700 ? 'pt-3' : 'pt-[52px]') : 'pt-2'}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <JamProtocolBadge protocol={protocol} />
            <StatusLine
              jam={jam}
              state={state}
              protocol={protocol}
              accent={accent}
              onOpenPlayerSettings={onOpenPlayerSettings}
            />
          </div>
          <h1 className={cn(TITLE, 'mt-2.5 line-clamp-2')}>{track?.name ?? state.name}</h1>
          <div className="mt-2 flex items-center justify-between gap-4">
            <p className="min-w-0 truncate text-[17px] text-[var(--ink-secondary)] sm:text-[19px]">
              {track?.artist_name}
            </p>
            {!plan.isSide && actions}
          </div>
          {!isHost && !state.can_control && (
            <p className="mt-3 text-[14px] text-[var(--ink-secondary)]">
              {host} controls the music. You can add songs.
            </p>
          )}
        </div>
        <div className={cn(plan.isSide && plan.height >= 700 ? 'pt-11' : 'pt-7')}>
          <JamQueue
            jam={jam}
            songs={state.queue}
            context={state.context ?? null}
            people={people}
            ownImageUrl={ownImageUrl}
            canControl={state.can_control}
          />
        </div>
        {isHost && isAlone && (
          <button
            type="button"
            onClick={() => onOpenLink(null)}
            className="tactile-press -mt-1 mb-5 h-11 cursor-pointer text-[14px] font-medium text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
          >
            Join a friend&rsquo;s Jam instead
          </button>
        )}
      </RoomFrame>
      {state.link && (
        <JamQrDialog
          open={dialog === 'qr'}
          link={state.link}
          accent={accent}
          protocol={protocol}
          onClose={() => setDialog(null)}
        />
      )}
      <JamPeopleDialog
        open={dialog === 'people'}
        people={people}
        ownImageUrl={ownImageUrl}
        accent={accent}
        protocol={protocol}
        onRemove={isHost ? (guestId) => void jam.removePerson(guestId) : undefined}
        onClose={() => setDialog(null)}
      />
      <JamDialog
        open={dialog === 'switch'}
        onClose={() => {
          if (jam.pending === 'start') return;
          if (jam.error) jam.clearError();
          setDialog(null);
        }}
      >
        <div className="px-6 pt-8 pb-6 text-center sm:px-10 sm:pb-8">
          <Dialog.Title className={JAM_DIALOG_TITLE}>
            Switch to {jamProtocolLabel(otherProtocol)}?
          </Dialog.Title>
          <Dialog.Description className="mt-3 text-[16px] leading-6 text-pretty text-[var(--ink-secondary)]">
            {isHost
              ? `Your current ${jamProtocolLabel(protocol)} will end for everyone in it, then a new ${jamProtocolLabel(otherProtocol)} will start.`
              : `You will leave the current ${jamProtocolLabel(protocol)} and start a new ${jamProtocolLabel(otherProtocol)}.`}
          </Dialog.Description>
          {jam.error && (
            <p role="alert" className="mt-3 text-[14px] leading-relaxed text-[var(--warning)]">
              {jam.error}
            </p>
          )}
          <div className="mt-6 flex flex-col items-center gap-1.5">
            <button
              type="button"
              disabled={jam.pending === 'start'}
              onClick={async () => {
                if (await jam.start({ protocol: otherProtocol, replace_active: true })) {
                  setDialog(null);
                }
              }}
              className={cn(ROOM_ACCENT_BUTTON, 'h-[50px] w-full text-[16px]')}
            >
              {jam.pending === 'start' && <Loader2 className="h-4 w-4 animate-spin" />}
              {isHost ? 'End current Jam and start' : 'Leave current Jam and start'}
            </button>
            <button
              type="button"
              disabled={jam.pending === 'start'}
              onClick={() => {
                if (jam.error) jam.clearError();
                setDialog(null);
              }}
              className={ROOM_QUIET_BUTTON}
            >
              Not now
            </button>
          </div>
        </div>
      </JamDialog>
    </>
  );
}

function StatusLine({
  jam,
  state,
  protocol,
  accent,
  onOpenPlayerSettings,
}: {
  jam: UseJamResult;
  state: JamState;
  protocol: JamProtocol;
  accent: string;
  onOpenPlayerSettings?: () => void;
}) {
  const isSpotify = protocol === 'spotify';
  const status = jamStatus(state);
  const showRejoin = Boolean(status.action && !isSpotify);
  const soloist = useSoloist();
  const offerBuiltInPlayer =
    !showRejoin &&
    state.sync === 'no_device' &&
    canOfferBuiltInPlayer(soloist.status) &&
    Boolean(onOpenPlayerSettings);
  return (
    <div role="status" className="flex min-h-6 flex-wrap items-center gap-x-3 text-[15px]">
      <span
        className={cn(
          'inline-flex items-center gap-2.5 font-semibold',
          status.kind === 'problem' && 'text-[var(--warning)]',
          status.kind === 'calm' && 'text-[var(--ink-secondary)]',
        )}
        style={status.kind === 'good' ? { color: accent } : undefined}
      >
        {status.kind === 'good' && <PixelEq active color={accent} className="h-[13px]" />}
        {status.text}
      </span>
      {showRejoin && (
        <button
          type="button"
          onClick={() => void jam.rejoin()}
          className="tactile-press -my-2 h-10 cursor-pointer font-semibold text-white underline decoration-white/30 underline-offset-4 hover:decoration-white"
        >
          {status.action}
        </button>
      )}
      {offerBuiltInPlayer && onOpenPlayerSettings && soloist.status && (
        <button
          type="button"
          onClick={onOpenPlayerSettings}
          className="tactile-press -my-2 h-10 cursor-pointer font-semibold text-white underline decoration-white/30 underline-offset-4 hover:decoration-white"
        >
          {builtInPlayerActionLabel(soloist.status)}
        </button>
      )}
    </div>
  );
}

/** Copies the link, and says so for a moment. */
function useInvite(link: string | null) {
  const [isCopied, setIsCopied] = useState(false);
  const copy = async () => {
    if (!link || !(await copyText(link))) return;
    setIsCopied(true);
    window.setTimeout(() => setIsCopied(false), 1_600);
  };
  return { isCopied, copy };
}
