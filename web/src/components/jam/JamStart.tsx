import { Loader2 } from 'lucide-react';
import { JamLinkField } from '@/components/jam/JamLinkField';
import { ROOM_ACCENT_BUTTON } from '@/components/room/buttons';
import type { UseJamResult } from '@/hooks/useJam';
import { cn } from '@/lib/utils';
import type { JamState } from '@/types/jam';

const ENDED = {
  over: 'The Jam is over.',
  removed: 'The host removed you from the Jam.',
} as const;

/** Without a Jam: start one, or join one with the link somebody sent. */
export function JamStart({
  jam,
  state,
  titleClass,
  onOpenLink,
}: {
  jam: UseJamResult;
  state: JamState;
  titleClass: string;
  onOpenLink: (link: string) => void;
}) {
  return (
    <>
      {state.ended && (
        <p role="status" className="mb-3 text-[15px] font-semibold text-[var(--ink-secondary)]">
          {ENDED[state.ended]}
        </p>
      )}
      <h1 className={titleClass}>Jam</h1>
      <p className="mt-4 max-w-[30rem] text-[17px] leading-relaxed text-[var(--ink-secondary)]">
        You and your friends hear the same song at the same time, each in your own Spotify, and
        share one queue.
      </p>
      <button
        type="button"
        onClick={() => void jam.start()}
        disabled={jam.pending !== null || !state.can_start}
        className={cn(ROOM_ACCENT_BUTTON, 'mt-7')}
      >
        {jam.pending === 'start' && <Loader2 className="h-4 w-4 animate-spin" />}
        Start a Jam
      </button>
      {!state.can_start && (
        <p className="mt-3 text-[14px] text-[var(--ink-secondary)]">
          A Jam needs a relay. You can set one in Settings.
        </p>
      )}
      {jam.error && (
        <p role="alert" className="mt-3 max-w-[30rem] text-[14px] text-[var(--warning)]">
          {jam.error}
        </p>
      )}
      <div className="mt-11 max-w-[26rem]">
        <label htmlFor="jam-link" className="block text-[15px] font-semibold text-white">
          Got a link?
        </label>
        <JamLinkField id="jam-link" onLink={onOpenLink} className="mt-3" />
      </div>
      <p className="pb-8 text-[13px] text-[var(--ink-secondary)]">
        You need Spotify Premium to listen.
      </p>
    </>
  );
}
