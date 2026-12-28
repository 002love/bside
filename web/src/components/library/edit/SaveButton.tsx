import { memo, type MouseEvent } from 'react';
import { tellProblem } from '@/components/library/edit/notice';
import { openPicker } from '@/components/library/edit/picker';
import { findOutHeld, heldSong, useHeldSong } from '@/lib/heldSongs';
import { saveSong } from '@/lib/libraryEdits';
import { useSavedSong } from '@/lib/savedSongs';
import { cn } from '@/lib/utils';

export interface SaveButtonProps {
  song: { uri: string; name: string; artistNames?: string | null; coverUrl?: string | null };
  /** What the list says that the song comes from. Null where nothing says so: it is looked up then. */
  isSaved?: boolean | null;
  /** The list it is in is a playlist of one's own, so nobody has to be asked. */
  isInPlaylist?: boolean;
  className?: string;
  /** Rows show the plus under the pointer only. The check is always there. */
  plusClassName?: string;
}

function sameSaveSong(a: SaveButtonProps['song'], b: SaveButtonProps['song']): boolean {
  return (
    a.uri === b.uri &&
    a.name === b.name &&
    a.artistNames === b.artistNames &&
    a.coverUrl === b.coverUrl
  );
}

/**
 * The plus next to a song. The first press puts it into Liked Songs and makes it a check, and the
 * check opens the picker with all playlists. A song that is in any own playlist has the check from
 * the start. Nothing for files and podcasts, which Spotify does not keep there.
 */
export const SaveButton = memo(function SaveButton({
  song,
  isSaved = null,
  isInPlaylist = false,
  className,
  plusClassName,
}: SaveButtonProps) {
  const isLiked = useSavedSong(song.uri, isSaved);
  const isHeld = useHeldSong(isLiked === false && !isInPlaylist ? song.uri : null);
  if (isLiked === null) return null;
  const isIn = isLiked || isInPlaylist || isHeld;

  const handleClick = async (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const anchor = event.currentTarget;
    // The press can come before it is known whether the song is in a playlist.
    if (isIn || (heldSong(song.uri) === null && (await findOutHeld(song.uri)))) {
      openPicker({
        songUri: song.uri,
        songName: song.name,
        artistNames: song.artistNames,
        coverUrl: song.coverUrl,
        anchor,
      });
    } else {
      saveSong(song.uri, true).catch(tellProblem);
    }
  };

  return (
    <button
      type="button"
      aria-label={isIn ? `Choose playlists for ${song.name}` : `Save ${song.name} to Liked Songs`}
      aria-haspopup={isIn ? 'dialog' : undefined}
      title={isIn ? 'Add to playlist' : 'Save to Liked Songs'}
      onClick={(event) => void handleClick(event)}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        // The picture is small and the place to press is not.
        'relative inline-flex shrink-0 cursor-pointer items-center justify-center after:absolute after:-inset-2.5 after:content-[""] focus-visible:rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
        isIn ? 'text-[var(--accent-ember)]' : 'text-[var(--ink-secondary)] hover:text-white',
        !isIn && plusClassName,
        className,
      )}
    >
      {isIn ? <CheckSign /> : <PlusSign />}
    </button>
  );
}, (prev, next) =>
  sameSaveSong(prev.song, next.song) &&
  prev.isSaved === next.isSaved &&
  prev.isInPlaylist === next.isInPlaylist &&
  prev.className === next.className &&
  prev.plusClassName === next.plusClassName);

/**
 * The same in a row, which needs the class `group`: the plus is there under the pointer and with
 * the focus. It keeps its place, so nothing moves when it comes.
 */
export const RowSaveButton = memo(function RowSaveButton({ song }: Pick<SaveButtonProps, 'song'>) {
  return (
    <span data-row-save="" className="flex w-[18px] shrink-0">
      <SaveButton
        song={song}
        plusClassName="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
      />
    </span>
  );
}, (prev, next) => sameSaveSong(prev.song, next.song));

const SIGN = 'h-[18px] w-[18px]';

/** In Liked Songs or in a playlist. Takes the color of its text. */
export function CheckSign({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={cn(SIGN, className)}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10.5" fill="currentColor" />
      <path d="m7.6 12.4 3 3 5.8-6.4" stroke="#0b0b0e" strokeWidth="2.4" />
    </svg>
  );
}

export function PlusSign({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={cn(SIGN, className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="9.7" />
      <path d="M12 7.8v8.4M7.8 12h8.4" />
    </svg>
  );
}
