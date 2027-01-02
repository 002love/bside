import { memo, useState, type FormEvent, type RefObject } from 'react';
import { Check } from 'lucide-react';
import { SleepTimerIcon } from '@/components/playerIcons';
import { SleepTimerRemaining } from '@/components/SleepTimerRemaining';
import { PopoverSurface } from '@/components/ui/popover';
import { Sheet } from '@/components/ui/Sheet';
import { useIsPhone } from '@/hooks/useIsPhone';
import type { UseSleepTimerResult } from '@/hooks/useSleepTimer';
import { SLEEP_TIMER_MAX_MINUTES } from '@/lib/sleepTimerApi';
import { cn } from '@/lib/utils';

const PRESET_MINUTES = [15, 30, 45, 60] as const;

function formatPresetLabel(minutes: number): string {
  return minutes === 60 ? '1 hour' : `${minutes} minutes`;
}

export interface SleepTimerPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  sideOffset: number;
  align?: 'start' | 'end';
  sleepTimer: UseSleepTimerResult;
  hasTrack: boolean;
  accentColor: string;
}

const SleepTimerPopoverBody = memo(function SleepTimerPopoverBody({
  isPhone,
  onClose,
  sleepTimer,
  hasTrack,
  accentColor,
  customMinutes,
  setCustomMinutes,
  inputError,
  setInputError,
}: {
  isPhone: boolean;
  onClose: () => void;
  sleepTimer: UseSleepTimerResult;
  hasTrack: boolean;
  accentColor: string;
  customMinutes: string;
  setCustomMinutes: (minutes: string) => void;
  inputError: string | null;
  setInputError: (error: string | null) => void;
}) {
  const activeDurationMinutes =
    sleepTimer.active &&
    sleepTimer.mode === 'duration' &&
    sleepTimer.state?.duration_ms != null
      ? Math.round(sleepTimer.state.duration_ms / 60_000)
      : null;

  const isEndOfTrackActive =
    sleepTimer.active && sleepTimer.mode === 'end_of_track';

  const handleSelectPreset = async (minutes: number) => {
    setInputError(null);
    const result = await sleepTimer.setDuration(minutes);
    if (result?.active) {
      onClose();
    }
  };

  const handleSelectEndOfTrack = async () => {
    setInputError(null);
    const result = await sleepTimer.setEndOfTrack();
    if (result?.active) {
      onClose();
    }
  };

  const handleCancel = async () => {
    setInputError(null);
    await sleepTimer.cancel();
    onClose();
  };

  const handleCustomSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = customMinutes.trim();
    const parsed = Number.parseInt(trimmed, 10);
    if (
      !trimmed ||
      !/^\d+$/.test(trimmed) ||
      !Number.isFinite(parsed) ||
      parsed < 1 ||
      parsed > SLEEP_TIMER_MAX_MINUTES
    ) {
      setInputError(`Enter a number between 1 and ${SLEEP_TIMER_MAX_MINUTES}.`);
      return;
    }
    setInputError(null);
    const result = await sleepTimer.setDuration(parsed);
    if (result?.active) {
      setCustomMinutes('');
      onClose();
    }
  };

  const rowClass = cn(
    'tactile-press flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] px-3 text-left text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-40',
    isPhone ? 'min-h-11 py-2.5 text-[14px]' : 'py-2',
  );

  const errorText = inputError ?? sleepTimer.error?.message ?? null;

  return (
    <>
      {!isPhone && (
        <div className="px-4 pt-3.5 pb-1.5">
          <span className="text-[13px] font-semibold tracking-tight text-white">
            Sleep timer
          </span>
        </div>
      )}

      <div className={cn('overflow-y-auto', isPhone ? 'px-4 pb-5' : 'px-2 pb-2.5')}>
        {sleepTimer.active && (
          <div className="mb-2 border-b border-[var(--hairline)] px-2 pb-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div
                  className={cn(
                    'font-semibold tabular-nums',
                    isPhone ? 'text-[22px] leading-7' : 'text-[18px] leading-6',
                  )}
                  style={{ color: accentColor }}
                >
                  <SleepTimerRemaining sleepTimer={sleepTimer} />
                </div>
                <div className="mt-0.5 truncate text-[12px] text-[var(--ink-secondary)]">
                  {sleepTimer.mode === 'end_of_track' && sleepTimer.state?.track_name
                    ? `Pauses after ${sleepTimer.state.track_name}`
                    : 'Pauses playback when time is up'}
                </div>
              </div>
              <button
                type="button"
                disabled={sleepTimer.pending}
                onClick={() => void handleCancel()}
                className={cn(
                  'tactile-press shrink-0 cursor-pointer rounded-full bg-white/[0.08] px-3.5 text-xs font-medium text-white transition-colors hover:bg-white/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:pointer-events-none disabled:opacity-40',
                  isPhone ? 'h-9' : 'h-8',
                )}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="space-y-0.5">
          {PRESET_MINUTES.map((minutes) => {
            const selected = activeDurationMinutes === minutes;
            return (
              <button
                key={minutes}
                type="button"
                aria-pressed={selected}
                disabled={sleepTimer.pending}
                onClick={() => void handleSelectPreset(minutes)}
                className={cn(
                  rowClass,
                  selected
                    ? 'bg-white/[0.06] text-white'
                    : 'text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white',
                )}
              >
                <span className="tabular-nums" style={selected ? { color: accentColor } : undefined}>
                  {formatPresetLabel(minutes)}
                </span>
                {selected && (
                  <Check
                    aria-hidden="true"
                    className="h-4 w-4 shrink-0"
                    style={{ color: accentColor }}
                  />
                )}
              </button>
            );
          })}

          <button
            type="button"
            aria-pressed={isEndOfTrackActive}
            disabled={sleepTimer.pending || !hasTrack}
            onClick={() => void handleSelectEndOfTrack()}
            className={cn(
              rowClass,
              isEndOfTrackActive
                ? 'bg-white/[0.06] text-white'
                : 'text-[var(--ink-secondary)] hover:bg-white/[0.06] hover:text-white',
            )}
          >
            <span style={isEndOfTrackActive ? { color: accentColor } : undefined}>
              End of track
            </span>
            {isEndOfTrackActive ? (
              <Check
                aria-hidden="true"
                className="h-4 w-4 shrink-0"
                style={{ color: accentColor }}
              />
            ) : !hasTrack ? (
              <span className="text-[12px] text-[var(--ink-muted)]">Nothing playing</span>
            ) : null}
          </button>
        </div>

        <form
          onSubmit={(event) => void handleCustomSubmit(event)}
          className="mt-2 flex items-center gap-2 border-t border-[var(--hairline)] px-1 pt-2.5"
        >
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={SLEEP_TIMER_MAX_MINUTES}
            value={customMinutes}
            onChange={(event) => {
              setCustomMinutes(event.target.value);
              if (inputError) setInputError(null);
            }}
            placeholder="Custom minutes"
            aria-label="Custom minutes"
            className={cn(
              'min-w-0 flex-1 rounded-full bg-[var(--surface-control)] px-3.5 text-white tabular-nums outline-none transition-shadow placeholder:text-[var(--ink-muted)] focus-visible:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
              isPhone ? 'h-10 px-4 text-[16px]' : 'h-8 text-xs',
            )}
          />
          <button
            type="submit"
            disabled={sleepTimer.pending || customMinutes.trim().length === 0}
            className={cn(
              'tactile-press shrink-0 cursor-pointer rounded-full bg-white px-4 text-xs font-semibold text-[#09090b] transition-colors hover:bg-[var(--accent-cta-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:pointer-events-none disabled:opacity-35',
              isPhone ? 'h-10 px-5 text-[14px]' : 'h-8',
            )}
          >
            Set
          </button>
        </form>

        {errorText && (
          <p role="alert" className="mt-2 px-1 text-[12px] text-[var(--danger)]">
            {errorText}
          </p>
        )}
      </div>
    </>
  );
});

export const SleepTimerPopover = memo(function SleepTimerPopover({
  open,
  onClose,
  anchorRef,
  sideOffset,
  align = 'end',
  sleepTimer,
  hasTrack,
  accentColor,
}: SleepTimerPopoverProps) {
  const isPhone = useIsPhone();
  // Typed minutes are still there after closing and opening it again.
  const [customMinutes, setCustomMinutes] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const body = open && (
    <SleepTimerPopoverBody
      isPhone={isPhone}
      onClose={onClose}
      sleepTimer={sleepTimer}
      hasTrack={hasTrack}
      accentColor={accentColor}
      customMinutes={customMinutes}
      setCustomMinutes={setCustomMinutes}
      inputError={inputError}
      setInputError={setInputError}
    />
  );

  if (isPhone) {
    return (
      <Sheet
        open={open}
        onClose={onClose}
        title="Sleep timer"
        header={
          <div className="mb-3 flex items-center gap-2.5">
            <SleepTimerIcon
              bold={sleepTimer.active}
              className="h-5 w-5 shrink-0"
            />
            <span className="text-[16px] font-semibold tracking-tight text-white">
              Sleep timer
            </span>
          </div>
        }
      >
        {body}
      </Sheet>
    );
  }

  return (
    <PopoverSurface
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      sideOffset={sideOffset}
      preferredWidth={276}
      align={align}
      role="dialog"
      aria-label="Sleep timer"
      className="flex flex-col overflow-hidden"
    >
      {body}
    </PopoverSurface>
  );
});
