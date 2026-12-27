import { MixIcon } from '@/components/playerIcons';
import { tellProblem } from '@/components/library/edit/notice';
import { useCoverAccent } from '@/lib/extractColor';
import { mixPlaylist } from '@/lib/libraryEdits';
import { cn } from '@/lib/utils';
import type { PlaylistCard } from '@/types/library';

/** Lets the songs of a playlist flow into each other, as Spotify mixes them. */
export function MixButton({ playlist, isMixed }: { playlist: PlaylistCard; isMixed: boolean }) {
  const { uri, image_url } = playlist;
  const { accent } = useCoverAccent(image_url, uri);
  return (
    <button
      type="button"
      aria-pressed={isMixed}
      title={isMixed ? 'Turn off Mix' : 'Mix transitions between songs'}
      onClick={() => void mixPlaylist(uri, !isMixed).catch(tellProblem)}
      style={isMixed ? { backgroundColor: image_url ? accent : 'var(--accent-ember)' } : undefined}
      className={cn(
        'tactile-press inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border px-3 text-[14px] font-semibold focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)] focus-visible:outline-none',
        isMixed
          ? 'border-transparent text-black hover:brightness-110'
          : 'border-white/30 text-white hover:border-white/70 hover:bg-white/[0.06]',
      )}
    >
      <MixIcon className="size-5" bold={isMixed} />
      Mix
    </button>
  );
}
