/** The library, search and the pages of artists, albums and playlists. Same shapes as `src/library/model.rs`. */

export interface NamedUri {
  uri: string;
  name: string;
}

/** Address of the account's own Liked Songs. They are a playlist like any other to the API. */
export const LIKED_SONGS_URI = 'spotify:collection:tracks';

/** Spotify's DJ: a playlist without songs of its own. Its page is a talk with it. */
export const DJ_URI = 'spotify:playlist:37i9dQZF1EYkqdzj48dyYq';

/** The key a song is in. */
export interface SongKey {
  /** `C♯m`. */
  name: string;
  /**
   * Its place on the Camelot wheel, `12A`. Songs from the same place or the one next to it sound
   * well together.
   */
  camelot: string;
  /** The color of that place, `#56eff2`. */
  color: string;
}

export interface RadioDetails {
  name: string;
  image_url: string | null;
  songs: Song[];
}

export interface Song {
  uri: string;
  /** Empty if Spotify no longer has the song. */
  name: string;
  artists: NamedUri[];
  /** The address is empty for a file from somebody's computer. */
  album: NamedUri | null;
  cover_url: string | null;
  duration_ms: number;
  explicit: boolean;
  /** `false` if Spotify does not play it for this account. */
  playable: boolean;
  /** How often it was played on all of Spotify. Not for songs in playlists. */
  spotify_plays: number | null;
  /** Only for songs in a playlist or in Liked Songs. */
  added_at_ms: number | null;
  /** Only where several people add songs. The name is empty if it is not known. */
  added_by: NamedUri | null;
  /** Tells two copies of a song in one playlist apart. */
  row_id: string | null;
  /** In Liked Songs of the account. */
  is_saved: boolean;
  /** Addresses of friends who play it, the ones who play it most first. */
  listeners: string[];
  /** Only in a blend: who of its people it is there for. */
  blended_for?: BlendedFor[];
  /** Beats per minute. Only for songs in a playlist or in Liked Songs, like the key. */
  bpm?: number;
  key?: SongKey;
}

/** Somebody whose taste a blend is made of. */
export interface BlendPerson {
  uri: string;
  name: string;
  image_url: string | null;
}

export interface BlendedFor extends BlendPerson {
  because: 'plays_song' | 'plays_artist' | 'added';
}

/** What is special about a blend. Its songs come like those of any playlist. */
export interface Blend {
  /** The account first. */
  people: BlendPerson[];
  /** How much alike two people listen, in percent. Null for a group. */
  taste_match: number | null;
  /** What Spotify's phone app tells about it, one screen after the other. */
  stories: BlendStory[];
}

/** In the language of the account. Colors are `#rrggbb`. */
export interface BlendStory {
  title: string;
  subtitle: string | null;
  body: string | null;
  image_url: string | null;
  background: string;
  title_color: string;
  text_color: string;
}

export interface ArtistCard {
  uri: string;
  name: string;
  image_url: string | null;
}

export type AlbumKind = 'album' | 'single' | 'ep' | 'compilation';

export interface AlbumCard {
  uri: string;
  name: string;
  kind: AlbumKind;
  /** Can be empty on the page of the artist it is by. */
  artists: NamedUri[];
  cover_url: string | null;
  year: number | null;
}

export interface PlaylistCard {
  uri: string;
  name: string;
  image_url: string | null;
  owner: NamedUri | null;
  total_songs: number | null;
  /** Made by the signed-in account. */
  is_own: boolean;
  /** Own ones, and those of others that were shared for editing. */
  can_edit: boolean;
  added_at_ms: number | null;
  /** Made by Spotify out of what a few people listen to. */
  is_blend?: boolean;
}

export interface LibraryPlaylist extends PlaylistCard {
  type: 'playlist';
}

export interface LibraryFolder {
  type: 'folder';
  id: string;
  name: string;
  entries: LibraryEntry[];
}

export type LibraryEntry = LibraryPlaylist | LibraryFolder;

export interface Library {
  /** In the order to show. Everything the account keeps, playlists of others as well. */
  entries: LibraryEntry[];
  liked_total: number | null;
  /** Playlists on top of the panel on the left, of others as well. bside's own, Spotify has none. */
  pins: PlaylistCard[];
  /** `false` if Spotify did not answer and this is the last known library. */
  is_current: boolean;
}

