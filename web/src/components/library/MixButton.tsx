import { MixIcon } from '@/components/playerIcons';
import { tellProblem } from '@/components/library/edit/notice';
import { mixPlaylist } from '@/lib/libraryEdits';
import { cn } from '@/lib/utils';

/** Lets the songs of a playlist flow into each other, as Spotify mixes them. */
export function MixButton({ uri, isMixed }: { uri: string; isMixed: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={isMixed}
      title={isMixed ? 'Play the songs one after another' : 'Let the songs flow into each other'}
      onClick={() => void mixPlaylist(uri, !isMixed).catch(tellProblem)}
      className={cn(
        'tactile-press mr-2 flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-[4px] text-[14px] whitespace-nowrap focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none',
        isMixed ? 'text-[var(--accent-ember)]' : 'text-[var(--ink-secondary)] hover:text-white',
      )}
    >
      <MixIcon className="h-[18px] w-[18px]" bold={isMixed} />
      Mix
    </button>
  );
}
