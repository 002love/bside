import { AudioLines, QrCode } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { JamProtocol } from '@/types/jam';

const BUTTON = 'h-10 gap-2 px-3.5 text-[13px] sm:h-9';

/** Opens the room for a Jam or a party with one press, or goes back to the one that is running. */
export function StartButtons({
  partyGuests,
  jamListeners,
  jamProtocol = null,
  onOpenJam,
  onOpenParty,
}: {
  /** Guests in the running party, or null when there is none. */
  partyGuests: number | null;
  /** People who hear the running Jam, or null when there is none. */
  jamListeners: number | null;
  /** Active Jam protocol, when a Jam is running. */
  jamProtocol?: JamProtocol | null;
  onOpenJam: () => void;
  onOpenParty: () => void;
}) {
  const jamLabel = jamProtocol === 'spotify' ? 'Spotify Jam' : 'Jam';
  return (
    <div className="flex items-center gap-2">
      {partyGuests === null && (
        <Button
          variant="secondary"
          onClick={onOpenJam}
          aria-label={jamListeners === null ? 'Start a Jam' : undefined}
          className={BUTTON}
        >
          <AudioLines className="h-4 w-4" />
          {jamListeners === null ? (
            <Start short="Jam">Start a Jam</Start>
          ) : (
            `${jamLabel}: ${jamListeners} ${jamListeners === 1 ? 'person' : 'people'}`
          )}
        </Button>
      )}
      {jamListeners === null && (
        <Button
          variant="secondary"
          onClick={onOpenParty}
          aria-label={partyGuests === null ? 'Start a party' : undefined}
          className={BUTTON}
        >
          <QrCode className="h-4 w-4" />
          {partyGuests === null ? (
            <Start short="Party">Start a party</Start>
          ) : (
            `Party: ${partyGuests} ${partyGuests === 1 ? 'guest' : 'guests'}`
          )}
        </Button>
      )}
    </div>
  );
}

/** All of it, or one word where a phone has no room for more. */
function Start({ short, children }: { short: string; children: string }) {
  return (
    <>
      <span className="max-sm:hidden">{children}</span>
      <span className="sm:hidden">{short}</span>
    </>
  );
}
