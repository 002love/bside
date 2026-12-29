import { BrandMark } from '@/components/BrandMark';
import { SpotifyMark } from '@/components/SpotifyMark';
import { jamProtocolLabel } from '@/lib/jamApi';
import { cn } from '@/lib/utils';
import type { JamProtocol } from '@/types/jam';

/** The logo of whoever carries the Jam: Spotify, or bside's relay. */
export function JamProtocolMark({
  protocol,
  size = 16,
  className,
}: {
  protocol: JamProtocol;
  size?: number;
  className?: string;
}) {
  if (protocol === 'spotify') {
    // Spotify's circle fills its box, bside's diamond does not: a little smaller looks the same.
    const side = Math.round(size * 0.88);
    return (
      <SpotifyMark
        className={cn('text-[#1ed760]', className)}
        style={{ width: side, height: side }}
      />
    );
  }
  return <BrandMark size={size} className={className} />;
}

/** The logo and the name, for a segmented control or a line of text. */
export function JamProtocolLabel({
  protocol,
  className,
}: {
  protocol: JamProtocol;
  className?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      <JamProtocolMark protocol={protocol} size={15} />
      {jamProtocolLabel(protocol)}
    </span>
  );
}

/** Quiet chip that tells a Spotify Jam from a bside Jam by its logo. */
export function JamProtocolBadge({
  protocol,
  size = 'md',
  className,
}: {
  protocol: JamProtocol;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const isSmall = size === 'sm';
  return (
    <span
      data-jam-protocol={protocol}
      className={cn(
        'inline-flex shrink-0 items-center rounded-full bg-white/[0.06] font-medium whitespace-nowrap text-[var(--ink-body)]',
        isSmall ? 'h-6 gap-1.5 pr-2.5 pl-1.5 text-[12px]' : 'h-7 gap-2 pr-3 pl-2 text-[13px]',
        className,
      )}
    >
      <JamProtocolMark protocol={protocol} size={isSmall ? 14 : 16} />
      {jamProtocolLabel(protocol)}
    </span>
  );
}
