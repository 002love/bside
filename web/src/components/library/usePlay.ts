import { useMemo } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { usePlayerState } from '@/headless';
import { useOptionalJamState } from '@/hooks/jamContext';
import { jamButtons } from '@/lib/jamApi';
import { samePlace } from '@/lib/libraryApi';
import { isDjVoiceClip, isLikedSongsContext } from '@/lib/utils';

export interface Play {
  /** Music comes from this account's player right now. */
  isPlaying: boolean;
  /** Spotify's DJ is actively speaking a voice break right now. */
  isDjSpeaking: boolean;
  /** Whether playback can be switched to another song, album or playlist (false for restricted Jam guests). */
  canControl: boolean;
  /** True when currently following someone else's Jam as a member. */
  isJamMember: boolean;
  /** The song in the player, playing or not. */
  isSong: (songUri: string) => boolean;
  /** The player goes through this album, playlist or artist. */
  isFrom: (uri: string) => boolean;
  /** Plays an album, a playlist, an artist or Liked Songs. Pauses and goes on if it is on already. */
  playThing: (uri: string) => void;
  /** Plays a song and what follows it in `contextUri`. Pauses and goes on if it is on already. */
  playSong: (songUri: string, contextUri: string | null, positionMs?: number) => void;
  addToQueue: (songUri: string) => void;
}

/** Playing from any page of the library. Errors show in the player bar. */
export function usePlay(): Play {
  const { selfUri } = useLibraryNav();
  const player = usePlayerState();
  const jamState = useOptionalJamState();
  const sharedJam = jamState && jamButtons(jamState).areForEveryone ? jamState : null;
  const canControl = sharedJam ? sharedJam.can_control : true;
  const isJamMember = Boolean(sharedJam && sharedJam.role === 'member');
  const { play, togglePlay, addToQueue } = player;
  const isPlaying = player.isPlaying && !player.isPaused;
  const currentUri = (sharedJam ? sharedJam.track?.uri : null) ?? player.track?.uri ?? null;
  const contextUri = isJamMember
    ? (sharedJam?.context?.uri ?? null)
    : (player.context?.uri ?? null);
  const isDjSpeaking = isPlaying && isDjVoiceClip(currentUri);

  return useMemo(() => {
    const isSong = (uri: string) => uri !== '' && uri === currentUri;
    const isFrom = (uri: string) => contextUri !== null && samePlace(uri, contextUri, selfUri);
    return {
      isPlaying,
      isDjSpeaking,
      canControl,
      isJamMember,
      isSong,
      isFrom,
      playThing: (uri) => {
        if (isFrom(uri)) void togglePlay();
        else if (canControl && !(isJamMember && isLikedSongsContext(null, uri))) {
          void play({ context_uri: uri });
        }
      },
      playSong: (uri, from, positionMs) => {
        const start = positionMs === undefined ? {} : { position_ms: positionMs };
        // The song in the player is marked current everywhere. Pausing and resuming it keeps its
        // own queue and Jam instead of replacing them with whichever list it was seen in.
        if (isSong(uri)) void togglePlay();
        else if (!canControl) return;
        else if (from === null || (isJamMember && isLikedSongsContext(null, from))) {
          void play({ track_uri: uri, ...start });
        } else if (uri.startsWith('spotify:episode:')) {
          // A device that refuses a show context can still play the episode on its own.
          void play({ context_uri: from, track_uri: uri, ...start });
        } else {
          void play({ context_uri: from, skip_to_uri: uri });
        }
      },
      addToQueue: (uri) => void addToQueue(uri),
    };
  }, [
    isPlaying,
    isDjSpeaking,
    canControl,
    isJamMember,
    currentUri,
    contextUri,
    selfUri,
    play,
    togglePlay,
    addToQueue,
  ]);
}
