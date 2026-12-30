import { useCallback, useEffect, useState } from 'react';
import { getTrackLyrics, toPlaybackApiError, type TrackLyricsParams } from '@/lib/playerApi';
import type { PlayerQueueItem, PlayerTrack, TrackLyrics } from '@/types/player';

const CLIENT_CACHE_LIMIT = 64;
/** How long a song may stay without a name before its lyrics are asked for anyway. */
const NAME_WAIT_MS = 3000;
/** Until its name is known, a song is called by its URI. */
const knownName = (name?: string | null) => (name?.startsWith('spotify:') ? '' : (name ?? ''));
const clientLyricsCache = new Map<string, TrackLyrics>();

function writeClientCache(uri: string, lyrics: TrackLyrics) {
  if (clientLyricsCache.has(uri)) {
    clientLyricsCache.delete(uri);
  } else if (clientLyricsCache.size >= CLIENT_CACHE_LIMIT) {
    const oldest = clientLyricsCache.keys().next().value;
    if (oldest !== undefined) clientLyricsCache.delete(oldest);
  }
  clientLyricsCache.set(uri, lyrics);
}

/** Asks for lyrics once, however many places want them, and remembers the answer. */
const underway = new Map<string, Promise<TrackLyrics>>();

function loadLyrics(params: TrackLyricsParams): Promise<TrackLyrics> {
  const { trackUri, refresh } = params;
  const key = params.trackName ? trackUri : `${trackUri}#unnamed`;
  const known = refresh ? undefined : underway.get(key);
  if (known) return known;
  const request = getTrackLyrics(params)
    .then((lyrics) => {
      // Without a name the answer may be missing or worse than it could be.
      if (params.trackName || lyrics.sync_type === 'synced') writeClientCache(trackUri, lyrics);
      return lyrics;
    })
    .finally(() => {
      if (underway.get(key) === request) underway.delete(key);
    });
  underway.set(key, request);
  return request;
}

interface FetchState {
  key: string;
  lyrics: TrackLyrics | null;
  error: string | null;
}

export interface UseLyricsResult {
  lyrics: TrackLyrics | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * Loads lyrics for the given track when `enabled` is true.
 * Caches resolved lyrics per `track.uri` in memory so toggling lyrics or revisiting a track
 * renders immediately without re-fetching. Once they are there, those of `next` are fetched too,
 * so the next song starts with its words on the screen.
 */
export function useLyrics(
  track: PlayerTrack | null,
  enabled: boolean,
  next?: PlayerQueueItem | null,
): UseLyricsResult {
  const trackUri = track?.uri ?? null;
  const trackName = knownName(track?.name);
  const artistName = track?.artists?.[0]?.name || track?.all_artists || '';
  const albumName = track?.album?.name ?? '';
  const durationMs = track?.duration_ms ?? 0;

  const [retryState, setRetryState] = useState<{ uri: string; count: number } | null>(null);
  const [fetchState, setFetchState] = useState<FetchState | null>(null);

  const refreshNonce =
    trackUri && retryState && retryState.uri === trackUri ? retryState.count : 0;
  const requestKey = trackUri ? `${trackUri}#${refreshNonce}` : null;
  const cached =
    enabled && trackUri && refreshNonce === 0
      ? (clientLyricsCache.get(trackUri) ?? null)
      : null;

  const retry = useCallback(() => {
    if (!trackUri) return;
    clientLyricsCache.delete(trackUri);
    setRetryState((prev) => ({
      uri: trackUri,
      count: prev && prev.uri === trackUri ? prev.count + 1 : 1,
    }));
  }, [trackUri]);

  useEffect(() => {
    if (!enabled || !trackUri || !requestKey) return;
    if (refreshNonce === 0 && clientLyricsCache.has(trackUri)) return;

    let isCurrent = true;
    const load = () => loadLyrics({
      trackUri,
      trackName: trackName || undefined,
      artistName: artistName || undefined,
      albumName: albumName || undefined,
      durationMs: durationMs > 0 ? durationMs : undefined,
      refresh: refreshNonce > 0 || undefined,
    })
      .then((result) => {
        if (isCurrent) setFetchState({ key: requestKey, lyrics: result, error: null });
      })
      .catch((err: unknown) => {
        if (!isCurrent) return;
        const apiErr = toPlaybackApiError(err);
        setFetchState({
          key: requestKey,
          lyrics: null,
          error: apiErr.message || 'Could not load lyrics',
        });
      });

    const timer = trackName ? undefined : window.setTimeout(load, NAME_WAIT_MS);
    if (trackName) void load();

    return () => {
      isCurrent = false;
      window.clearTimeout(timer);
    };
  }, [enabled, trackUri, trackName, artistName, albumName, durationMs, refreshNonce, requestKey]);

  const isSettled = Boolean(cached) || (fetchState != null && fetchState.key === requestKey);
  const nextUri = next?.item_type === 'track' ? next.uri : null;
  const nextName = knownName(next?.name);
  const nextArtist = next?.artist_name;
  const nextAlbum = next?.album_name;
  const nextDurationMs = next?.duration_ms;
  useEffect(() => {
    if (!enabled || !isSettled || !nextUri || !nextName || clientLyricsCache.has(nextUri)) return;
    loadLyrics({
      trackUri: nextUri,
      trackName: nextName,
      artistName: nextArtist || undefined,
      albumName: nextAlbum || undefined,
      durationMs: nextDurationMs ?? undefined,
    }).catch(() => {
      // Asked for again, and with an error to show, when the song starts.
    });
  }, [enabled, isSettled, nextUri, nextName, nextArtist, nextAlbum, nextDurationMs]);

  if (!enabled || !trackUri || !requestKey) {
    return { lyrics: null, loading: false, error: null, retry };
  }

  if (cached) {
    return { lyrics: cached, loading: false, error: null, retry };
  }

  if (fetchState && fetchState.key === requestKey) {
    return {
      lyrics: fetchState.lyrics,
      loading: false,
      error: fetchState.error,
      retry,
    };
  }

  return { lyrics: null, loading: true, error: null, retry };
}
