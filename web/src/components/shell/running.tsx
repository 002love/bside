import type { ReactNode } from 'react';
import { AudioLines, Headphones, QrCode } from 'lucide-react';
import { PixelEq } from '@/components/PixelEq';
import { useListenAlongState } from '@/headless';
import type { NavKey } from '@/hooks/useAppRouter';
import { useCoverAccent } from '@/lib/extractColor';
import { cn } from '@/lib/utils';

export interface RunningParty {
  paused: boolean;
  guests: number;
}

export interface RunningInput {
  activeTab: NavKey;
  party: RunningParty | null;
  /** People in the running Jam who hear the music, or null when there is none. */
  jamListeners: number | null;
  /** Numbers stand alone, without what they count. */
  isShort: boolean;
}

export interface Running {
  key: 'jam' | 'listen-along' | 'party';
  tab?: Extract<NavKey, 'jam' | 'party'>;
  /** Opens the host's profile page while listening along. */
  userUri?: string;
  icon: typeof Headphones;
  label: string;
  /** All of it in words, where the label leaves something out. */
  title?: string;
  /** A number, or that it plays. */
  note: ReactNode;
}

/** A Jam, listening along and a party. They are there only while they run or their page is open. */
export function useRunning({ activeTab, party, jamListeners, isShort }: RunningInput): Running[] {
  const listenAlong = useListenAlongState();
  const host = listenAlong.active ? listenAlong.target : null;
  const hostAccent = useCoverAccent(host?.cover_url, host?.track_uri || host?.user_uri).accent;

  const running: Running[] = [];
  if (jamListeners !== null || activeTab === 'jam') {
    running.push({
      key: 'jam',
      tab: 'jam',
      icon: AudioLines,
      label: 'Jam',
      note: jamListeners !== null && (
        <Count n={jamListeners} unit={jamListeners === 1 ? 'person' : 'people'} isShort={isShort} />
      ),
    });
  }
  if (listenAlong.active) {
    running.push({
      key: 'listen-along',
      userUri: host?.user_uri,
      icon: Headphones,
      label: host ? `With ${host.user_name}` : 'Listen along',
      title: host ? `Listening along with ${host.user_name}` : undefined,
      note: host && (
        <PixelEq
          active={listenAlong.status === 'synced' && host.playing}
          color={hostAccent}
          className="h-2.5 shrink-0"
        />
      ),
    });
  }
  if (party !== null || activeTab === 'party') {
    running.push({
      key: 'party',
      tab: 'party',
      icon: QrCode,
      label: 'Party queue',
      title: party?.paused ? 'Party queue, paused' : undefined,
      note:
        party &&
        (party.paused && !isShort ? (
          <span className="font-medium text-[var(--warning)]">Paused</span>
        ) : (
          <Count
            n={party.guests}
            unit={party.guests === 1 ? 'guest' : 'guests'}
            isShort={isShort}
            className={party.paused ? 'text-[var(--warning)]' : undefined}
          />
        )),
    });
  }
  return running;
}

function Count({
  n,
  unit,
  isShort,
  className,
}: {
  n: number;
  unit: string;
  isShort: boolean;
  className?: string;
}) {
  return (
    <span className={cn('text-[var(--ink-secondary)] tabular-nums', className)}>
      {n}
      <span className={isShort ? 'sr-only' : undefined}> {unit}</span>
    </span>
  );
}
