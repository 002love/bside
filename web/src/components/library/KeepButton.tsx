import { tellProblem } from '@/components/library/edit/notice';
import { CheckSign, PlusSign } from '@/components/library/edit/SaveButton';
import { useKept, type Thing } from '@/components/library/useThingEntries';
import { keepLabel } from '@/components/library/words';
import { keepThing } from '@/lib/libraryEdits';
import { cn } from '@/lib/utils';

/**
 * The plus on the page of an album, an artist or a playlist of somebody. A press puts it into the
 * library and makes it a check, and another one takes it out again. Nothing for one's own.
 */
export function KeepButton({ thing }: { thing: Thing }) {
  const { canKeep, isKept } = useKept(thing);
  if (!canKeep || isKept === null) return null;
  const label = keepLabel(thing.uri, isKept);
  const Sign = isKept ? CheckSign : PlusSign;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => void keepThing(thing, !isKept).catch(tellProblem)}
      className={cn(
        'tactile-press inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center focus-visible:rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
        isKept ? 'text-[var(--accent-ember)]' : 'text-[var(--ink-secondary)] hover:text-white',
      )}
    >
      <Sign className="h-6 w-6" />
    </button>
  );
}
