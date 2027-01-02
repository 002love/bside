import { Copy, ExternalLink, ListVideo, MicVocal, Pause, Play, Users } from 'lucide-react';
import { tell, tellProblem } from '@/components/library/edit/notice';
import { usePlaylistActions } from '@/components/library/edit/playlistActions';
import { CheckSign, PlusSign } from '@/components/library/edit/SaveButton';
import { noteGlimpse } from '@/components/library/glimpse';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { radioEntry } from '@/components/library/radioEntry';
import { ThingArt, type ThingArtKind } from '@/components/library/ThingArt';
import { useAnswer } from '@/components/library/useAnswer';
import { usePlayActions, useSongStatus, useThingStatus } from '@/components/library/usePlay';
import { keptText, keepLabel, queuedText } from '@/components/library/words';
import { ContextMenu, type ContextMenuEntry } from '@/components/ui/ContextMenu';
import { usePlayerCommands } from '@/hooks/usePlayerSelector';
import { copyText } from '@/lib/clipboard';
import { allPlaylists, isLibrary, isSaved, LIBRARY_URL, SAVED_URL } from '@/lib/libraryApi';
import { keepThing, plainCard, type Keepable } from '@/lib/libraryEdits';
import { spotifyUriToUrl } from '@/lib/utils';
import { DJ_URI, LIKED_SONGS_URI, type Episode, type PlaylistCard } from '@/types/library';

const LIKED_SONGS_URL = 'https://open.spotify.com/collection/tracks';
const MOST_ARTISTS = 3;

/** An album, an artist, a playlist, Liked Songs, the DJ or a person, wherever it is shown. */
export interface Thing extends Keepable {
  /** What phones show below its name. Otherwise that is who made it. */
  detail?: string;
  episode?: Episode;
  /** Whether the account keeps it, if its own page says so. Otherwise the library is asked. */
  isKept?: boolean;
  /** Its page is on the screen, which has a button to play it. */
  isPage?: boolean;
}

export interface Kept {
  /** Not for own playlists, Liked Songs and the DJ, which are always there, and not for people. */
  canKeep: boolean;
  /** Null while that is not known. */
  isKept: boolean | null;
  /** What is known of it, if it is a playlist. */
  card: PlaylistCard | null;
}

const isPlaylist = (uri: string) => uri.startsWith('spotify:playlist:');
const isArtist = (uri: string) => uri.startsWith('spotify:artist:');
const isPerson = (uri: string) => uri.startsWith('spotify:user:');
/** They are always in the library, or never. */
const isFixed = (uri: string) => uri === LIKED_SONGS_URI || uri === DJ_URI || isPerson(uri);

/** Whether an album, an artist or a playlist of somebody is in the library of the account. */
export function useKept(thing: Thing): Kept {
  const { uri, playlist, isKept: known } = thing;
  const isList = playlist !== undefined || isPlaylist(uri);
  const { data: library } = useAnswer(isList ? LIBRARY_URL : null, isLibrary);
  const needsSaved = known === undefined && !isFixed(uri) && !isList;
  const { data: saved } = useAnswer(needsSaved ? SAVED_URL : null, isSaved);
  if (isFixed(uri)) return { canKeep: false, isKept: null, card: null };
  if (isList) {
    const inLibrary = library && allPlaylists(library.entries).find((card) => card.uri === uri);
    const card = playlist ?? inLibrary ?? (library ? plainCard(thing) : null);
    return {
      canKeep: card !== null && !card.is_own,
      isKept: known ?? (library ? inLibrary !== undefined : null),
      card,
    };
  }
  const kept = saved && (isArtist(uri) ? saved.artists : saved.albums);
  return {
    canKeep: true,
    isKept: known ?? (kept ? kept.some((card) => card.uri === uri) : null),
    card: null,
  };
}

/**
 * What can be done with something, the same entries wherever it is shown: play it, keep it, arrange
 * it, go on from it, share it. Only those that are possible.
 */
