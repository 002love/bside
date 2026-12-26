import type { Song } from '@/types/library';

/** The talk with Spotify's DJ, and the moods to start one with. Same shapes as `src/dj/mod.rs`. */

/** A request that is kept: a record in its own color, or with a picture. */
export interface DjMood {
  id: string;
  name: string;
  /** What the DJ is asked for. */
  words: string;
  /** Of the record, as `#rrggbb`. */
  color: string;
  /** Of the paper in the middle. */
  label: string;
  /** The name of the picture that is printed on the whole record instead. */
  picture: string | null;
}

/** A mood as somebody wrote it. */
export interface DjMoodForm extends Omit<DjMood, 'id'> {
  /** Null for a new one. */
  id: string | null;
  /** The one it has, or a new one as a `data:` address. */
  picture: string | null;
}

/** A request (or an unprompted DJ set) and what the DJ made of it. */
export interface DjTurn {
  id: number;
  /** Null when the DJ picked songs on its own without a request. */
  asked: string | null;
  asked_at_ms: number;
  /** The mood it came from. */
  mood_id: string | null;
  /** Right away, before it has songs. */
  says: string | null;
  /** Before the first song. Missing on an older server, like `closes`. */
  announces?: string | null;
  songs: Song[];
  /** After the last one. */
  closes?: string | null;
  /** The DJ is not done with its answer. */
  is_waiting: boolean;
  /** Why there is no answer, in a sentence. */
  problem: string | null;
}

export interface DjTalk {
  /** The latest one is last. */
  turns: DjTurn[];
  moods: DjMood[];
  /** Whether moods can have pictures of their own. */
  takes_pictures: boolean;
}
