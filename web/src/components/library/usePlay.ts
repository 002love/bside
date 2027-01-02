import { useMemo } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { useJamPlayback, type JamPlayback } from '@/hooks/jamContext';
import {
  statusOf,
  usePlayerCommands,
  usePlayerNow,
  usePlayerSelector,
  type PlaybackMatchStatus,
  type PlayerView,
} from '@/hooks/usePlayerSelector';
import { samePlace } from '@/lib/libraryApi';
import { isDjVoiceClip, isLikedSongsContext } from '@/lib/utils';

export interface PlayActions {
  /** Whether playback can be switched to another song, album or playlist (false for restricted Jam guests). */
  canControl: boolean;
  /** True when currently following someone else's Jam as a member. */
  isJamMember: boolean;
  /** Whether music comes from this account's player at the moment it is called. */
  isPlayingNow: () => boolean;
  /** Whether it is the song in the player at the moment it is called, playing or not. */
  isSongNow: (songUri: string) => boolean;
  /** Whether the player goes through this album, playlist or artist at the moment it is called. */
  isFromNow: (uri: string) => boolean;
  /** Plays an album, a playlist, an artist or Liked Songs. Pauses and goes on if it is on already. */
  playThing: (uri: string) => void;
  /** Plays a song and what follows it in `contextUri`. Pauses and goes on if it is on already. */
  playSong: (songUri: string, contextUri: string | null, positionMs?: number) => void;
  addToQueue: (songUri: string) => void;
}

export interface Play
  extends Pick<
    PlayActions,
    'canControl' | 'isJamMember' | 'playThing' | 'playSong' | 'addToQueue'
  > {
  /** Music comes from this account's player right now. */
  isPlaying: boolean;
  /** Spotify's DJ is actively speaking a voice break right now. */
  isDjSpeaking: boolean;
  /** The song in the player, playing or not. */
  isSong: (songUri: string) => boolean;
  /** The player goes through this album, playlist or artist. */
  isFrom: (uri: string) => boolean;
}

/** In a Jam everybody has its song, also while the own player is still on its way there. */
const songOf = (view: PlayerView, jam: JamPlayback | null) => jam?.trackUri ?? view.trackUri;
const placeOf = (view: PlayerView, jam: JamPlayback | null) =>
  jam?.isMember ? jam.contextUri : view.contextUri;

const isSongOf = (uri: string, view: PlayerView, jam: JamPlayback | null) =>
  uri !== '' && uri === songOf(view, jam);
const isPlaceOf = (
  uri: string,
  view: PlayerView,
  jam: JamPlayback | null,
  selfUri: string | null,
) => {
  const place = placeOf(view, jam);
  return place !== null && samePlace(uri, place, selfUri);
};

/**
 * Playing from any page of the library, without being drawn again by the player: whoever shows
 * whether something is on asks for just that, with `useSongStatus` or `useThingStatus`. Errors show
 * in the player bar.
 */
export function usePlayActions(): PlayActions {
  const { selfUri } = useLibraryNav();
  const { play, togglePlay, addToQueue } = usePlayerCommands();
  const now = usePlayerNow();
  const jam = useJamPlayback();
  return useMemo(() => {
    const canControl = jam?.canControl ?? true;
    const isJamMember = jam?.isMember ?? false;
    const isSongNow = (uri: string) => isSongOf(uri, now(), jam);
    const isFromNow = (uri: string) => isPlaceOf(uri, now(), jam, selfUri);
    return {
      canControl,
      isJamMember,
      isPlayingNow: () => now().isPlaying,
      isSongNow,
      isFromNow,
      playThing: (uri) => {
        if (isFromNow(uri)) void togglePlay();
        else if (canControl && !(isJamMember && isLikedSongsContext(null, uri))) {
          void play({ context_uri: uri });
        }
      },
      playSong: (uri, from, positionMs) => {
        const start = positionMs === undefined ? {} : { position_ms: positionMs };
        // The song in the player is marked current everywhere. Pausing and resuming it keeps its
        // own queue and Jam instead of replacing them with whichever list it was seen in.
        if (isSongNow(uri)) void togglePlay();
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
  }, [jam, now, selfUri, play, togglePlay, addToQueue]);
}

/** Whether a song is in the player. Draws again only when that changes. */
export function useSongStatus(songUri: string | null): PlaybackMatchStatus {
  const jam = useJamPlayback();
  return usePlayerSelector(
    (view) => statusOf(songUri !== null && isSongOf(songUri, view, jam), view.isPlaying),
    Boolean(songUri),
  );
}

/** Whether the player goes through an album, a playlist or an artist. Draws again only when that changes. */
export function useThingStatus(uri: string | null): PlaybackMatchStatus {
  const { selfUri } = useLibraryNav();
  const jam = useJamPlayback();
  return usePlayerSelector(
    (view) => statusOf(uri !== null && isPlaceOf(uri, view, jam, selfUri), view.isPlaying),
    Boolean(uri),
  );
}

/** Whether music comes from one of them, as from the playlists of a folder. */
export function useIsAnyOn(uris: readonly string[]): boolean {
  const { selfUri } = useLibraryNav();
  const jam = useJamPlayback();
  return usePlayerSelector(
    (view) => view.isPlaying && uris.some((uri) => isPlaceOf(uri, view, jam, selfUri)),
    uris.length > 0,
  );
}

/** Whether the DJ speaks right now. Only for what shows the DJ. */
export function useIsDjSpeaking(isAsked: boolean): boolean {
  const jam = useJamPlayback();
  return usePlayerSelector(
    (view) => isAsked && view.isPlaying && isDjVoiceClip(songOf(view, jam)),
    isAsked,
  );
}

/** Whether music comes from the player. Only for what has to show it. */
export function useIsPlaying(isAsked = true): boolean {
  return usePlayerSelector((view) => isAsked && view.isPlaying, isAsked);
}

/**
 * All of it at once, for a page that is about what plays. It is drawn with every new song, so lists
 * and covers use `usePlayActions` and ask for their own status.
 */
export function usePlay(): Play {
  const { selfUri } = useLibraryNav();
  const jam = useJamPlayback();
  const actions = usePlayActions();
  const isPlaying = usePlayerSelector((view) => view.isPlaying);
  const currentUri = usePlayerSelector((view) => songOf(view, jam));
  const contextUri = usePlayerSelector((view) => placeOf(view, jam));
  return useMemo(() => {
    const { canControl, isJamMember, playThing, playSong, addToQueue } = actions;
    return {
      isPlaying,
      isDjSpeaking: isPlaying && isDjVoiceClip(currentUri),
      canControl,
      isJamMember,
      isSong: (uri) => uri !== '' && uri === currentUri,
      isFrom: (uri) => contextUri !== null && samePlace(uri, contextUri, selfUri),
      playThing,
      playSong,
      addToQueue,
    };
  }, [actions, isPlaying, currentUri, contextUri, selfUri]);
}
