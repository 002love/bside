import { Loader2 } from 'lucide-react';
import { JAM_ACCENT_BUTTON, JAM_QUIET_BUTTON } from '@/components/jam/buttons';
import type { UseJamResult } from '@/hooks/useJam';
import { relayOf } from '@/lib/jamLink';
import type { JamState } from '@/types/jam';

/**
 * Somebody opened the link of a Jam in this bside. Any website can lead here, so nothing happens
 * before they press the button.
 */
export function JamInvitation({
  jam,
  state,
  link,
  ownName,
  onDone,
}: {
  jam: UseJamResult;
  state: JamState;
  link: string;
  ownName: string | null;
  /** They joined, or do not want to. */
  onDone: () => void;
}) {
  const isBusy = jam.pending !== null;
  const isHost = state.role === 'host';

  const join = async () => {
    // bside does not end somebody's own Jam by itself.
    if (isHost && !(await jam.leave())) return;
    if (await jam.join(link)) onDone();
  };

  return (
    <div className="w-full px-6 pt-10 pb-16 lg:px-8 lg:pt-14">
      <h1 className="font-display text-[34px] leading-[1.05] font-bold tracking-[-0.04em] text-white sm:text-[44px]">
        Join the Jam?
      </h1>
      <p className="mt-3 max-w-[32rem] text-[15px] leading-relaxed text-[var(--ink-secondary)]">
        Your Spotify plays the same song as everyone else&rsquo;s, at the same time, and you share
        one queue. You need Spotify Premium.
      </p>
      {state.role !== 'none' && (
        <p className="mt-3 max-w-[32rem] text-[15px] leading-relaxed text-white">
          {isHost
            ? 'You have a Jam of your own. It ends for everyone in it when you join this one.'
            : 'You leave the Jam you are in now.'}
        </p>
      )}

      <div className="mt-7 flex flex-wrap items-center gap-x-2 gap-y-3">
        <button
          type="button"
          onClick={() => void join()}
          disabled={isBusy}
          className={JAM_ACCENT_BUTTON}
        >
          {isBusy && <Loader2 className="h-4 w-4 animate-spin" />}
          {isHost ? 'End mine and join' : 'Join'}
        </button>
        <button type="button" onClick={onDone} disabled={isBusy} className={JAM_QUIET_BUTTON}>
          Not now
        </button>
      </div>

      {jam.error && (
        <p role="alert" className="mt-4 max-w-[34rem] text-[14px] text-[var(--warning)]">
          {jam.error}
        </p>
      )}
      <p className="mt-6 max-w-[34rem] text-[13px] leading-relaxed text-[var(--ink-secondary)]">
        {ownName && (
          <>
            The others see you as <span className="text-white">{ownName}</span>.{' '}
          </>
        )}
        The Jam goes through <span className="text-white">{relayOf(link)}</span>.
      </p>
    </div>
  );
}
