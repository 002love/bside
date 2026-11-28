import { motion, useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

const ROLL_SPRING = {
  type: 'spring' as const,
  stiffness: 280,
  damping: 28,
  mass: 0.7,
};

export interface RollingNumberProps {
  value: string | number;
  className?: string;
  /** Optional formatter when passing a numeric value (defaults to toLocaleString()) */
  format?: (n: number) => string;
}

function DigitReel({ digit, reducedMotion }: { digit: number; reducedMotion: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="relative inline-block h-[1em] overflow-hidden leading-none"
    >
      {/* Invisible spacer locks width to a single tabular digit with zero layout shift */}
      <span className="invisible block h-[1em] leading-none select-none">0</span>
      <motion.span
        initial={false}
        animate={{ y: `${-digit * 100}%` }}
        transition={reducedMotion ? { duration: 0 } : ROLL_SPRING}
        className="absolute inset-x-0 top-0 flex h-[1em] flex-col leading-none will-change-transform"
      >
        {DIGITS.map((d) => (
          <span
            key={d}
            className="flex h-[1em] shrink-0 items-center justify-center leading-none"
          >
            {d}
          </span>
        ))}
      </motion.span>
    </span>
  );
}

export function RollingNumber({ value, className, format }: RollingNumberProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  const formatted =
    typeof value === 'number'
      ? format
        ? format(value)
        : value.toLocaleString()
      : value;

  const chars = Array.from(formatted);

  return (
    <span
      aria-label={formatted}
      className={cn('inline-flex items-center leading-none tabular-nums', className)}
    >
      {chars.map((char, idx) => {
        const rightIdx = chars.length - 1 - idx;
        const code = char.charCodeAt(0);
        const isDigit = code >= 48 && code <= 57;

        if (isDigit) {
          return (
            <DigitReel
              key={`d-${rightIdx}`}
              digit={code - 48}
              reducedMotion={prefersReducedMotion}
            />
          );
        }

        return (
          <span
            key={`c-${rightIdx}-${char}`}
            aria-hidden="true"
            className="inline-flex h-[1em] items-center leading-none whitespace-pre"
          >
            {char}
          </span>
        );
      })}
    </span>
  );
}
