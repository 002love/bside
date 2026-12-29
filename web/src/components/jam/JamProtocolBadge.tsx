import { jamProtocolLabel } from '@/lib/jamApi';
import { cn } from '@/lib/utils';
import type { JamProtocol } from '@/types/jam';

/** Subtle badge distinguishing a native Spotify Jam from a bside Jam. */
export function JamProtocolBadge({
  protocol,
  size = 'md',
  className,
}: {
  protocol: JamProtocol;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const isSpotify = protocol === 'spotify';
  return (
    <span
      data-jam-protocol={protocol}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full font-medium whitespace-nowrap ring-1 ring-inset',
        size === 'sm' ? 'px-2 py-0.5 text-[11px] leading-4' : 'px-2.5 py-0.5 text-[12px] leading-5',
        isSpotify
          ? 'bg-[#1db954]/[0.14] text-[#7ee8a3] ring-[#1db954]/30'
          : 'bg-white/[0.07] text-[var(--ink-secondary)] ring-white/[0.1]',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'rounded-full',
          size === 'sm' ? 'h-1.5 w-1.5' : 'h-1.5 w-1.5',
          isSpotify ? 'bg-[#1ed760]' : 'bg-white/55',
        )}
      />
      {jamProtocolLabel(protocol)}
    </span>
  );
}
