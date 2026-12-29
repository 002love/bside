import * as Dialog from '@radix-ui/react-dialog';
import { Loader2 } from 'lucide-react';
import { JAM_DIALOG_TITLE, JamDialog } from '@/components/jam/JamDialog';
import { JamLinkField } from '@/components/jam/JamLinkField';
import { JamProtocolLabel } from '@/components/jam/JamProtocolBadge';
import { ROOM_ACCENT_BUTTON, ROOM_QUIET_BUTTON } from '@/components/room/buttons';
import { SegmentedControl } from '@/components/ui/segmented';
import type { UseJamResult } from '@/hooks/useJam';
import { canStartProtocol, jamProtocolLabel, preferredJamProtocol } from '@/lib/jamApi';
import { cn } from '@/lib/utils';
import type { JamProtocol, JamState } from '@/types/jam';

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
  const preferred = preferredJamProtocol(state);
  const canStartBside = canStartProtocol(state, 'bside');
  const canStartSpotify = canStartProtocol(state, 'spotify');
  const canStartSelected = canStartProtocol(state, preferred);
  const isConflict = jam.errorStatus === 409 && jam.errorAction === 'start';

  const startWith = (protocol: JamProtocol, replaceActive = false) => {
    const options = replaceActive ? { protocol, replace_active: true } : { protocol };
    void jam.start(options);
  };

  const dismissConflict = () => {
    jam.clearError();
  };

  return (
    <>
      {state.ended && (
        <p role="status" className="mb-3 text-[15px] font-semibold text-[var(--ink-secondary)]">
          {ENDED[state.ended]}
        </p>
      )}
      <h1 className={titleClass}>Jam</h1>
      <p className="mt-4 max-w-[30rem] text-[17px] leading-relaxed text-[var(--ink-secondary)]">
        {preferred === 'spotify'
          ? 'Start a native Spotify Jam. Friends can join from Spotify or bside and share one queue.'
          : 'You and your friends hear the same song at the same time, each in your own Spotify, and share one queue.'}
      </p>

      <div className="mt-6 max-w-[22rem]">
        <SegmentedControl<JamProtocol>
          aria-label="Jam mode"
          value={preferred}
          disabled={jam.pending === 'start'}
          options={[
            {
              value: 'bside',
              label: <JamProtocolLabel protocol="bside" />,
              ariaLabel: 'bside Jam',
              disabled: !canStartBside,
              title: canStartBside ? undefined : 'Needs a relay configured in Settings',
            },
            {
              value: 'spotify',
              label: <JamProtocolLabel protocol="spotify" />,
              ariaLabel: 'Spotify Jam',
              disabled: !canStartSpotify,
              title: canStartSpotify ? undefined : 'Needs an active Spotify session',
            },
          ]}
          onChange={(next) => {
            if (next !== preferred) {
              if (jam.error) jam.clearError();
              void jam.setPreferredProtocol(next);
            }
          }}
        />
      </div>

      <button
        type="button"
        onClick={() => startWith(preferred)}
        disabled={jam.pending !== null || !canStartSelected}
        className={cn(ROOM_ACCENT_BUTTON, 'mt-6')}
      >
        {jam.pending === 'start' && <Loader2 className="h-4 w-4 animate-spin" />}
        Start a Jam
      </button>

      {!canStartSelected && (
        <p className="mt-3 max-w-[30rem] text-[14px] text-[var(--ink-secondary)]">
          {preferred === 'bside' ? (
            <>
              A Jam needs a relay. You can set one in Settings.
              {canStartSpotify && ' Or switch to Spotify Jam.'}
            </>
          ) : (
            <>
              Spotify Jam needs an active Spotify session.
              {canStartBside && ' Or switch to bside Jam.'}
            </>
          )}
        </p>
      )}
      {canStartSelected && preferred === 'bside' && state.can_start_spotify === false && (
        <p className="mt-3 max-w-[30rem] text-[13px] text-[var(--ink-secondary)]">
          Spotify Jam is unavailable until Spotify is connected.
        </p>
      )}
      {canStartSelected && preferred === 'spotify' && state.can_start_bside === false && (
        <p className="mt-3 max-w-[30rem] text-[13px] text-[var(--ink-secondary)]">
          bside Jam needs a relay in Settings.
        </p>
      )}
      {jam.error && !isConflict && (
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

      <JamDialog open={isConflict} onClose={dismissConflict}>
        <div className="px-6 pt-8 pb-6 text-center sm:px-10 sm:pb-8">
          <Dialog.Title className={JAM_DIALOG_TITLE}>Replace active Jam?</Dialog.Title>
          <Dialog.Description className="mt-3 text-[16px] leading-6 text-pretty text-[var(--ink-secondary)]">
            Another Jam is already active. Leave or end it and start a{' '}
            <span className="text-white">{jamProtocolLabel(preferred)}</span>?
          </Dialog.Description>
          <div className="mt-6 flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => startWith(preferred, true)}
              disabled={jam.pending === 'start'}
              className={cn(ROOM_ACCENT_BUTTON, 'h-[50px] w-full text-[16px]')}
            >
              {jam.pending === 'start' && <Loader2 className="h-4 w-4 animate-spin" />}
              Leave current Jam and start
            </button>
            <button
              type="button"
              onClick={dismissConflict}
              disabled={jam.pending === 'start'}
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
