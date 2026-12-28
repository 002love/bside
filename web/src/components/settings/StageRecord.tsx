import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A record with something on its label, and around the label how far something is. */
export function StageRecord({
  label,
  progress = null,
  color,
  spinning = false,
  labelSize = 38,
  className,
}: {
  label: ReactNode;
  /** From 0 to 1. Null leaves the ring out. */
  progress?: number | null;
  color?: string;
  spinning?: boolean;
  /** How much of the record the label takes, in percent. */
  labelSize?: number;
  className?: string;
}) {
  const edge = (100 - labelSize) / 2;
  return (
    <div aria-hidden="true" className={cn('relative aspect-square', className)}>
      <div className="record-vinyl absolute inset-0 rounded-full" />
      <div className="record-sheen absolute inset-0 rounded-full opacity-80" />
      {progress !== null && (
        <div
          className="absolute rounded-full"
          style={{
            inset: `${edge - 3.5}%`,
            background: `conic-gradient(${color} ${progress * 100}%, rgba(255,255,255,0.16) 0)`,
          }}
        />
      )}
      <div
        className="absolute rounded-full bg-[#0d0d11]"
        style={{ inset: `${edge - 1.4}%` }}
      />
      <div
        className={cn(
          'record-label absolute overflow-hidden rounded-full',
          spinning && 'record-label-spin',
        )}
        style={{ inset: `${edge}%` }}
      >
        {label}
      </div>
      <div className="record-spindle absolute inset-[49%] rounded-full bg-[var(--bg-canvas)]" />
    </div>
  );
}
