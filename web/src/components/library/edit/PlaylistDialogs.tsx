import { useEffect, useRef, useState } from 'react';
import { JamDialog } from '@/components/jam/JamDialog';
import { question, type Question } from '@/components/library/edit/dialogs';
import { changeProblem, tell, tellProblem } from '@/components/library/edit/notice';
import {
  DeleteDialog,
  NameDialog,
  type DialogState,
} from '@/components/library/edit/playlistDialogParts';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { songCount } from '@/components/library/words';
import { deleteMood } from '@/lib/djApi';
import { isPlaylistDetails, playlistUrl } from '@/lib/libraryApi';
import {
  addSongs,
  createFolder,
  createPlaylist,
  deleteFolder,
  deletePlaylist,
  renameFolder,
  renamePlaylist,
} from '@/lib/libraryEdits';
import { changeResource } from '@/lib/resourceCache';

/** Asks for the name of a playlist or a folder, and before something is deleted. See `dialogs.ts`. */
export function PlaylistDialogs() {
  const asked = question.use();
  // Another question starts from the beginning, even while the last one is fading out.
  const [shown, setShown] = useState({ asked, number: 0 });
  if (shown.asked !== asked) setShown({ asked, number: shown.number + 1 });
  return (
    <JamDialog open={asked !== null} onClose={question.close}>
      {asked && <Asked key={shown.number} asked={asked} />}
    </JamDialog>
  );
}

/** Renames it on its own page as well, which does not read the name from the library. */
const showName = (uri: string, name: string) =>
  changeResource(playlistUrl(uri), isPlaylistDetails, (playlist) => ({ ...playlist, name }));

function Asked({ asked }: { asked: Question }) {
  const { open, leave } = useLibraryNav();
  const [{ isBusy, problem }, setState] = useState<DialogState>({ isBusy: false, problem: null });
  /** The new playlist, if it is there but the song did not get into it. */
  const [made, setMade] = useState<{ uri: string; name: string } | null>(null);

  const [focusBefore] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      // It opens without a button of its own to go back to, and would leave the focus nowhere.
      const isNowhere = !document.activeElement || document.activeElement === document.body;
      if (isNowhere && focusBefore instanceof HTMLElement) focusBefore.focus();
    },
    [focusBefore],
  );

  // Whoever closes it while it is working still wants to know if that failed.
  const current = question.use();
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = current === asked;
  }, [current, asked]);
  useEffect(
    () => () => {
      isOpen.current = false;
    },
    [],
  );

  const send = async (change: () => Promise<void>) => {
    setState({ isBusy: true, problem: null });
    try {
      await change();
      if (isOpen.current) question.close();
    } catch (err) {
      if (isOpen.current) setState({ isBusy: false, problem: changeProblem(err) });
      else tellProblem(err);
    }
  };
  const rest = { isBusy, problem, onCancel: question.close };

  switch (asked.kind) {
    case 'new-playlist': {
      const { folder, song, mix = [], name: nameBefore } = asked;
      const songs = song ? [song.uri] : mix;
      const create = async (name: string) => {
        const playlist = made ?? (await createPlaylist(name, folder));
        if (songs.length > 0) {
          setMade(playlist);
          await addSongs(playlist.uri, songs);
          tell(song ? `Added to ${playlist.name}` : `Saved as ${playlist.name}`);
        } else if (isOpen.current) open(playlist.uri);
      };
      const what = song ? song.name : songCount(mix.length);
      return (
        <NameDialog
          {...rest}
          title="New playlist"
          name={nameBefore}
          hint={
            songs.length === 0
              ? undefined
              : made
                ? `The playlist is there, but ${song ? `${what} is` : 'the songs are'} not in it yet.`
                : `It starts with ${what}.`
          }
          isFixed={made !== null}
          action={made ? 'Try again' : 'Create'}
          cancel={made ? 'Close' : undefined}
          onSend={(name) => void send(() => create(name))}
        />
      );
    }
    case 'rename-playlist': {
      const { uri, name: nameBefore } = asked.playlist;
      const rename = async (name: string) => {
        if (name === nameBefore) return;
        showName(uri, name);
        try {
          await renamePlaylist(uri, name);
        } catch (err) {
          showName(uri, nameBefore);
          throw err;
        }
      };
      return (
        <NameDialog
          {...rest}
          title="Rename playlist"
          name={nameBefore}
          action="Rename"
          onSend={(name) => void send(() => rename(name))}
        />
      );
    }
    case 'delete-playlist': {
      const { uri, name } = asked.playlist;
      const remove = async () => {
        await deletePlaylist(uri);
        leave?.(uri);
      };
      return (
        <DeleteDialog {...rest} name={name} onSend={() => void send(remove)}>
          It will be gone from your Spotify account too.
        </DeleteDialog>
      );
    }
    case 'new-folder':
      return (
        <NameDialog
          {...rest}
          title="New folder"
          action="Create"
          onSend={(name) => void send(() => createFolder(name).then(() => {}))}
        />
      );
    case 'rename-folder': {
      const { id, name: nameBefore } = asked.folder;
      return (
        <NameDialog
          {...rest}
          title="Rename folder"
          name={nameBefore}
          action="Rename"
          onSend={(name) =>
            void send(async () => {
              if (name !== nameBefore) await renameFolder(id, name);
            })
          }
        />
      );
    }
    case 'delete-folder': {
      const { id, name } = asked.folder;
      return (
        <DeleteDialog {...rest} name={name} onSend={() => void send(() => deleteFolder(id))}>
          The playlists in it stay, and nothing changes in Spotify.
        </DeleteDialog>
      );
    }
    case 'delete-mood': {
      const { id, name } = asked.mood;
      return (
        <DeleteDialog {...rest} name={name} onSend={() => void send(() => deleteMood(id))}>
          The DJ forgets what you wrote for it.
        </DeleteDialog>
      );
    }
  }
}
