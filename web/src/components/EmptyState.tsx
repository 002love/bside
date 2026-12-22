import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  /** What to do about it, when there is something. */
  children?: ReactNode;
}

/** A page with nothing on it yet: an empty sleeve, what belongs here and how it gets here. */
export function EmptyState({ icon: Icon, title, description, children }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div aria-hidden="true" className="relative mr-[52px] h-[104px] w-[104px]">
        <div className="record-vinyl absolute inset-y-1 left-[60px] aspect-square rounded-full">
          <div className="record-sheen absolute inset-0 rounded-full" />
          <div className="absolute inset-[34%] rounded-full bg-[conic-gradient(from_210deg,#d4b5ff,#a7d8ff,#b8f2e6,#fce4c4,#ffb8c9,#d4b5ff)]" />
        </div>
        <div className="absolute inset-0 flex items-center justify-center rounded-[8px] bg-[#1b1b21] shadow-[inset_0_0_0_1px_var(--hairline-strong),10px_0_24px_rgba(0,0,0,0.45)]">
          <Icon className="h-9 w-9 text-white" strokeWidth={1.5} />
        </div>
      </div>
      <h3 className="mt-7 font-display text-[20px] font-semibold tracking-[-0.025em] text-balance text-white">
        {title}
      </h3>
      <p className="mt-2 max-w-md text-[15px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
        {description}
      </p>
      {children && <div className="mt-7">{children}</div>}
    </div>
  );
}
