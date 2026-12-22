import type { ReactNode } from 'react';
import { ExternalLink, Share2, UserPlus } from 'lucide-react';

function Step({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-4">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#1f1f26] text-white">
        {icon}
      </span>
      <div className="min-w-0 pt-0.5">
        <p className="text-[16px] font-semibold tracking-[-0.015em] text-white">{title}</p>
        <p className="mt-1 text-[15px] leading-relaxed text-[var(--ink-secondary)]">{children}</p>
      </div>
    </li>
  );
}

/** What to do when nobody shows up: the two things Spotify needs before it shows a friend. */
export function FriendsGuide() {
  return (
    <ol className="space-y-6">
      <Step icon={<UserPlus className="h-5 w-5" />} title="Follow them on Spotify">
        Only people you follow can appear here.{' '}
        <a
          href="https://open.spotify.com/search"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-medium whitespace-nowrap text-white underline decoration-white/35 underline-offset-4 hover:decoration-white"
        >
          Find people
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </Step>
      <Step icon={<Share2 className="h-5 w-5" />} title="Ask them to share what they play">
        In Spotify’s settings, they turn on “Share my listening activity on Spotify”. They appear
        the next time they play something.
      </Step>
    </ol>
  );
}
