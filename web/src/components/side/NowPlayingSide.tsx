import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { usePanelEscape } from '@/components/shell/usePanelEscape';
import { EASE_OUT_EXPO } from '@/components/ui/motion';
import { cn } from '@/lib/utils';

/** Next to the cover, or in its place where there is no room for both. */
export type NowPlayingSidePlace = 'beside' | 'instead';
/** From here there is room for both. The classes below have the same step as `lg:`. */
export const SIDE_BESIDE_COVER = '(min-width: 64rem)';

export interface NowPlayingSideProps {
  open: boolean;
  /** Nobody has moved for a while: only the songs stay, like the cover and the words. */
  isQuiet: boolean;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Queue, friends and history in the fullscreen player. No panel, only the rows in the light of the
 * cover. Fills the height of its positioned parent below the buttons of that view, which makes the
 * room for it.
 */
export function NowPlayingSide({ open, ...props }: NowPlayingSideProps) {
  return <AnimatePresence>{open && <Side key="side" {...props} />}</AnimatePresence>;
}

function Side({ isQuiet, onClose, children }: Omit<NowPlayingSideProps, 'open'>) {
  usePanelEscape(onClose);
  return (
    <motion.aside
      aria-label="Queue, friends and history"
      data-quiet={isQuiet || undefined}
      initial={{ opacity: 0, x: 24 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.16, ease: 'easeOut' } }}
      transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
      className={cn(
        'now-side edge-x absolute inset-x-0 top-[84px] bottom-0 z-[47] sm:inset-x-4 sm:top-[72px] sm:mx-auto sm:max-w-[560px] lg:left-auto lg:mx-0 lg:w-[var(--now-side)] lg:max-w-none',
        // The pointer is hidden, so no row should look as if it was under it.
        isQuiet && 'pointer-events-none',
      )}
    >
      {children}
    </motion.aside>
  );
}
