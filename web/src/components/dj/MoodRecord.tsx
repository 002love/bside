import { moodPictureUrl } from '@/lib/djApi';
import { cn } from '@/lib/utils';
import type { DjMood } from '@/types/dj';

/** The edge, the end of the grooves around the label, and the grooves. */
const GROOVES =
  'radial-gradient(circle closest-side, transparent 97.6%, rgba(0,0,0,.35) 98.4%, transparent 100%), radial-gradient(circle closest-side, transparent 63.4%, rgba(0,0,0,.28) 63.8%, rgba(0,0,0,.28) 64.8%, transparent 65.2%), repeating-radial-gradient(circle closest-side, rgba(0,0,0,.2) 0 1px, transparent 1px 5px)';
/** Fainter over a picture, which they would hide. */
const PICTURE_GROOVES =
  'repeating-radial-gradient(circle closest-side, rgba(0,0,0,.13) 0 1px, transparent 1px 6px)';

/** A record pressed in the color of a mood, or with its picture. Without a mood it is a black one. */
export function MoodRecord({
  mood,
  isTurning = false,
  isSmall = false,
  className,
}: {
  mood: Pick<DjMood, 'color' | 'label' | 'picture'> | null;
  isTurning?: boolean;
  /** As small as in a list, where the grooves would only blur. */
  isSmall?: boolean;
  className?: string;
}) {
  const picture = mood?.picture ?? null;
  const turns = isTurning && 'record-label-spin';
  return (
    <span aria-hidden="true" className={cn('relative block aspect-square shrink-0', className)}>
      {picture ? (
        <img
          src={moodPictureUrl(picture)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className={cn('absolute inset-0 h-full w-full rounded-full object-cover', turns)}
        />
      ) : (
        <span
          className="absolute inset-0 rounded-full"
          style={{ background: mood?.color ?? '#1b1b21' }}
        />
      )}
      <span
        className={cn(
          'absolute inset-0 rounded-full',
          picture && 'shadow-[inset_0_0_0_1px_rgba(255,255,255,0.2)]',
        )}
        style={{ background: isSmall ? undefined : picture ? PICTURE_GROOVES : GROOVES }}
      />
      <span
        className={cn(
          'record-sheen absolute inset-0 rounded-full mix-blend-screen',
          picture ? 'opacity-35' : 'opacity-55',
        )}
      />
      {!picture && (
        <span
          className={cn('absolute inset-[31%] rounded-full', turns)}
          style={{ background: mood?.label ?? '#0f0f13' }}
        >
          {/* What is printed on it. Without that nobody would see it turn. */}
          {mood && !isSmall && (
            <>
              <span className="absolute inset-[9%] rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.16)]" />
              <span className="absolute inset-x-[34%] top-[20%] h-[5%] rounded-full bg-black/35" />
              <span className="absolute inset-x-[41%] top-[30%] h-[4%] rounded-full bg-black/25" />
            </>
          )}
        </span>
      )}
      <span className="absolute inset-[47.5%] rounded-full bg-[var(--bg-canvas)]" />
    </span>
  );
}
