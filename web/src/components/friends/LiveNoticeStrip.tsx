import { AlertCircle, Loader2, LogIn, RefreshCw, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { UseLiveFeedResult } from '@/hooks/useLiveFeed';
import { getLiveNotice, type LiveNotice } from '@/lib/liveStatus';
import { cn } from '@/lib/utils';

const ICONS: Record<LiveNotice['kind'], typeof WifiOff> = {
  connecting: Loader2,
  auth: LogIn,
  error: AlertCircle,
  offline: WifiOff,
};

/** Why nothing comes from Spotify right now, and what to do about it. Nothing while all is well. */
export function LiveNoticeStrip({
  live,
  onConnect,
}: {
  live: UseLiveFeedResult;
  onConnect: () => void;
}) {
  const { snapshot, loading, polling, pollNow } = live;
  const notice = getLiveNotice(snapshot, loading);
  if (!notice || (!snapshot && loading)) return null;
  const Icon = ICONS[notice.kind];
  return (
    <div
      role="status"
      className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y border-white/[0.07] bg-white/[0.025] px-6 py-4 lg:px-8"
    >
      <div className="flex min-w-0 items-start gap-3">
        <Icon
          aria-hidden="true"
          className={cn(
            'mt-0.5 h-4 w-4 shrink-0 text-[var(--ink-secondary)]',
            notice.kind === 'connecting' && 'animate-spin',
            notice.kind === 'error' && 'text-[var(--warning)]',
          )}
        />
        <div className="min-w-0">
          <p className="text-[14px] font-medium text-white">{notice.title}</p>
          <p className="mt-0.5 text-[13px] text-[var(--ink-secondary)]">{notice.text}</p>
        </div>
      </div>
      {notice.kind === 'auth' ? (
        <Button
          onClick={onConnect}
          className="h-10 border-transparent bg-[#1db954] px-4 text-[13px] text-[#051209] hover:bg-[#22cc5e] sm:h-9"
        >
          Connect Spotify
        </Button>
      ) : (
        notice.kind !== 'connecting' && (
          <Button
            variant="secondary"
            onClick={() => void pollNow()}
            disabled={polling}
            className="h-10 gap-2 px-3.5 text-[13px] sm:h-9"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', polling && 'animate-spin')} />
            Try again
          </Button>
        )
      )}
    </div>
  );
}
