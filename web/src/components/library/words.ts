import type { Playable } from '@/components/library/peopleNow';
import { NO_ANSWER } from '@/lib/noAnswer';
import { formatDuration } from '@/lib/utils';
import type { AlbumKind, LibraryErrorCode } from '@/types/library';

const ALBUM_KINDS: Record<AlbumKind, string> = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
  compilation: 'Compilation',
};

export const albumKind = (kind: AlbumKind): string => ALBUM_KINDS[kind];

export const songCount = (count: number): string =>
  count === 0 ? 'No songs' : `${count.toLocaleString('en-US')} ${count === 1 ? 'song' : 'songs'}`;

export const playCount = (count: number): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'play' : 'plays'}`;

export const monthlyListeners = (count: number): string =>
  `${count.toLocaleString('en-US')} monthly ${count === 1 ? 'listener' : 'listeners'}`;

export const spotifyPlays = (count: number): string => count.toLocaleString('en-US');

/** What went into the queue. Of long playlists only the first songs do. */
export const queuedText = ({ added, total }: { added: number; total: number }): string =>
  added < total
    ? `Added the first ${added.toLocaleString('en-US')} of ${songCount(total)} to the queue`
    : `Added ${songCount(added)} to the queue`;

const canFollow = (uri: string) => uri.startsWith('spotify:artist:') || uri.startsWith('spotify:show:');

/** What a press does with an album, an artist or a playlist of somebody. */
export function keepLabel(uri: string, isKept: boolean): string {
  if (canFollow(uri)) return isKept ? 'Unfollow' : 'Follow';
  if (uri.startsWith('spotify:episode:')) return isKept ? 'Remove from Your episodes' : 'Save to Your episodes';
  return isKept ? 'Remove from your library' : 'Save to your library';
}

/** What it did. */
export function keptText(uri: string, name: string, isKept: boolean): string {
  if (canFollow(uri)) return isKept ? `You follow ${name} now` : `You no longer follow ${name}`;
  return isKept ? `Saved ${name} to your library` : `Removed ${name} from your library`;
}

/** Length of one song, as in `3:42`. */
export const songLength = (ms: number): string => formatDuration(ms).replace(/^0(?=\d:)/, '');

/** Length of many songs, as in `2 h 8 min`. */
export function totalLength(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const DAY = 86_400_000;
const ago = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** When a song was added, as in `2 days ago` or `last month`. */
export function addedAgo(ms: number, now: number): string {
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.max(0, Math.round((midnight(now) - midnight(ms)) / DAY));
  if (days < 7) return ago.format(-days, 'day');
  if (days < 30) return ago.format(-Math.floor(days / 7), 'week');
  if (days < 365) return ago.format(-Math.floor(days / 30), 'month');
  return ago.format(-Math.floor(days / 365), 'year');
}

const releaseDayWithDay = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
});
const releaseDayMonthOnly = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

/** `2001-03-12`, or as much of it as is known, in words. */
export function releaseDay(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  if (!year) return '';
  if (!month) return String(year);
  return (day ? releaseDayWithDay : releaseDayMonthOnly).format(Date.UTC(year, month - 1, day || 1));
}

const WHAT = { artist: 'them', album: 'it', playlist: 'from it' } satisfies Record<
  Playable['kind'],
  string
>;

function peopleInWords(names: readonly string[]): string {
  const more = names.length - 2;
  return more > 0 ? `${names[0]}, ${names[1]} and ${more} more` : names.slice(0, 2).join(' and ');
}

/** Who plays it right now, in a sentence. `null` if nobody does. */
export function playingNow(names: readonly string[], kind: Playable['kind']): string | null {
  if (names.length === 0) return null;
  const verb = names.length === 1 ? 'is' : 'are';
  return `${peopleInWords(names)} ${verb} playing ${WHAT[kind]} right now.`;
}

/** Who plays some of the songs, in a sentence. */
export function knowSongs(names: readonly string[]): string {
  return `${peopleInWords(names)} ${names.length === 1 ? 'plays' : 'play'} songs from here`;
}

/** Why a page has nothing to show. `thing` is what was not found. */
export function problemText(error: LibraryErrorCode, thing: string): string {
  switch (error) {
    case 'busy':
      return 'Spotify asks for a moment.';
    case 'outdated':
      return 'Spotify changed something. A new version of bside will fix this.';
    case 'not_found':
    case 'invalid_input':
      return `Spotify has no such ${thing}.`;
    case 'unauthenticated':
      return 'Sign in to Spotify to see this.';
    case 'not_allowed':
      return 'Spotify does not allow this.';
    case 'dj_unavailable':
      return "Spotify DJ isn't available in your country yet.";
    case 'not_kept':
      return 'bside could not store this on the server.';
    case 'spotify_failed':
      return 'Spotify did not answer.';
    case 'no_answer':
      return NO_ANSWER;
  }
}

/** Letters that are as wide as they are high in most fonts: Chinese, Japanese, Korean, emoji. */
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60]|\p{Extended_Pictographic}/u;
const NARROW = /[\s.,:;!'’|iIljtfr()[\]-]/;

/** Roughly how wide a bold text is, in `em`. */
function emWidth(text: string): number {
  let width = 0;
  for (const letter of text) width += WIDE.test(letter) ? 1.05 : NARROW.test(letter) ? 0.36 : 0.64;
  return width;
}

/** From here on a name stands on two lines instead of getting smaller still. */
const LONGEST_LINE = 11;
const NAME_WIDTH_CACHE_LIMIT = 500;
const nameWidthCache = new Map<string, number>();

/** How many `em` have to fit next to each other for a name to look right. */
export function nameWidth(name: string): number {
  const cached = nameWidthCache.get(name);
  if (cached !== undefined) return cached;
  const whole = emWidth(name);
  const longestWord = Math.max(...name.split(/\s+/).map(emWidth));
  // Lines do not break in the middle, so one of the two is longer.
  const width = Math.max(whole > LONGEST_LINE ? whole * 0.58 : whole, longestWord, 1);
  if (nameWidthCache.size >= NAME_WIDTH_CACHE_LIMIT) {
    const oldest = nameWidthCache.keys().next().value;
    if (oldest !== undefined) nameWidthCache.delete(oldest);
  }
  nameWidthCache.set(name, width);
  return width;
}
