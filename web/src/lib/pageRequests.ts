import { isDjContext, isLikedSongsContext, isPersonalPrivateContext } from '@/lib/utils';
import type { Validator } from '@/lib/resourceCache';
import type {
  ContextSummary,
  LiveFriendItem,
  OverlapReport,
  OverviewResponse,
  PaginatedHistoryResponse,
  RebuiltTrack,
  StoredProfile,
} from '@/types/api';

/**
 * The requests behind each page. Pages and the prefetch build their URLs here, because an answer
 * loaded ahead of time is only found again under exactly the same URL.
 */

export const HISTORY_PAGE_SIZE = 50;
export const PROFILES_URL = '/api/profiles';

export function buildApiUrl(
  path: string,
  params: Record<string, string | number | null | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== '') search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

export function overviewUrl(users: string | null, days: number | null): string {
  return buildApiUrl('/api/overview', { users, days });
}

export function overlapUrl(users: string | null, days: number | null): string {
  return buildApiUrl('/api/overlap', { users, days });
}

export type ListenKind = 'all' | 'completed' | 'skipped' | 'repeats';

export function historyUrl(
  users: string | null,
  days: number | null,
  {
    offset = 0,
    query = '',
    kind = 'all',
    limit = HISTORY_PAGE_SIZE,
  }: { offset?: number; query?: string; kind?: ListenKind; limit?: number } = {},
): string {
  return buildApiUrl('/api/history', {
    limit,
    offset,
    users,
    days,
    q: query,
    kind: kind === 'all' ? null : kind,
  });
}

export function contextsUrl(
  users: string | null,
  days: number | null,
  { privateOnly = false }: { privateOnly?: boolean } = {},
): string {
  return buildApiUrl('/api/contexts', {
    users,
    days,
    private_only: privateOnly ? 'true' : null,
  });
}

/** The URI `/api/contexts` lists what a friend is playing from under. */
export function canonicalLiveContextUri(f: LiveFriendItem): string | null {
  if (!f.context_uri) return null;
  if (isLikedSongsContext(f.context_type, f.context_uri)) {
    const uid = f.user_uri.startsWith('spotify:user:')
      ? f.user_uri.slice('spotify:user:'.length)
      : f.user_uri;
    return `spotify:user:${uid}:collection`;
  }
  if (isDjContext(f.context_type, f.context_uri)) {
    const uid = f.user_uri.startsWith('spotify:user:')
      ? f.user_uri.slice('spotify:user:'.length)
      : f.user_uri;
    return `spotify:user:${uid}:dj`;
  }
  return f.context_uri;
}

/** Tracks heard in `context`, or in `contextUri` when it isn't among the loaded contexts. */
export function playlistTracksUrl(
  context: ContextSummary | null,
  contextUri: string | null,
  users: string | null,
  days: number | null,
): string | null {
  const target =
    contextUri ||
    (context ? context.context_uri || context.context_name || context.context_type : null);
  if (!target) return null;

  // Liked Songs and DJ belong to one person, and so does a playlist only one person played.
  const isPersonal =
    context != null && isPersonalPrivateContext(context.context_type, context.context_uri);
  const hasOneListener = context != null && (context.listeners?.length ?? 0) <= 1;
  const friend = isPersonal || (!users && hasOneListener) ? context.user_uri : null;

  return buildApiUrl('/api/rebuild', {
    friend,
    users: isPersonal ? null : users,
    days,
    context: target,
  });
}

export function isArrayOf<T>(value: unknown): value is T[] {
  return Array.isArray(value);
}

export const isContextList: Validator<ContextSummary[]> = isArrayOf;
export const isTrackList: Validator<RebuiltTrack[]> = isArrayOf;
export const isProfileList: Validator<StoredProfile[]> = isArrayOf;

export function isHistoryPage(value: unknown): value is PaginatedHistoryResponse {
  return Array.isArray((value as PaginatedHistoryResponse | null)?.items);
}

export function isOverview(value: unknown): value is OverviewResponse {
  const data = value as OverviewResponse | null;
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof data.stats?.total_plays === 'number' &&
    Array.isArray(data.recent_listens) &&
    Array.isArray(data.friends_summary)
  );
}

export function isOverlapReport(value: unknown): value is OverlapReport {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as OverlapReport).friend_pairs)
  );
}
