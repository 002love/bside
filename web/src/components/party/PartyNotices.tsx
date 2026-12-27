import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import type { UsePartyHostResult } from '@/hooks/usePartyHost';
import type { PartyRelayStatus } from '@/types/party';

const LINE = 'max-w-[44rem] text-[14px] leading-relaxed text-[var(--ink-secondary)]';

/** Everything that keeps guests out, or their songs from playing. Usually nothing. */
export function PartyNotices({
  error,
  onDismissError,
  relay,
  needsDevice,
  needsOwnAddress,
  problem,
  onOpenLinks,
  onOpenPlayerSettings,
}: {
  error: UsePartyHostResult['error'];
  onDismissError: () => void;
  relay: PartyRelayStatus | null;
  needsDevice: boolean;
  needsOwnAddress: boolean;
  /** Why most guests cannot open the link. */
  problem: ReactNode;
  onOpenLinks: () => void;
  onOpenPlayerSettings?: () => void;
}) {
  const isReconnecting = relay?.state === 'reconnecting';
  const hasRelayProblem = isReconnecting || relay?.state === 'unavailable';
  if (!error && !hasRelayProblem && !needsDevice && !needsOwnAddress && !problem) return null;
  return (
    <div className="mt-7 space-y-3 px-6 lg:px-8">
      {error && <PartyError error={error} onDismiss={onDismissError} />}
      {needsDevice && (
        <p role="status" className={LINE}>
          {onOpenPlayerSettings ? (
            <>
              <Trouble>Choose where to play.</Trouble>{' '}
              <button
                type="button"
                onClick={onOpenPlayerSettings}
                className="-my-2.5 min-h-10 cursor-pointer font-medium text-white underline decoration-white/40 underline-offset-4 hover:decoration-white"
              >
                Play right inside bside
              </button>{' '}
              or open Spotify on another device.
            </>
          ) : (
            <>
              <Trouble>Spotify is not open anywhere.</Trouble> Open it on one of your devices, so
              songs have somewhere to play.
            </>
          )}
        </p>
      )}
      {hasRelayProblem && (
        <p role="status" className={LINE}>
          <Trouble>
            {isReconnecting
              ? 'Guests can’t reach the party right now.'
              : 'No link for other networks yet.'}
          </Trouble>{' '}
          {relay?.message}{' '}
          {isReconnecting
            ? 'bside is reconnecting, and the link and QR code stay the same.'
            : 'bside keeps trying. Until then, this is the local link.'}
        </p>
      )}
      {needsOwnAddress && (
        <p className={LINE}>
          <Trouble>Your own address is not entered yet,</Trouble> so this is the local link.{' '}
          <button
            type="button"
            onClick={onOpenLinks}
            className="-my-2.5 min-h-10 cursor-pointer font-medium text-white underline decoration-white/40 underline-offset-4 hover:decoration-white"
          >
            Enter it
          </button>
        </p>
      )}
      {problem && <p className={LINE}>{problem}</p>}
    </div>
  );
}

function Trouble({ children }: { children: ReactNode }) {
  return <span className="font-semibold text-[var(--warning)]">{children}</span>;
}

export function PartyError({
  error,
  onDismiss,
}: {
  error: NonNullable<UsePartyHostResult['error']>;
  onDismiss: () => void;
}) {
  return (
    <div role="alert" className="flex max-w-[44rem] items-center gap-1 text-[14px] text-[#ffb1b4]">
      <span className="min-w-0">{error.message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss error"
        className="tactile-press -my-2 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-[8px] hover:text-white focus-visible:ring-2 focus-visible:ring-white/35 focus-visible:outline-none"
      >
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}
