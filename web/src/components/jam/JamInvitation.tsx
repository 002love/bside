import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ExternalLink, Loader2 } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { JAM_DIALOG_TITLE } from '@/components/jam/JamDialog';
import { JamProtocolBadge } from '@/components/jam/JamProtocolBadge';
import { joinTitle } from '@/components/jam/jamWords';
import { JoinStage } from '@/components/jam/JoinStage';
import { WhatPlays } from '@/components/jam/WhatPlays';
import { ROOM_ACCENT_BUTTON, ROOM_BUTTON, ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import type { UseJamResult } from '@/hooks/useJam';
import { activeJamProtocol, jamProtocolLabel } from '@/lib/jamApi';
import { jamLinkProtocol, relayOf } from '@/lib/jamLink';
import { cn } from '@/lib/utils';
import type { JamLook, JamProtocol, JamState } from '@/types/jam';

/** Whoever clicks this soon after the window came up meant something else. */
const TOO_SOON_MS = 400;
/** How long they see themselves among the others. */
const WELCOME_MS = 700;

/**
 * Somebody opened the link of a Jam. Any website can lead here, so nothing happens before they
 * press the button.
 */
export function JamInvitation({
  jam,
  state,
  link,
  look,
  accent,
  own,
  onBusy,
  onIn,
  onDone,
}: {
  jam: UseJamResult;
  state: JamState;
  link: string;
  /** Null while bside is still looking. */
  look: JamLook | null;
  accent: string;
  own: { name: string | null; imageUrl: string | null };
  /** From the press until it has worked or not, the window has to stay. */
  onBusy: (isBusy: boolean) => void;
  onIn: () => void;
  onDone: () => void;
}) {
  const [sharedSpeaker, setSharedSpeaker] = useState(false);
  const [hasTried, setHasTried] = useState(false);
  const [step, setStep] = useState<'asking' | 'joining' | 'in'>('asking');
  const isCalm = useReducedMotion();
  const shownAtRef = useRef(0);
  const isHost = state.role === 'host';
  const activeProtocol = activeJamProtocol(state);
  const inviteProtocol: JamProtocol = look?.protocol ?? jamLinkProtocol(link) ?? 'bside';
  const isConflict = hasTried && jam.errorStatus === 409;
  const needsReplace = state.role !== 'none' || isConflict;
  const isBusy = step !== 'asking';

  useEffect(() => {
    const restart = () => {
      if (!document.hidden) shownAtRef.current = performance.now();
    };
    restart();
    // A website may have opened it behind another window.
    document.addEventListener('visibilitychange', restart);
    return () => document.removeEventListener('visibilitychange', restart);
  }, []);

  const goIn = useRef(onIn);
  useEffect(() => {
    goIn.current = onIn;
  }, [onIn]);
  useEffect(() => {
    if (step !== 'in') return;
    const timer = window.setTimeout(() => goIn.current(), isCalm ? 250 : WELCOME_MS);
    return () => window.clearTimeout(timer);
  }, [step, isCalm]);

  const join = async () => {
    if (isBusy || performance.now() - shownAtRef.current < TOO_SOON_MS) return;
    setHasTried(true);
    setStep('joining');
    onBusy(true);
    const shared = inviteProtocol === 'spotify' && sharedSpeaker;
    const ok = needsReplace || shared
      ? await jam.join(link, {
          ...(needsReplace && { replace_active: true }),
          ...(shared && { shared_speaker: true }),
        })
      : await jam.join(link);
    if (ok) {
      setStep('in');
      return;
    }
    setStep('asking');
    onBusy(false);
  };

  const canJoin = look?.status !== 'over' && look?.status !== 'party';
  const activeLabel = jamProtocolLabel(activeProtocol ?? 'bside');
  const joinButtonLabel =
    step === 'in'
      ? 'You are in'
      : isHost
        ? 'End current Jam and join'
        : needsReplace
          ? 'Leave current Jam and join'
          : 'Join';

  return (
    <div className="px-6 pb-6 text-center sm:px-10 sm:pb-8">
      <JoinStage
        look={look}
        accent={accent}
        ownName={own.name ?? 'You'}
        ownImageUrl={own.imageUrl}
        isIn={step === 'in'}
      />
      {look?.status !== 'party' && (
        <div className="mb-2.5 flex justify-center">
          <JamProtocolBadge protocol={inviteProtocol} size="sm" />
        </div>
      )}
      <Dialog.Title className={JAM_DIALOG_TITLE}>{joinTitle(look)}</Dialog.Title>
      <Dialog.Description asChild>
        <div className="mt-3 min-h-12 text-[16px] leading-6 text-pretty text-[var(--ink-secondary)]">
          <Description look={look} link={link} protocol={inviteProtocol} />
        </div>
      </Dialog.Description>
      {canJoin && inviteProtocol === 'spotify' && step !== 'in' && (
        <fieldset disabled={isBusy} className="mt-4 flex flex-col gap-2 text-left text-[15px]">
          <legend className="sr-only">Where to listen</legend>
          {['Listen on my device', 'Use the host’s speaker'].map((label, index) => (
            <label key={label} className="flex cursor-pointer items-center gap-3 rounded-xl bg-white/5 px-4 py-3">
              <input
                type="radio"
                name="jam-output"
                checked={sharedSpeaker === (index === 1)}
                onChange={() => setSharedSpeaker(index === 1)}
                className="accent-[var(--accent-ember)]"
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {canJoin && needsReplace && step !== 'in' && (
        <p className="mt-3 text-[15px] leading-relaxed text-white">
          {isHost
            ? `You have a ${activeLabel} of your own. It ends for everyone in it when you join this one.`
            : state.role === 'member'
              ? `You are already in a ${activeLabel}. Leave it and join this one?`
              : 'Another Jam is already active. Leave or end it and join this one?'}
        </p>
      )}
      {hasTried && jam.error && !isConflict && step === 'asking' && (
        <p role="alert" className="mt-3 text-[14px] leading-relaxed text-[var(--warning)]">
          {jam.error}
        </p>
      )}

      <div className="mt-6 flex flex-col items-center gap-1.5">
        {canJoin && (
          <button
            type="button"
            onClick={() => void join()}
            aria-disabled={isBusy}
            className={cn(ROOM_ACCENT_BUTTON, 'h-[50px] w-full text-[16px]')}
          >
            {step === 'joining' && <Loader2 className="h-4 w-4 animate-spin" />}
            {joinButtonLabel}
          </button>
        )}
        {look?.status === 'party' && (
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            onClick={onDone}
            className={cn(ROOM_ACCENT_BUTTON, 'h-[50px] w-full text-[16px]')}
          >
            Open the party
            <ExternalLink className="h-4 w-4" />
          </a>
        )}
        <button
          type="button"
          onClick={onDone}
          disabled={isBusy}
          className={cn(
            look?.status === 'over'
              ? cn(ROOM_BUTTON, 'h-[50px] w-full bg-[#24242b] hover:bg-[#2c2c34]')
              : ROOM_QUIET_BUTTON,
          )}
        >
          {look?.status === 'over' ? 'Close' : 'Not now'}
        </button>
      </div>

      {canJoin && (
        <p className="mt-3 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
          {inviteProtocol === 'spotify' && sharedSpeaker
            ? 'The host chooses who can control playback and volume.'
            : 'You need Spotify Premium.'}
          {own.name && (
            <>
              {' '}
              The others see you as <span className="text-white">{own.name}</span>.
            </>
          )}
        </p>
      )}
    </div>
  );
}

function Description({
  look,
  link,
  protocol,
}: {
  look: JamLook | null;
  link: string;
  protocol: JamProtocol;
}) {
  switch (look?.status) {
    case 'open':
      return <WhatPlays look={look} />;
    case 'over':
      return <>Ask your friend for a new link.</>;
    case 'party':
      return <>You add songs to it in the browser, and they play at the party.</>;
    case 'unknown':
      if (protocol === 'spotify') {
        return <>You hear the same song as the others in a Spotify Jam and share one queue.</>;
      }
      return (
        <>
          You hear the same song as the others and share one queue. The Jam goes through{' '}
          <span className="[overflow-wrap:anywhere] text-white">{relayOf(link)}</span>.
        </>
      );
    default:
      return <>You hear the same song as the others, at the same time, and share one queue.</>;
  }
}
