import { createOpened } from '@/components/library/edit/opened';
import type { LibraryFolder, PlaylistCard } from '@/types/library';

/** What `PlaylistDialogs` asks for. */
export type Question =
  | { kind: 'new-playlist'; folder: string | null; song: { uri: string; name: string } | null }
  | { kind: 'rename-playlist'; playlist: Pick<PlaylistCard, 'uri' | 'name'> }
  | { kind: 'delete-playlist'; playlist: Pick<PlaylistCard, 'uri' | 'name'> }
  | { kind: 'new-folder' }
  | { kind: 'rename-folder'; folder: Pick<LibraryFolder, 'id' | 'name'> }
  | { kind: 'delete-folder'; folder: Pick<LibraryFolder, 'id' | 'name'> };

export const question = createOpened<Question>();

/** Asks for a name and makes a playlist, in `folder` and with `song` in it if they are given. */
export const askNewPlaylist = ({
  folder = null,
  song = null,
}: { folder?: string | null; song?: { uri: string; name: string } | null } = {}): void =>
  question.open({ kind: 'new-playlist', folder, song });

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
