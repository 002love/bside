import { AudioLines, Disc3 } from 'lucide-react';
import { motion } from 'motion/react';
import { JamProtocolBadge } from '@/components/jam/JamProtocolBadge';
import { SyncIcon } from '@/components/playerIcons';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import type { UseJamResult } from '@/hooks/useJam';
import { activeJamProtocol, jamStatus } from '@/lib/jamApi';
import { BAR_COLUMNS, FOCUS_RING, STRIP_BUTTON } from '@/lib/playerBarLayout';
import { cn } from '@/lib/utils';
import type { JamState } from '@/types/jam';

/** Above the player on every other page: its buttons mean the whole room, unless you left. */
export function JamStrip({
  jam,
  state,
  accent,
  immersive,
  onOpen,
  onOpenPlayerSettings,
  playerActionLabel = 'Set up player',
}: {
  jam: UseJamResult;
  state: JamState;
  accent: string;
  immersive: boolean;
  onOpen: () => void;
  onOpenPlayerSettings?: () => void;
  playerActionLabel?: string;
}) {
  const protocol = activeJamProtocol(state) ?? 'bside';
  const isSpotify = protocol === 'spotify';
  const status = jamStatus(state);
  const line = (
    <span
      className={cn(status.kind === 'problem' && 'text-[var(--warning)]')}
      style={status.kind === 'good' ? { color: accent } : undefined}
    >
      {status.text}
    </span>
  );

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{
        height: 'auto',
        opacity: 1,
        transition: { duration: MOTION_DURATION.fast, ease: EASE_SMOOTH_OUT },
      }}
      exit={{
        height: 0,
        opacity: 0,
        transition: { duration: MOTION_DURATION.quick, ease: EASE_SMOOTH_OUT },
      }}
      className={cn(
        'overflow-hidden border-b',
        immersive
          ? 'border-white/[0.08]'
          : 'border-[var(--hairline)] bg-[var(--surface-overlay)]',
      )}
    >
      <div
        className={cn(
          'grid h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 text-[13px] leading-[18px] @dock/bar:h-12',
          BAR_COLUMNS,
        )}
      >
        <button
          type="button"
          onClick={onOpen}
          title="Open the Jam"
          className={cn(
            'tactile-press flex h-11 w-fit max-w-full min-w-0 cursor-pointer items-center gap-3 rounded-[8px] text-left text-[var(--ink-secondary)] hover:text-white @dock/bar:h-9 @wide/bar:gap-3.5',
            FOCUS_RING,
          )}
        >
          <span className="flex w-12 shrink-0 justify-center @dock/bar:w-14">
            <AudioLines
              aria-hidden="true"
              className="h-5 w-5"
              strokeWidth={2.25}
              style={{ color: accent }}
            />
          </span>
          <span className="min-w-0">
            <span className="flex items-center gap-2">
              <span className="truncate font-semibold text-white">{state.name || 'Jam'}</span>
              <JamProtocolBadge protocol={protocol} size="sm" />
            </span>
            <span className="block truncate @dock/bar:hidden">{line}</span>
          </span>
        </button>
        <div className="hidden min-w-0 truncate text-center text-[var(--ink-secondary)] @dock/bar:block">
          {line}
        </div>
        <div className="flex min-w-0 items-center justify-end">
          {status.action && !isSpotify ? (
            <button
              type="button"
              onClick={() => void jam.rejoin()}
              className={cn(STRIP_BUTTON, 'text-white')}
            >
              <SyncIcon className="h-[18px] w-[18px]" />
              {status.action}
            </button>
          ) : (
            state.sync === 'no_device' &&
            onOpenPlayerSettings && (
              <button
                type="button"
                onClick={onOpenPlayerSettings}
                className={cn(STRIP_BUTTON, 'text-white')}
              >
                <Disc3 className="h-[18px] w-[18px]" />
                {playerActionLabel}
              </button>
            )
          )}
        </div>
      </div>
    </motion.div>
  );
}
