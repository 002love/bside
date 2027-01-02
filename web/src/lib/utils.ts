import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || ms < 0) return '--:--';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatTotalTime(ms: number | null | undefined): string {
  if (ms == null || ms <= 0) return '0m';
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return `${days}d ${hours}h ${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

export function formatMinutesTotal(ms: number | null | undefined): string {
  if (ms == null || ms <= 0) return '0 min';
  const totalMinutes = Math.floor(ms / 60000);
  return `${totalMinutes.toLocaleString()} min`;
}

const localDateFormat = new Intl.DateTimeFormat();

export function formatRelativeTime(ms: number | null | undefined): string {
  if (ms == null || ms <= 0) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return localDateFormat.format(ms);
}

export function spotifyUriToUrl(uri: string | null | undefined): string | null {
  if (!uri) return null;
  if (uri.startsWith('https://')) return uri;
  const parts = uri.split(':');
  if (parts.length === 3 && parts[0] === 'spotify' && parts[2]) {
    if (['track', 'episode', 'album', 'artist', 'playlist', 'show', 'user'].includes(parts[1])) {
      return `https://open.spotify.com/${parts[1]}/${parts[2]}`;
    }
  }
  return null;
}

export function escapeCsvCell(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function formatContextLabel(type: string | null | undefined): string {
  switch ((type ?? '').toLowerCase()) {
    case 'liked_songs':
      return 'Liked Songs';
    case 'dj':
      return 'DJ';
    case 'playlist':
      return 'Playlist';
    case 'album':
      return 'Album';
    case 'artist':
      return 'Artist';
    case 'station':
    case 'radio':
      return 'Radio';
    case 'show':
      return 'Podcast';
    case 'track':
      return 'Single track';
    case 'search':
      return 'Search';
    case 'other':
      return 'Direct play';
    default: {
      if (!type) return 'Unknown';
      const normalized = type.replace(/_/g, ' ');
      return normalized.charAt(0).toUpperCase() + normalized.slice(1);
    }
  }
}

const SPOTIFY_DJ_PLAYLIST_ID = '37i9dqzf1eykqdzj48dyyq';
const SPOTIFY_VOICE_CLIP_PREFIX = 'spotify:media:';

export function isDjVoiceClip(uri?: string | null): boolean {
  return (uri ?? '').trim().toLowerCase().startsWith(SPOTIFY_VOICE_CLIP_PREFIX);
}

export function isLikedSongsContext(
  contextType?: string | null,
  contextUri?: string | null,
  name?: string | null,
): boolean {
  const t = (contextType ?? '').trim().toLowerCase();
  if (t === 'liked_songs' || t === 'collection') return true;
  const u = (contextUri ?? '').trim().toLowerCase();
  if (u === 'spotify:collection' || u.endsWith(':collection') || u.includes(':collection:')) {
    return true;
  }
  const n = (name ?? '').trim().toLowerCase();
  return n === 'liked songs';
}

export function isDjContext(
  contextType?: string | null,
  contextUri?: string | null,
  name?: string | null,
): boolean {
  const t = (contextType ?? '').trim().toLowerCase();
  if (t === 'dj') return true;
  const u = (contextUri ?? '').trim().toLowerCase();
  if (
    u === 'spotify:dj' ||
    u.endsWith(':dj') ||
    u.includes(':dj:') ||
    u === `spotify:playlist:${SPOTIFY_DJ_PLAYLIST_ID}` ||
    u.endsWith(`:playlist:${SPOTIFY_DJ_PLAYLIST_ID}`) ||
    u.includes(SPOTIFY_DJ_PLAYLIST_ID)
  ) {
    return true;
  }
  const n = (name ?? '').trim().toLowerCase();
  return n === 'dj';
}

export function isPersonalPrivateContext(
  contextType?: string | null,
  contextUri?: string | null,
  name?: string | null,
): boolean {
  return (
    isLikedSongsContext(contextType, contextUri, name) ||
    isDjContext(contextType, contextUri, name)
  );
}

export function isSingleTrackContext(
  contextType?: string | null,
  contextUri?: string | null,
): boolean {
  return (
    (contextType ?? '').toLowerCase() === 'track' ||
    (contextUri ?? '').toLowerCase().startsWith('spotify:track:')
  );
}

export function isInspectableContext(
  contextType?: string | null,
  contextUri?: string | null,
): boolean {
  if (!contextUri) return false;
  if (isSingleTrackContext(contextType, contextUri)) return false;
  if (
    (contextType ?? '').toLowerCase() === 'search' ||
    (contextUri ?? '').toLowerCase().startsWith('spotify:search:')
  ) {
    return false;
  }
  return true;
}

export function matchesSelectedUsers(
  selectedUsers: readonly string[],
  userUri?: string | null,
  userName?: string | null,
): boolean {
  if (selectedUsers.length === 0) return true;
  const uriLower = userUri?.trim().toLowerCase() ?? '';
  const nameLower = userName?.trim().toLowerCase() ?? '';
  for (const raw of selectedUsers) {
    const target = raw.trim().toLowerCase();
    if (!target) continue;
    if (uriLower && uriLower === target) return true;
    if (nameLower && nameLower === target) return true;
  }
  return false;
}

/** Who a page is limited to, in words; no names means everyone. */
export function describePeople(names: readonly string[]): string {
  if (names.length === 0) return 'Everyone';
  return names.length <= 2 ? names.join(' and ') : `${names.length} people`;
}
