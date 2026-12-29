import { thingKeyOf, type ThingKey } from '@/hooks/useAppRouter';
import { escapeCsvCell } from '@/lib/utils';
import type { RebuiltTrack } from '@/types/api';

/** What "From friends" can be limited to. */
export type RebuiltKind = 'all' | 'playlist' | 'album' | 'private';
export type RebuiltOrder = 'plays' | 'recent' | 'tracks' | 'name';
/** A list beside the open playlist, or covers only. */
export type RebuiltView = 'list' | 'gallery';

export const REBUILT_KINDS: readonly { value: RebuiltKind; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'playlist', label: 'Playlists' },
  { value: 'album', label: 'Albums' },
  { value: 'private', label: 'Private' },
];

export const REBUILT_ORDERS: readonly { value: RebuiltOrder; label: string }[] = [
  { value: 'plays', label: 'Most played' },
  { value: 'recent', label: 'Last played' },
  { value: 'tracks', label: 'Most songs' },
  { value: 'name', label: 'Name' },
];

export const songsText = (count: number) => `${count} ${count === 1 ? 'song' : 'songs'}`;
export const playsText = (count: number) => `${count} ${count === 1 ? 'play' : 'plays'}`;

const OPEN_LABELS: Record<ThingKey, string> = {
  playlist: 'Open playlist',
  album: 'Open album',
  artist: 'Open artist',
  show: 'Open show',
  radio: 'Go to radio',
};

/** The way to the page of what was played, unless Spotify shows it to nobody but its owner. */
export function openLabelOf(contextUri: string | null, isPrivate: boolean): string | null {
  const key = contextUri && !isPrivate ? thingKeyOf(contextUri) : null;
  return key && OPEN_LABELS[key];
}

export function fileNameOf(name: string): string {
  const plain = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return plain || 'playlist';
}

export function asM3u8(title: string, tracks: readonly RebuiltTrack[]): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${title}`];
  for (const track of tracks) {
    const seconds = track.duration_ms ? Math.round(track.duration_ms / 1000) : -1;
    lines.push(`#EXTINF:${seconds},${track.all_artists} - ${track.track_name}`, track.spotify_url);
  }
  return `${lines.join('\n')}\n`;
}

const CSV_HEADER =
  'track_name,artists,album,play_count,duration_ms,release_date,popularity,spotify_url';

export function asCsv(tracks: readonly RebuiltTrack[]): string {
  const rows = tracks.map((track) =>
    [
      escapeCsvCell(track.track_name),
      escapeCsvCell(track.all_artists),
      escapeCsvCell(track.album_name ?? ''),
      String(track.play_count),
      track.duration_ms != null ? String(track.duration_ms) : '',
      escapeCsvCell(track.release_date ?? ''),
      track.popularity != null ? String(track.popularity) : '',
      escapeCsvCell(track.spotify_url),
    ].join(','),
  );
  return `${[CSV_HEADER, ...rows].join('\n')}\n`;
}
