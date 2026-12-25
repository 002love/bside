import { useMemo } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { usePlayerState } from '@/headless';
import { samePlace } from '@/lib/libraryApi';

export interface Play {
  /** Music comes from this account's player right now. */
  isPlaying: boolean;
  /** The song in the player, playing or not. */
  isSong: (songUri: string) => boolean;
  /** The player goes through this album, playlist or artist. */
  isFrom: (uri: string) => boolean;
  /** Plays an album, a playlist, an artist or Liked Songs. Pauses and goes on if it is on already. */
  playThing: (uri: string) => void;
  /** Plays a song and what follows it in `contextUri`. Pauses and goes on if it is on already. */
  playSong: (songUri: string, contextUri: string | null) => void;
  addToQueue: (songUri: string) => void;
}

/** Playing from any page of the library. Errors show in the player bar. */
export function usePlay(): Play {
  const { selfUri } = useLibraryNav();
  const player = usePlayerState();
  const { play, togglePlay, addToQueue } = player;
  const isPlaying = player.isPlaying && !player.isPaused;
  const currentUri = player.track?.uri ?? null;
  const contextUri = player.context?.uri ?? null;

  return useMemo(() => {
    const isSong = (uri: string) => uri !== '' && uri === currentUri;
    const isFrom = (uri: string) => contextUri !== null && samePlace(uri, contextUri, selfUri);
    return {
      isPlaying,
      isSong,
      isFrom,
      playThing: (uri) => {
        if (isFrom(uri)) void togglePlay();
        else void play({ context_uri: uri });
      },
      playSong: (uri, from) => {
        // What plays shows a pause button everywhere. In a Jam it comes without its album, and
        // starting it again would do so for everyone.
        if (isSong(uri) && (isPlaying || from === null || isFrom(from))) void togglePlay();
        else if (from === null) void play({ track_uri: uri });
        else void play({ context_uri: from, skip_to_uri: uri });
      },
      addToQueue: (uri) => void addToQueue(uri),
    };
  }, [isPlaying, currentUri, contextUri, selfUri, play, togglePlay, addToQueue]);
}
