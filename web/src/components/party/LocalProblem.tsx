import type { ReactNode } from 'react';
import type { LocalAddress } from '@/lib/partyApi';
import { partyLanCommand } from '@/lib/partyApi';
import type { PartyNetworkInfo } from '@/types/party';

function Command({ children }: { children: ReactNode }) {
  // Moves to a line of its own before it breaks in the middle.
  return (
    <code className="inline-block max-w-full font-mono text-[0.92em] break-words text-white select-all">
      {children}
    </code>
  );
}

/** Why most guests cannot open the local address, and what helps. `null` when they can. */
export function localProblem(
  network: PartyNetworkInfo | null | undefined,
  reach: LocalAddress['reach'],
): ReactNode {
  if (reach === 'tailnet') return 'Only devices in your tailnet can open this address.';
  if (reach !== 'computer') return null;
  switch (network?.runs_as) {
    case 'app':
      return 'Phones can’t open the desktop app. Let guests in through the relay.';
    case 'container':
      return (
        <>
          Only this computer can open this address. Publish the port on your network with{' '}
          <Command>BSIDE_BIND=0.0.0.0</Command>, then open bside by the IP address of the server.
        </>
      );
    default:
      return (
        <>
          Only this computer can open this address. For phones on your Wi-Fi, restart with{' '}
          <Command>{partyLanCommand(network?.port)}</Command>
        </>
      );
  }
}
