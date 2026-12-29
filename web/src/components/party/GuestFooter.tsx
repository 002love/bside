import { SITE_URL } from '@/lib/project';
import { cn } from '@/lib/utils';

export function GuestFooter({ className }: { className?: string }) {
  return (
    <footer className={cn('text-center text-[13px] text-[var(--ink-muted)]', className)}>
      Runs on{' '}
      <a
        href={SITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="underline decoration-white/20 underline-offset-4 transition-colors hover:text-[var(--ink-secondary)] hover:decoration-white/40"
      >
        bside
      </a>
    </footer>
  );
}
