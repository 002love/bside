export type FeedKind =
  | 'artist_streak'
  | 'on_repeat'
  | 'new_artist'
  | 'shared_track'
  | 'playlist_added'
  | 'taste_match';

/** One fact about a friend from `/api/feed`. */
export interface FeedItem {
  kind: FeedKind;
  user_uri: string;
  user_name: string;
  user_image_url: string | null;
  /** When it last became true; 0 for the taste match, which has no moment. */
  at_ms: number;
  artist_name: string | null;
  track_name: string | null;
  track_uri: string | null;
  cover_url: string | null;
  context_uri: string | null;
  context_name: string | null;
  /** Days, plays or percent, depending on `kind`. */
  count: number;
}
