import { useState } from "react";
import {
  Action,
  ActionPanel,
  Color,
  Icon,
  Keyboard,
  List,
  openExtensionPreferences,
  showHUD,
  showToast,
  Toast,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import {
  createBsideClient,
  describeBsideError,
  showBsideErrorToast,
} from "./api/raycast";
import type { SearchKind, Song } from "./api/types";
import { formatArtists, formatDuration } from "./lib/format";

const SEARCH_KINDS: Array<{ title: string; value: SearchKind }> = [
  { title: "All", value: "all" },
  { title: "Songs", value: "songs" },
  { title: "Albums", value: "albums" },
  { title: "Artists", value: "artists" },
  { title: "Playlists", value: "playlists" },
];

export default function Command() {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<SearchKind>("all");
  const trimmed = query.trim();

  const { data, isLoading, error, revalidate } = usePromise(
    async (q: string, k: SearchKind) => {
      if (!q) {
        return null;
      }
      return createBsideClient().search(q, k, 15);
    },
    [trimmed, kind],
  );

  async function playTrack(song: Song) {
    try {
      await createBsideClient().play({ track_uri: song.uri });
      await showHUD(`Playing: ${song.name}`);
    } catch (err) {
      await showBsideErrorToast(err, "Failed to play track");
    }
  }

  async function queueTrack(song: Song) {
    try {
      await createBsideClient().addToQueue(song.uri);
      await showToast({
        style: Toast.Style.Success,
        title: "Added to Queue",
        message: song.name,
      });
    } catch (err) {
      await showBsideErrorToast(err, "Failed to queue track");
    }
  }

  async function toggleLikeSong(song: Song) {
    try {
      const nextSaved = !song.is_saved;
      await createBsideClient().setSavedSongs([song.uri], nextSaved);
      await showToast({
        style: Toast.Style.Success,
        title: nextSaved ? "Saved to Liked Songs" : "Removed from Liked Songs",
        message: song.name,
      });
      await revalidate();
    } catch (err) {
      await showBsideErrorToast(err, "Failed to update Liked Songs");
    }
  }

  async function playContext(uri: string, label: string) {
    try {
      await createBsideClient().play({ context_uri: uri });
      await showHUD(`Playing: ${label}`);
    } catch (err) {
      await showBsideErrorToast(err, `Failed to play ${label}`);
    }
  }

  const songs = data?.songs.items ?? [];
  const albums = data?.albums.items ?? [];
  const artists = data?.artists.items ?? [];
  const playlists = data?.playlists.items ?? [];
  const hasResults =
    songs.length > 0 ||
    albums.length > 0 ||
    artists.length > 0 ||
    playlists.length > 0;

  return (
    <List
      isLoading={isLoading}
      searchText={query}
      onSearchTextChange={setQuery}
      searchBarPlaceholder="Search tracks, albums, artists, or playlists in bside..."
      throttle
      searchBarAccessory={
        <List.Dropdown
          tooltip="Filter by Type"
          value={kind}
          onChange={(value) => setKind(value as SearchKind)}
        >
          {SEARCH_KINDS.map((option) => (
            <List.Dropdown.Item
              key={option.value}
              title={option.title}
              value={option.value}
            />
          ))}
        </List.Dropdown>
      }
    >
      {error ? (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title={describeBsideError(error).title}
          description={describeBsideError(error).message}
          actions={
            <ActionPanel>
              <Action
                title="Retry"
                icon={Icon.ArrowClockwise}
                onAction={() => void revalidate()}
              />
              <Action
                title="Open Extension Preferences"
                icon={Icon.Gear}
                onAction={() => void openExtensionPreferences()}
              />
            </ActionPanel>
          }
        />
      ) : !trimmed ? (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title="Search Spotify via bside"
          description="Type a song, artist, album, or playlist name to play or add to queue."
        />
      ) : !isLoading && !hasResults ? (
        <List.EmptyView
          icon={Icon.Music}
          title="No Results"
          description={`Nothing found for "${trimmed}".`}
        />
      ) : (
        <>
          {songs.length > 0 && (
            <List.Section title="Songs" subtitle={`${songs.length}`}>
              {songs.map((song) => {
                const artistsText = formatArtists(song.artists);
                return (
                  <List.Item
                    key={song.uri}
                    icon={
                      song.cover_url ? { source: song.cover_url } : Icon.Music
                    }
                    title={song.name}
                    subtitle={artistsText}
                    accessories={[
                      ...(song.is_saved
                        ? [
                            {
                              icon: {
                                source: Icon.Heart,
                                tintColor: Color.Magenta,
                              },
                              tooltip: "Liked",
                            },
                          ]
                        : []),
                      ...(song.album?.name ? [{ text: song.album.name }] : []),
                      { text: formatDuration(song.duration_ms) },
                    ]}
                    actions={
                      <ActionPanel>
                        <Action
                          title="Play Track"
                          icon={Icon.Play}
                          onAction={() => void playTrack(song)}
                        />
                        <Action
                          title="Add to Queue"
                          icon={Icon.PlusCircle}
                          shortcut={{ modifiers: ["cmd", "shift"], key: "q" }}
                          onAction={() => void queueTrack(song)}
                        />
                        <Action
                          title={
                            song.is_saved
                              ? "Remove from Liked Songs"
                              : "Save to Liked Songs"
                          }
                          icon={song.is_saved ? Icon.HeartDisabled : Icon.Heart}
                          shortcut={{ modifiers: ["cmd"], key: "l" }}
                          onAction={() => void toggleLikeSong(song)}
                        />
                        <Action.CopyToClipboard
                          title="Copy Spotify URI"
                          content={song.uri}
                          shortcut={Keyboard.Shortcut.Common.Copy}
                        />
                      </ActionPanel>
                    }
                  />
                );
              })}
            </List.Section>
          )}

          {albums.length > 0 && (
            <List.Section title="Albums" subtitle={`${albums.length}`}>
              {albums.map((album) => (
                <List.Item
                  key={album.uri}
                  icon={album.cover_url ? { source: album.cover_url } : Icon.Cd}
                  title={album.name}
                  subtitle={formatArtists(album.artists)}
                  accessories={[
                    ...(album.year ? [{ text: String(album.year) }] : []),
                  ]}
                  actions={
                    <ActionPanel>
                      <Action
                        title="Play Album"
                        icon={Icon.Play}
                        onAction={() => void playContext(album.uri, album.name)}
                      />
                      <Action.CopyToClipboard
                        title="Copy Spotify URI"
                        content={album.uri}
                      />
                    </ActionPanel>
                  }
                />
              ))}
            </List.Section>
          )}

          {artists.length > 0 && (
            <List.Section title="Artists" subtitle={`${artists.length}`}>
              {artists.map((artist) => (
                <List.Item
                  key={artist.uri}
                  icon={
                    artist.image_url
                      ? { source: artist.image_url }
                      : Icon.Person
                  }
                  title={artist.name}
                  actions={
                    <ActionPanel>
                      <Action
                        title="Play Artist"
                        icon={Icon.Play}
                        onAction={() =>
                          void playContext(artist.uri, artist.name)
                        }
                      />
                      <Action.CopyToClipboard
                        title="Copy Spotify URI"
                        content={artist.uri}
                      />
                    </ActionPanel>
                  }
                />
              ))}
            </List.Section>
          )}

          {playlists.length > 0 && (
            <List.Section title="Playlists" subtitle={`${playlists.length}`}>
              {playlists.map((playlist) => (
                <List.Item
                  key={playlist.uri}
                  icon={
                    playlist.image_url
                      ? { source: playlist.image_url }
                      : Icon.List
                  }
                  title={playlist.name}
                  subtitle={playlist.owner?.name ?? ""}
                  accessories={[
                    ...(playlist.total_songs != null
                      ? [{ text: `${playlist.total_songs} tracks` }]
                      : []),
                  ]}
                  actions={
                    <ActionPanel>
                      <Action
                        title="Play Playlist"
                        icon={Icon.Play}
                        onAction={() =>
                          void playContext(playlist.uri, playlist.name)
                        }
                      />
                      <Action.CopyToClipboard
                        title="Copy Spotify URI"
                        content={playlist.uri}
                      />
                    </ActionPanel>
                  }
                />
              ))}
            </List.Section>
          )}
        </>
      )}
    </List>
  );
}
