import { createOpened } from '@/components/library/edit/opened';
import type { DjMood } from '@/types/dj';
import type { LibraryFolder, PlaylistCard } from '@/types/library';

/** What `PlaylistDialogs` asks for. */
export type Question =
  | {
      kind: 'new-playlist';
      folder: string | null;
      song: { uri: string; name: string } | null;
      /** Addresses of many songs that go into it. */
      mix?: readonly string[];
      /** What it could be called. */
      name?: string;
    }
  | { kind: 'rename-playlist'; playlist: Pick<PlaylistCard, 'uri' | 'name'> }
  | { kind: 'delete-playlist'; playlist: Pick<PlaylistCard, 'uri' | 'name'> }
  | { kind: 'new-folder' }
  | { kind: 'rename-folder'; folder: Pick<LibraryFolder, 'id' | 'name'> }
  | { kind: 'delete-folder'; folder: Pick<LibraryFolder, 'id' | 'name'> }
  | { kind: 'delete-mood'; mood: Pick<DjMood, 'id' | 'name'> };

export const question = createOpened<Question>();

/**
 * Asks for a name and makes a playlist, in `folder` and with `song` or all songs of a `mix` in it if
 * they are given.
 */
export const askNewPlaylist = ({
  folder = null,
  song = null,
  ...rest
}: {
  folder?: string | null;
  song?: { uri: string; name: string } | null;
  mix?: readonly string[];
  name?: string;
} = {}): void => question.open({ kind: 'new-playlist', folder, song, ...rest });

export const askRenamePlaylist = (playlist: Pick<PlaylistCard, 'uri' | 'name'>): void =>
  question.open({ kind: 'rename-playlist', playlist });

/** The page of the playlist is left as well when it was deleted. */
export const askDeletePlaylist = (playlist: Pick<PlaylistCard, 'uri' | 'name'>): void =>
  question.open({ kind: 'delete-playlist', playlist });

export const askNewFolder = (): void => question.open({ kind: 'new-folder' });

export const askRenameFolder = (folder: Pick<LibraryFolder, 'id' | 'name'>): void =>
  question.open({ kind: 'rename-folder', folder });

export const askDeleteFolder = (folder: Pick<LibraryFolder, 'id' | 'name'>): void =>
  question.open({ kind: 'delete-folder', folder });

export const askDeleteMood = (mood: Pick<DjMood, 'id' | 'name'>): void =>
  question.open({ kind: 'delete-mood', mood });
