import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { JAM_ACCENT_BUTTON, JAM_BUTTON } from '@/components/jam/buttons';
import type { UseJamResult } from '@/hooks/useJam';
import { isJamLink } from '@/lib/jamLink';
import { isEditableTarget } from '@/lib/settingsUi';
import type { JamState } from '@/types/jam';

const ENDED = {
  over: 'The Jam is over.',
  removed: 'The host removed you from the Jam.',
} as const;

/** Before a Jam: start one, or join one with the link somebody sent. */
export function JamStart({
  jam,
  state,
  ownName,
}: {
  jam: UseJamResult;
  state: JamState;
  ownName: string | null;
}) {
  const [link, setLink] = useState('');
  const linkRef = useRef<HTMLInputElement>(null);
  const isBusy = jam.pending !== null;
  const joinJam = jam.join;

  // Pasting the link is enough, wherever on the page that happens.
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (isBusy || (isEditableTarget(event.target) && event.target !== linkRef.current)) return;
      const pasted = event.clipboardData?.getData('text/plain').trim() ?? '';
      if (!isJamLink(pasted)) return;
      event.preventDefault();
      setLink(pasted);
      void joinJam(pasted);
    };
    document.addEventListener('paste', handlePaste);
    return () => document.removeEventListener('paste', handlePaste);
  }, [isBusy, joinJam]);

  const join = (event: FormEvent) => {
    event.preventDefault();
    if (link.trim()) void joinJam(link.trim());
  };

  return (
    <div className="w-full px-6 pt-10 pb-16 lg:px-8 lg:pt-14">
      {state.ended && (
        <p role="status" className="mb-6 text-[14px] text-[var(--ink-secondary)]">
          {ENDED[state.ended]}
        </p>
      )}
      <h1 className="font-display text-[34px] leading-[1.05] font-bold tracking-[-0.04em] text-white sm:text-[44px]">
        Jam
      </h1>
      <p className="mt-3 max-w-[32rem] text-[15px] leading-relaxed text-[var(--ink-secondary)]">
        You and your friends hear the same song at the same time, each in your own Spotify, and
        share one queue.
      </p>

      <div className="mt-7 flex flex-wrap items-center gap-x-4 gap-y-3">
        <button
          type="button"
          onClick={() => void jam.start()}
          disabled={isBusy || !state.can_start}
          className={JAM_ACCENT_BUTTON}
        >
          {jam.pending === 'start' && <Loader2 className="h-4 w-4 animate-spin" />}
          Start a Jam
        </button>
        {!state.can_start && (
          <span className="text-[13px] text-[var(--ink-secondary)]">
            A Jam needs a relay. You can set one in Settings.
          </span>
        )}
      </div>

      <form onSubmit={join} className="mt-12 max-w-[34rem]">
        <label htmlFor="jam-link" className="block text-[15px] font-semibold text-white">
          Got a link?
        </label>
        <div className="mt-3 flex items-center gap-2">
          <input
            ref={linkRef}
            id="jam-link"
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder="Paste it here"
            className="h-10 min-w-0 flex-1 rounded-[9px] bg-[var(--surface-control)] px-3.5 text-[14px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] outline-none placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] max-sm:text-[16px]"
          />
          <button type="submit" disabled={isBusy || !link.trim()} className={JAM_BUTTON}>
            {jam.pending === 'join' && <Loader2 className="h-4 w-4 animate-spin" />}
            Join
          </button>
        </div>
        {jam.error && (
          <p role="alert" className="mt-3 text-[13px] text-[var(--warning)]">
            {jam.error}
          </p>
        )}
        <p className="mt-3 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
          {ownName ? (
            <>
              The others see you as <span className="text-white">{ownName}</span>.{' '}
            </>
          ) : null}
          You need Spotify Premium to listen.
        </p>
      </form>
    </div>
  );
}