export interface Saved {
  albums: AlbumCard[];
  artists: ArtistCard[];
}

export interface Discovery {
  made_for_you: PlaylistCard[];
  new_releases: AlbumCard[];
}

export interface ListPart<T> {
  items: T[];
  offset: number;
  total: number;
}

export interface Listener {
  user_uri: string;
  user_name: string;
  image_url: string | null;
  plays: number;
  last_played_ms: number;
  /** The song of it they play most. */
  top_song: NamedUri | null;
}

/** Who listens to what a page is about. Whether somebody plays it right now is in the live feed. */
export interface People {
  /** The ones who play it most first. */
  friends: Listener[];
  own: Listener | null;
}

/** Somebody who may add songs to a shared playlist. */
export interface Collaborator {
  uri: string;
  name: string;
  image_url: string | null;
  is_owner: boolean;
}

export interface PlaylistDetails extends PlaylistCard {
  description: string | null;
  owner_image_url: string | null;
  /** `false` if only the owner and people they invited can open it. */
  is_public: boolean;
  /** Several people may change it. */
  is_shared: boolean;
  /** In the library of the account. */
  is_saved: boolean;
  followers: number | null;
  /** People who may edit it, owner first. Omitted if only the owner edits it. */
  collaborators?: Collaborator[];
  /** Total number of people who may edit it, when several can. */
  collaborator_count?: number | null;
  /** Whether the songs flow into each other. `null` where the account cannot change that. */
  is_mixed: boolean | null;
  people: People;
}

export interface AlbumDetails extends AlbumCard {
  /** `2001-03-12`, or as much of it as is known. */
  release_date: string | null;
  label: string | null;
  /** One line for each right. */
  copyright: string | null;
  artist_image_url: string | null;
  songs: Song[];
  total_songs: number;
  is_saved: boolean;
  more_by_artist: AlbumCard[];
  people: People;
}

export interface ArtistDetails extends ArtistCard {
  monthly_listeners: number | null;
  /** The account follows them. */
  is_saved: boolean;
  popular: Song[];
  /** The first ones of each kind. `releasesUrl` has all of them. */
  albums: ListPart<AlbumCard>;
  singles: ListPart<AlbumCard>;
  compilations: ListPart<AlbumCard>;
  related: ArtistCard[];
  people: People;
}

export type ReleaseGroup = 'albums' | 'singles' | 'compilations';

export type SearchHit =
  | ({ type: 'song' } & Song)
  | ({ type: 'artist' } & ArtistCard)
  | ({ type: 'album' } & AlbumCard)
  | ({ type: 'playlist' } & PlaylistCard);

export type SearchKind = 'all' | 'songs' | 'artists' | 'albums' | 'playlists';

export interface SearchResults {
  /** The best match. Only when searching for everything. */
  top: SearchHit | null;
  songs: ListPart<Song>;
  artists: ListPart<ArtistCard>;
  albums: ListPart<AlbumCard>;
  playlists: ListPart<PlaylistCard>;
  /** Shows and episodes returned by the unified search when searching for everything. */
  podcasts?: Podcasts;
}

/** Why there is no answer, in `code` of an error. */
export type LibraryErrorCode =
  | 'unauthenticated'
  | 'invalid_input'
  | 'not_found'
  | 'busy'
  | 'outdated'
  | 'spotify_failed'
  /** Not even bside answered. */
  | 'no_answer'
  /** Spotify does not let the account change this. */
  | 'not_allowed'
  /** Spotify DJ is not available in the account's country or region. */
  | 'dj_unavailable'
  /** bside could not store it on the server. */
  | 'not_kept';

export interface PodcastItem extends NamedUri {
  image_url: string | null;
  description: string;
  is_saved: boolean;
}

export interface Show extends PodcastItem {
  publisher: string;
}

export interface Episode extends PodcastItem {
  show: NamedUri | null;
  release_date: string;
  duration_ms: number;
  resume_ms: number;
  played: boolean;
  playable: boolean;
}

export interface Podcasts {
  shows: Show[];
  episodes: Episode[];
  next_offset: number | null;
}
