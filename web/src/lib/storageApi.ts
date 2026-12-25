import { requestPlaybackJson } from '@/lib/playerApi';

/** Something bside keeps on the disk only to be faster. */
export interface Kept {
  bytes: number;
  limit_mb: number;
  limits_mb: number[];
}

export type StorageKind = 'songs' | 'pictures';

export interface Storage {
  /** Null where there is no built-in player. */
  songs: Kept | null;
  pictures: Kept;
}

const STORAGE_URL = '/api/storage';

export function fetchStorage(): Promise<Storage> {
  return requestPlaybackJson<Storage>(STORAGE_URL);
}

export function saveStorageLimit(what: StorageKind, limitMb: number): Promise<Storage> {
  return requestPlaybackJson<Storage>(STORAGE_URL, {
    method: 'PATCH',
    body: JSON.stringify(what === 'songs' ? { songs_mb: limitMb } : { pictures_mb: limitMb }),
  });
}

export function clearStorage(what: StorageKind): Promise<Storage> {
  return requestPlaybackJson<Storage>(`${STORAGE_URL}/clear`, {
    method: 'POST',
    body: JSON.stringify({ what }),
  });
}

export function limitLabel(limitMb: number): string {
  return limitMb < 1024 ? `${limitMb} MB` : `${limitMb / 1024} GB`;
}

/** A song of four minutes in the best quality with losses, and without any. */
const SONG_MB = 9.6;
const LOSSLESS_SONG_MB = 30;

function roughly(songs: number): number {
  const step = songs < 20 ? 5 : songs < 200 ? 10 : 50;
  return Math.max(step, Math.round(songs / step) * step);
}

/** What fits, in songs, because nobody thinks in megabytes. */
export function songsThatFit(limitMb: number): string {
  return `Room for about ${roughly(limitMb / SONG_MB)} songs, or ${roughly(limitMb / LOSSLESS_SONG_MB)} in lossless`;
}
