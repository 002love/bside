import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A record with something on its label, and around the label how far something is. */
export function StageRecord({
  label,
  progress = null,
  color,
  spinning = false,
  className,
}: {
  label: ReactNode;
  /** From 0 to 1. Null leaves the ring out. */
  progress?: number | null;
  color?: string;
  spinning?: boolean;
  className?: string;
}) {
  return (
    <div aria-hidden="true" className={cn('relative aspect-square', className)}>
      <div className="record-vinyl absolute inset-0 rounded-full" />
      <div className="record-sheen absolute inset-0 rounded-full opacity-80" />
      {progress !== null && (
        <div
          className="absolute inset-[27.5%] rounded-full"
          style={{
            background: `conic-gradient(${color} ${progress * 100}%, rgba(255,255,255,0.16) 0)`,
          }}
        />
      )}
      <div className="absolute inset-[29.6%] rounded-full bg-[#0d0d11]" />
      <div
        className={cn(
          'absolute inset-[31%] overflow-hidden rounded-full',
          spinning && 'record-label-spin',
        )}
      >
        {label}
      </div>
      <div className="absolute inset-[49%] rounded-full bg-[var(--bg-canvas)]" />
    </div>
  );
}