export function useThingEntries(thing: Thing): ContextMenuEntry[] {
  const { uri, name, artists, episode, isPage = false } = thing;
  const { open, showRebuilt } = useLibraryNav();
  const { queueAll } = usePlayerCommands();
  const { canControl, isJamMember, playThing, playSong } = usePlayActions();
  const songStatus = useSongStatus(episode ? uri : null);
  const thingStatus = useThingStatus(episode ? null : uri);
  const { canKeep, isKept, card } = useKept(thing);
  const playlistActions = usePlaylistActions();

  const isLiked = uri === LIKED_SONGS_URI;
  const isDj = uri === DJ_URI;
  const podcast = Boolean(episode) || uri.startsWith('spotify:show:');
  const isEmpty = card?.total_songs === 0 || episode?.playable === false;
  const url = isLiked ? LIKED_SONGS_URL : spotifyUriToUrl(uri);
  const actions = card ? playlistActions(card).filter((entry) => entry.type === 'item') : [];

  const listening: ContextMenuEntry[] = [];
  if (!isPage && !isEmpty) {
    const status = episode ? songStatus : thingStatus;
    const current = status !== 'none';
    const isOn = status === 'playing';
    listening.push({
      type: 'item',
      id: 'play-pause',
      label: isOn ? 'Pause' : 'Play',
      icon: isOn ? <Pause className="fill-current" /> : <Play className="fill-current" />,
      disabled: (!canControl && !current) || (isJamMember && isLiked),
      onSelect: () => episode ? playSong(uri, episode.show?.uri ?? null, episode.resume_ms) : playThing(uri),
    });
  }
  if (!podcast && !isEmpty && !isDj && !isArtist(uri) && !isPerson(uri)) {
    listening.push({
      type: 'item',
      id: 'add-to-queue',
      label: 'Add to queue',
      icon: <ListVideo />,
      disabled: !canControl || (isJamMember && isLiked),
      onSelect: () => {
        void queueAll(uri).then((done) => done && tell(queuedText(done)));
      },
    });
  }
  if (canKeep) {
    listening.push({
      type: 'item',
      id: 'keep',
      label: keepLabel(uri, isKept === true),
      icon: isKept ? <CheckSign className="text-[var(--accent-ember)]" /> : <PlusSign />,
      disabled: isKept === null,
      onSelect: () => {
        keepThing(thing, !isKept).then(() => tell(keptText(uri, name, !isKept)), tellProblem);
      },
    });
  }

  const leading: ContextMenuEntry[] = (artists ?? [])
    .filter((artist) => artist.uri && artist.name)
    .slice(0, MOST_ARTISTS)
    .map((artist) => ({
      type: 'item',
      id: `open-${artist.uri}`,
      label: `Go to ${artist.name}`,
      icon: <MicVocal />,
      onSelect: () => {
        noteGlimpse(artist.uri, artist);
        open(artist.uri);
      },
    }));
  if (!isEmpty && isPlaylist(uri)) leading.push(...radioEntry(uri, open));
  if (episode?.show) {
    const show = episode.show;
    leading.push({
      type: 'item', id: 'show', label: 'Go to show', icon: <MicVocal />,
      onSelect: () => open(show.uri),
    });
  }
  // Only public playlists and albums have a list of friends' plays.
  if (!podcast && !isLiked && !card?.is_blend && !isArtist(uri) && !isPerson(uri)) {
    leading.push({
      type: 'item',
      id: 'rebuilt',
      label: 'What friends played from it',
      icon: <Users />,
      onSelect: () => showRebuilt(uri),
    });
  }

  const sharing: ContextMenuEntry[] = [];
  if (url) {
    sharing.push({
      type: 'item',
      id: 'open-spotify',
      label: isPerson(uri) ? 'Open profile in Spotify' : 'Open in Spotify',
      icon: <ExternalLink />,
      onSelect: () => window.open(url, '_blank', 'noopener,noreferrer'),
    });
  }
  if (url && !isLiked) {
    sharing.push({
      type: 'item',
      id: 'copy-link',
      label: isPerson(uri) ? 'Copy link to profile' : 'Copy link',
      icon: <Copy />,
      onSelect: () => void copyText(url),
    });
  }

  return [
    listening,
    actions.filter((entry) => !entry.destructive),
    leading,
    sharing,
    // Deleting comes last.
    actions.filter((entry) => entry.destructive),
  ]
    .filter((group) => group.length > 0)
    .flatMap((group, index): ContextMenuEntry[] =>
      index === 0 ? group : [{ type: 'divider', id: `divider-${index}` }, ...group],
    );
}

function artKind(uri: string): ThingArtKind {
  if (uri === LIKED_SONGS_URI) return 'liked';
  if (uri === DJ_URI) return 'dj';
  if (isPlaylist(uri)) return 'playlist';
  return isArtist(uri) ? 'artist' : 'album';
}

/** The menu of a thing. It only asks what the entries depend on once it is there. */
export function ThingContextMenu({
  thing,
  ...place
}: {
  thing: Thing;
  open: boolean;
  x: number;
  y: number;
  onClose: () => void;
  onExitComplete?: () => void;
  takesFocus?: boolean;
}) {
  const items = useThingEntries(thing);
  const { uri, name, detail, artists, imageUrl } = thing;
  const makers = artists?.map((artist) => artist.name).join(', ');
  return (
    <ContextMenu
      {...place}
      items={items}
      subject={{
        name,
        detail: detail ?? makers,
        art: <ThingArt kind={artKind(uri)} imageUrl={imageUrl} className="h-full w-full" />,
      }}
    />
  );
}
