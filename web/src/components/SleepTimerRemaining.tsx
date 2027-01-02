import { memo } from 'react';
import { useSleepTimerRemaining, type UseSleepTimerResult } from '@/hooks/useSleepTimer';
import { formatSleepTimerRemaining } from '@/lib/sleepTimerApi';

/** What is left of a running sleep timer. It draws itself anew every second, and nothing around it. */
export const SleepTimerRemaining = memo(function SleepTimerRemaining({
  sleepTimer,
  end = 'End of track',
}: {
  sleepTimer: UseSleepTimerResult;
  /** Said instead of a time when it waits for the song to end. */
  end?: string;
}) {
  const remainingMs = useSleepTimerRemaining() ?? sleepTimer.remainingMs;
  return (
    <>
      {sleepTimer.mode === 'duration' && remainingMs != null
        ? formatSleepTimerRemaining(remainingMs)
        : end}
    </>
  );
});
