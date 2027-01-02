import type { ReactNode } from 'react';
import { motion, useReducedMotionConfig } from 'motion/react';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { cn } from '@/lib/utils';

/**
 * A strip that opens to the height of what is in it and closes again, inside `AnimatePresence`. The
 * row of a grid grows exactly as an animated `height: auto` does, but nothing has to be measured for
 * it. The line below is not a part of the row, as it was never a part of what grows.
 */
export function StripReveal({ className, children }: { className?: string; children: ReactNode }) {
  // Motion knows by itself that a height must not move then, but not that rows are one.
  const rows = useReducedMotionConfig() ? { gridTemplateRows: { duration: 0 } } : undefined;
  return (
    <motion.div
      initial={{ gridTemplateRows: '0fr', opacity: 0 }}
      animate={{
        gridTemplateRows: '1fr',
        opacity: 1,
        transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT, ...rows },
      }}
      exit={{
        gridTemplateRows: '0fr',
        opacity: 0,
        transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT, ...rows },
      }}
      className={cn('grid grid-cols-[minmax(0,1fr)] border-b', className)}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </motion.div>
  );
}
