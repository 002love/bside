import { motion } from 'motion/react';
import { QrCode } from '@/components/QrCode';
import { StageRecord } from '@/components/settings/StageRecord';
import { SongCover } from '@/components/SongCover';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { usePlayerProgress, usePlayerState } from '@/headless';
import { tintedPaper } from '@/lib/tintedPaper';
import { cn } from '@/lib/utils';

const FADE_IN = {
  initial: { opacity: 0 },
  animate: {
    opacity: 1,
    transition: { duration: MOTION_DURATION.slow, ease: EASE_SMOOTH_OUT },
  },
};

/**
 * The song that plays, coming out of a sleeve. Before the party the sleeve is the cover. Then it
 * is paper that waits for the link, and has the code on it as soon as there is one.
 */
export function PartyStage({
  isOn,
  url,
  onPresent,
  className,
}: {
  isOn: boolean;
  /** Only once it is certain: a wrong code would be scanned at once. */
  url: string | null;
  onPresent: () => void;
  className?: string;
}) {
  const { track } = usePlayerState();
  return (
    <div className={cn('group relative aspect-[1.6] shrink-0', className)}>
      <motion.div
        initial={{ x: '-66%' }}
        animate={{ x: 0, transition: { duration: 0.9, delay: 0.1, ease: EASE_SMOOTH_OUT } }}
        className="absolute top-[2.5%] right-0 aspect-square h-[95%]"
      >
        <PlayingRecord
          className={cn(
            'h-full w-full transition-transform duration-500 ease-out motion-reduce:transform-none',
            url && 'group-hover:translate-x-[3%]',
          )}
        />
      </motion.div>
      <div className="absolute inset-y-0 left-0 aspect-square overflow-hidden rounded-[4px] bg-[#151519] shadow-[8px_0_24px_rgba(0,0,0,0.55)]">
        {!isOn && (
          <SongCover
            uri={track?.uri}
            src={track?.cover_url}
            alt={track?.name ?? 'Nothing playing'}
            className="h-full rounded-none"
          />
        )}
        {isOn && (
          <motion.div
            {...FADE_IN}
            className="absolute inset-0"
            style={{ backgroundColor: tintedPaper('var(--accent-ember)') }}
          />
        )}
        {url && (
          <motion.div key={url} {...FADE_IN} className="absolute inset-[3.3%]">
            <QrCode value={url} paper="transparent" className="h-full w-full" />
          </motion.div>
        )}
        {/* Black covers would have no edge on the black canvas. */}
        <div className="pointer-events-none absolute inset-0 rounded-[4px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]" />
      </div>
      {url && (
        <button
          type="button"
          onClick={onPresent}
          aria-label="Show the QR code on the big screen"
          title="Show on the big screen"
          className="absolute inset-0 cursor-pointer rounded-[4px] focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none"
        />
      )}
    </div>
  );
}

/** On its own, because it follows the song several times a second. */
function PlayingRecord({ className }: { className?: string }) {
  const { track, isPlaying } = usePlayerState();
  const { positionMs, durationMs } = usePlayerProgress();
  const played = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;
  return (
    <StageRecord
      label={
        <SongCover
          uri={track?.uri}
          src={track?.cover_url}
          alt={track?.name ?? ''}
          className="h-full rounded-none"
        />
      }
      progress={track ? played : null}
      color="var(--accent-ember)"
      spinning={isPlaying}
      className={className}
    />
  );
}
