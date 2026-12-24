import { Star } from 'lucide-react';
import { REPO_URL } from '@/lib/project';
import { cn } from '@/lib/utils';

const LINK_CLASS =
  'tactile-press inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[14px] font-semibold whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#15121c] sm:h-8 sm:px-3.5';

/** Stays above the public demo: what this is, where to get it, and a way to say thanks. */
export function DemoStrip({ onGet }: { onGet: () => void }) {
  return (
    <aside
      aria-label="About this demo"
      className="flex shrink-0 items-center justify-between gap-3 bg-[linear-gradient(90deg,#d4b5ff,#a7d8ff_45%,#b8f2e6)] py-1 pr-[calc(env(safe-area-inset-right)+0.375rem)] pl-[calc(env(safe-area-inset-left)+1.5rem)] text-[#15121c] sm:py-1.5 sm:pr-[calc(env(safe-area-inset-right)+0.75rem)] lg:pl-5"
    >
      <p className="min-w-0 truncate text-[14px] font-medium">
        <span className="font-semibold">This is a demo</span>
        <span className="max-md:hidden">. The friends are made up, the app is real.</span>
      </p>
      <div className="flex shrink-0 items-center gap-1">
        <a
          href={REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Star bside on GitHub"
          className={cn(LINK_CLASS, 'hover:bg-[#15121c]/10')}
        >
          <Star className="h-4 w-4" />
          Star<span className="-ml-0.5 max-sm:hidden">on GitHub</span>
        </a>
        <button
          type="button"
          onClick={onGet}
          className={cn(LINK_CLASS, 'bg-[#15121c] text-white hover:bg-[#2b2636]')}
        >
          Get bside
        </button>
      </div>
    </aside>
  );
}
