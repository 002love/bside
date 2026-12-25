import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { BrandMark } from '@/components/BrandMark';
import { EASE_SMOOTH_OUT } from '@/components/ui/motion';

/** The full screen every start step is on: the record behind, the name on top, the text beside it. */
export function StartScreen({
  label,
  fadeIn = false,
  long = false,
  wide = false,
  stage,
  action,
  children,
}: {
  label: string;
  /** Off when it is the first thing on the page, so that nothing shows through. */
  fadeIn?: boolean;
  /** Screens with more to read push the record up on phones. */
  long?: boolean;
  /** Needs the whole window. The record rolls out of it meanwhile. */
  wide?: boolean;
  stage: ReactNode;
  /** The button in the top right corner. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      initial={{ opacity: fadeIn ? 0 : 1 }}
      animate={{ opacity: 1, transition: { duration: 0.3, ease: EASE_SMOOTH_OUT } }}
      exit={{ opacity: 0, transition: { duration: 0.5, ease: EASE_SMOOTH_OUT } }}
      data-long={long || undefined}
      data-wide={wide || undefined}
      className="group/start fixed inset-0 z-[95] overflow-hidden bg-[#09090b] text-white"
    >
      {stage}
      {/* Keeps the text readable where the record passes behind it. */}
      <div aria-hidden="true" className="record-scrim absolute inset-0" />

      <header className="absolute top-0 right-[env(safe-area-inset-right)] left-[env(safe-area-inset-left)] z-10 flex items-center justify-between px-6 pt-6 min-[860px]:px-[clamp(2.5rem,5.5vw,6.5rem)] min-[860px]:pt-9">
        <div className="flex items-center gap-2.5">
          <BrandMark size={30} animated />
          <span className="font-display text-[20px] font-bold tracking-[-0.04em]">bside</span>
        </div>
        {action}
      </header>

      <main className="edge-x absolute inset-0 overflow-y-auto overscroll-contain">
        <div className="flex min-h-full flex-col justify-end px-6 pt-[42vh] pb-[max(2rem,calc(env(safe-area-inset-bottom)+0.5rem))] group-data-long/start:pt-[27vh] min-[860px]:w-[min(46%,46rem)] min-[860px]:justify-center min-[860px]:py-24 min-[860px]:group-data-long/start:py-24 min-[860px]:pr-0 min-[860px]:pl-[clamp(2.5rem,5.5vw,6.5rem)]">
          {children}
        </div>
      </main>
    </motion.div>
  );
}
