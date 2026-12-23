import { useEffect, useState } from 'react';
import { Check, Link2, Loader2 } from 'lucide-react';
import { CoverArt } from '@/components/CoverArt';
import { JAM_ACCENT_BUTTON, JAM_BUTTON, JAM_QUIET_BUTTON } from '@/components/jam/buttons';
import { JamInvitation } from '@/components/jam/JamInvitation';
import { JamPeople } from '@/components/jam/JamPeople';
import { JamQueue } from '@/components/jam/JamQueue';
import { JamStart } from '@/components/jam/JamStart';
import { PixelEq } from '@/components/PixelEq';
import { Switch } from '@/components/ui/switch';
import type { UseJamResult } from '@/hooks/useJam';
import { copyText } from '@/lib/clipboard';
import { useCoverAccent } from '@/lib/extractColor';
import { jamStatus } from '@/lib/jamApi';
import { isSameJam } from '@/lib/jamLink';
import { cn } from '@/lib/utils';
import type { AccountProfile } from '@/types/api';
import type { JamState } from '@/types/jam';

export interface JamTabProps {
  jam: UseJamResult;
  profile: AccountProfile | null;
  /** The Jam somebody opened a link to. */
  invitation: string | null;
  onInvitationDone: () => void;
}

/** A website could lay the button of an invitation under something else that people click. */
const isFramed = window.top !== window.self;

export function JamTab({ jam, profile, invitation, onInvitationDone }: JamTabProps) {
  const { state } = jam;
  const ownName = profile?.display_name ?? null;
  const isThere = isSameJam(state?.link ?? null, invitation);
  useEffect(() => {
    if (isThere) onInvitationDone();
  }, [isThere, onInvitationDone]);

  if (!state) {
    return (
      <div className="flex min-h-[360px] w-full items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--ink-muted)]" />
      </div>
    );
  }
  if (invitation && !isThere && !isFramed) {
    return (
      <JamInvitation
        jam={jam}
        state={state}
        link={invitation}
        ownName={ownName}
        onDone={onInvitationDone}
      />
    );
  }
  if (state.role === 'none') {
    return <JamStart jam={jam} state={state} ownName={ownName} />;
  }
  return <JamRoom jam={jam} state={state} ownImageUrl={profile?.image_url ?? null} />;
}

function JamRoom({
  jam,
  state,
  ownImageUrl,
}: {
  jam: UseJamResult;
  state: JamState;
  ownImageUrl: string | null;
}) {
  const { track } = state;
  const isHost = state.role === 'host';
  const accent = useCoverAccent(track?.cover_url, track?.uri || 'jam').accent;
  const host = state.people.find((person) => person.is_host)?.name ?? 'The host';

  return (
    <div className="w-full px-6 pt-6 pb-16 lg:px-8 lg:pt-8">
      <div className="flex flex-col gap-7 md:flex-row md:items-center lg:gap-12">
        <CoverArt
          src={track?.cover_url}
          alt={track?.name ?? state.name}
          size="fluid"
          className="max-w-[240px] rounded-[12px] shadow-[var(--shadow-art)] md:max-w-[280px] xl:max-w-[340px]"
        />
        <div className="min-w-0 flex-1">
          <StatusLine jam={jam} state={state} accent={accent} />
          <h1 className="mt-2 line-clamp-2 font-display text-[32px] leading-[1.08] font-bold tracking-[-0.04em] text-white sm:text-[44px]">
            {track?.name ?? state.name}
          </h1>
          {track && (
            <p className="mt-1.5 truncate text-[17px] text-[var(--ink-secondary)]">
              {track.artist_name}
            </p>
          )}
          <div className="mt-7">
            <JamPeople
              people={state.people}
              ownImageUrl={ownImageUrl}
              accent={accent}
              onRemove={isHost ? (guestId) => void jam.removePerson(guestId) : undefined}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            <InviteButton link={state.link} isAlone={state.people.length < 2} />
            <button
              type="button"
              onClick={() => void jam.leave()}
              disabled={jam.pending === 'leave'}
              className={JAM_QUIET_BUTTON}
            >
              {isHost ? 'End Jam' : 'Leave'}
            </button>
            {isHost && (
              <label className="flex h-10 cursor-pointer items-center gap-2.5 text-[13px] text-[var(--ink-secondary)]">
                <Switch
                  checked={state.everyone_controls}
                  onCheckedChange={(everyone) => void jam.setEveryoneControls(everyone)}
                />
                Everyone can pause and skip
              </label>
            )}
            {!isHost && !state.can_control && (
              <span className="ml-1 text-[13px] text-[var(--ink-secondary)]">
                {host} controls the music. You can add songs.
              </span>
            )}
          </div>
        </div>
      </div>
      <JamQueue jam={jam} songs={state.queue} canControl={state.can_control} />
    </div>
  );
}

function StatusLine({
  jam,
  state,
  accent,
}: {
  jam: UseJamResult;
  state: JamState;
  accent: string;
}) {
  const status = jamStatus(state);
  return (
    <div role="status" className="flex min-h-6 flex-wrap items-center gap-x-3 text-[14px]">
      <span
        className={cn(
          'inline-flex items-center gap-2 font-semibold',
          status.kind === 'problem' && 'text-[var(--warning)]',
          status.kind === 'calm' && 'text-[var(--ink-secondary)]',
        )}
        style={status.kind === 'good' ? { color: accent } : undefined}
      >
        {status.kind === 'good' && <PixelEq active color={accent} className="h-3" />}
        {status.text}
      </span>
      {status.action && (
        <button
          type="button"
          onClick={() => void jam.rejoin()}
          className="tactile-press -my-2 h-10 cursor-pointer font-semibold text-white underline decoration-white/30 underline-offset-4 hover:decoration-white"
        >
          {status.action}
        </button>
      )}
    </div>
  );
}

/** While nobody else is there, this is the one thing to do. */
function InviteButton({ link, isAlone }: { link: string | null; isAlone: boolean }) {
  const [isCopied, setIsCopied] = useState(false);
  const copy = async () => {
    if (!link || !(await copyText(link))) return;
    setIsCopied(true);
    window.setTimeout(() => setIsCopied(false), 1_600);
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      disabled={!link}
      title={link ?? undefined}
      className={cn('min-w-[136px]', isAlone ? JAM_ACCENT_BUTTON : JAM_BUTTON)}
    >
      {isCopied ? <Check className="h-4 w-4" /> : <Link2 className="h-4 w-4" />}
      {isCopied ? 'Link copied' : 'Copy link'}
    </button>
  );
}
