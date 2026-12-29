import { historyUrl, isHistoryPage, type ListenKind } from '@/lib/pageRequests';
import { fetchResource } from '@/lib/resourceCache';
import { SPOTIFY_HISTORY_LABEL } from '@/lib/spotifyHistory';
import {
  escapeCsvCell,
  formatContextLabel,
  formatDuration,
  isSingleTrackContext,
  spotifyUriToUrl,
} from '@/lib/utils';
import type { ListenRecord } from '@/types/api';

/** As many as bside gives at once. */
const EXPORT_PAGE_SIZE = 1000;

const HEADERS = [
  'Played At',
  'Track',
  'Artists',
  'Album',
  'Listener',
  'Context',
  'Duration',
  'Skipped',
  'Repeat',
  'Spotify URL',
];

export interface HistorySelection {
  users: string | null;
  days: number | null;
  query: string;
  kind: ListenKind;
}

/** Every listen of the selection, not only the ones the page has loaded so far. */
export async function fetchWholeHistory(
  { users, days, query, kind }: HistorySelection,
  signal: AbortSignal,
): Promise<ListenRecord[]> {
  const found = new Map<number, ListenRecord>();
  for (let offset = 0; ; offset += EXPORT_PAGE_SIZE) {
    const url = historyUrl(users, days, { offset, query, kind, limit: EXPORT_PAGE_SIZE });
    const page = await fetchResource(url, isHistoryPage, signal);
    // A song that ends meanwhile moves the others down, so some can come twice.
    for (const item of page.items) found.set(item.id, item);
    if (!page.has_more || page.items.length === 0) return [...found.values()];
  }
}

export function historyCsv(items: ListenRecord[]): string {
  const rows = items.map((item) => {
    const context = isSingleTrackContext(item.context_type, item.context_uri)
      ? 'Single track'
      : item.context_name ||
        (item.context_type ? formatContextLabel(item.context_type) : '') ||
        (item.imported ? SPOTIFY_HISTORY_LABEL : '');
    const url = item.spotify_url?.startsWith('https://')
      ? item.spotify_url
      : (spotifyUriToUrl(item.track_uri) ?? '');
    return [
      item.played_at_local,
      item.track_name,
      item.all_artists || item.artist_name,
      item.album_name ?? '',
      item.user_name,
      context,
      formatDuration(item.duration_ms),
      item.was_skipped === true
        ? 'Yes'
        : item.was_skipped === false
          ? 'No'
          : item.imported
            ? ''
            : 'No',
      item.inferred_repeat ? 'Yes' : 'No',
      url,
    ]
      .map((cell) => escapeCsvCell(String(cell)))
      .join(',');
  });
  return [HEADERS.join(','), ...rows].join('\n');
}
