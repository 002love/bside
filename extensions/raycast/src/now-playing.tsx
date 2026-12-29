import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Icon,
  Keyboard,
  LaunchType,
  launchCommand,
  openExtensionPreferences,
  showToast,
  Toast,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import {
  createBsideClient,
  describeBsideError,
  getBsideDashboardUrl,
  showBsideErrorToast,
} from "./api/raycast";
import type { ListenAlongState, PlayerSnapshot } from "./api/types";
import {
  estimatePositionMs,
  formatDuration,
  formatListenAlongStatus,
  formatRepeatLabel,
  nextRepeatMode,
} from "./lib/format";

interface NowPlayingData {
  player: PlayerSnapshot;
  isLiked: boolean;
  listenAlong: ListenAlongState | null;
}

async function fetchNowPlaying(): Promise<NowPlayingData> {
  const client = createBsideClient();
  const [player, listenAlong] = await Promise.all([
    client.getPlayerState(),
    client.getListenAlongState().catch(() => null),
  ]);
  let isLiked = false;
  if (player.track?.uri) {
    const saved = await client
      .getLikedStatus([player.track.uri])
      .catch(() => [] as string[]);
    isLiked = saved.includes(player.track.uri);
  }
  return { player, isLiked, listenAlong };
}

function buildMarkdown(data: NowPlayingData): string {
  const { player, listenAlong } = data;
  const track = player.track;

  if (!track) {
    return [
      "# Nothing Playing",
      "",
      "Start playback from **Search & Play** or open your bside dashboard.",
    ].join("\n");
  }

  const lines: string[] = [];
  if (track.cover_url) {
    lines.push(
      `![Album Cover](${track.cover_url}?raycast-width=220&raycast-height=220)`,
    );
    lines.push("");
  }
  lines.push(`# ${track.name}`);
  if (track.all_artists) {
    lines.push(`### ${track.all_artists}`);
  }
  if (track.album?.name) {
    lines.push(`*${track.album.name}*`);
  }

  if (listenAlong?.active && listenAlong.target) {
    lines.push("");
    lines.push(
      `> Listening along with **${listenAlong.target.user_name}** (${formatListenAlongStatus(listenAlong.status)})`,
    );
  }

  if (player.queue_next.length > 0) {
    lines.push("");
    lines.push("---");
    lines.push("### Up Next");
    for (const item of player.queue_next.slice(0, 5)) {
      const badge = item.is_queued ? " *(queued)*" : "";
      lines.push(`- **${item.name}** — ${item.artist_name}${badge}`);
    }
  }

  return lines.join("\n");
}

export default function Command() {
  const { data, isLoading, error, revalidate } = useCachedPromise(
    fetchNowPlaying,
    [],
    {
      keepPreviousData: true,
    },
  );

  async function runAction(action: () => Promise<void>, successTitle?: string) {
    try {
      await action();
      if (successTitle) {
        await showToast({ style: Toast.Style.Success, title: successTitle });
      }
      await revalidate();
    } catch (err) {
      await showBsideErrorToast(err);
    }
  }

  if (error && !data) {
    const info = describeBsideError(error);
    const markdown = [
      `# ${info.title}`,
      "",
      info.message,
      "",
      "Check that `bside` is running (for example `bside ui`) and that your Server URL and credentials in extension preferences are correct.",
    ].join("\n");

    return (
      <Detail
        markdown={markdown}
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
            <Action.OpenInBrowser
              title="Open Dashboard"
              url={getBsideDashboardUrl()}
            />
          </ActionPanel>
        }
      />
    );
  }

  const player = data?.player;
  const track = player?.track ?? null;
  const isPlaying = Boolean(player?.is_playing && !player?.is_paused);
  const isLiked = data?.isLiked ?? false;
  const activeDevice =
    player?.devices.find((d) => d.id === player.active_device_id) ??
    player?.devices.find((d) => d.is_active) ??
    null;

  const positionText =
    player && track
      ? `${formatDuration(estimatePositionMs(player))} / ${formatDuration(player.duration_ms || track.duration_ms)}`
      : undefined;

  return (
    <Detail
      isLoading={isLoading}
      markdown={data ? buildMarkdown(data) : "Loading playback state…"}
      metadata={
        player ? (
          <Detail.Metadata>
            <Detail.Metadata.TagList title="Status">
              <Detail.Metadata.TagList.Item
                text={track ? (isPlaying ? "Playing" : "Paused") : "Idle"}
                color={
                  track
                    ? isPlaying
                      ? Color.Green
                      : Color.Orange
                    : Color.SecondaryText
                }
              />
              {track && (
                <Detail.Metadata.TagList.Item
                  text={isLiked ? "Liked" : "Not Liked"}
                  color={isLiked ? Color.Magenta : Color.SecondaryText}
                />
              )}
            </Detail.Metadata.TagList>
            {positionText && (
              <Detail.Metadata.Label title="Progress" text={positionText} />
            )}
            {activeDevice && (
              <Detail.Metadata.Label
                title="Device"
                text={
                  activeDevice.supports_volume
                    ? `${activeDevice.name} (${activeDevice.volume_percent}%)`
                    : activeDevice.name
                }
              />
            )}
            {player.context?.name && (
              <Detail.Metadata.Label
                title="Context"
                text={player.context.name}
              />
            )}
            <Detail.Metadata.Separator />
            <Detail.Metadata.Label
              title="Shuffle"
              text={
                player.smart_shuffle
                  ? "Smart Shuffle"
                  : player.shuffle
                    ? "On"
                    : "Off"
              }
            />
            <Detail.Metadata.Label
              title="Repeat"
              text={formatRepeatLabel(player.repeat_mode)}
            />
            {data?.listenAlong?.active && data.listenAlong.target && (
              <>
                <Detail.Metadata.Separator />
                <Detail.Metadata.Label
                  title="Listen Along"
                  text={`${data.listenAlong.target.user_name} (${formatListenAlongStatus(data.listenAlong.status)})`}
                />
              </>
            )}
          </Detail.Metadata>
        ) : undefined
      }
      actions={
        <ActionPanel>
          <ActionPanel.Section title="Playback">
            <Action
              title={isPlaying ? "Pause" : "Play"}
              icon={isPlaying ? Icon.Pause : Icon.Play}
              onAction={() =>
                void runAction(async () => {
                  await createBsideClient().togglePlayPause();
                })
              }
            />
            <Action
              title="Next Track"
              icon={Icon.Forward}
              shortcut={{ modifiers: ["cmd"], key: "arrowRight" }}
              onAction={() =>
                void runAction(async () => {
                  await createBsideClient().nextTrack();
                })
              }
            />
            <Action
              title="Previous Track"
              icon={Icon.Rewind}
              shortcut={{ modifiers: ["cmd"], key: "arrowLeft" }}
              onAction={() =>
                void runAction(async () => {
                  await createBsideClient().previousTrack();
                })
              }
            />
            {track?.uri && (
              <Action
                title={
                  isLiked ? "Remove from Liked Songs" : "Save to Liked Songs"
                }
                icon={isLiked ? Icon.HeartDisabled : Icon.Heart}
                shortcut={{ modifiers: ["cmd"], key: "l" }}
                onAction={() =>
                  void runAction(
                    async () => {
                      await createBsideClient().setSavedSongs(
                        [track.uri],
                        !isLiked,
                      );
                    },
                    isLiked
                      ? "Removed from Liked Songs"
                      : "Saved to Liked Songs",
                  )
                }
              />
            )}
          </ActionPanel.Section>

          {player && (
            <ActionPanel.Section title="Modes & Volume">
              <Action
                title={player.shuffle ? "Disable Shuffle" : "Enable Shuffle"}
                icon={Icon.Shuffle}
                shortcut={Keyboard.Shortcut.Common.Duplicate}
                onAction={() =>
                  void runAction(async () => {
                    await createBsideClient().setShuffle(!player.shuffle);
                  })
                }
              />
              <Action
                title={`Cycle Repeat Mode (${formatRepeatLabel(player.repeat_mode)})`}
                icon={Icon.Repeat}
                shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
                onAction={() =>
                  void runAction(async () => {
                    await createBsideClient().setRepeat(
                      nextRepeatMode(player.repeat_mode),
                    );
                  })
                }
              />
              {activeDevice?.supports_volume && (
                <>
                  <Action
                    title="Increase Volume (+10%)"
                    icon={Icon.SpeakerUp}
                    shortcut={{ modifiers: ["cmd"], key: "arrowUp" }}
                    onAction={() =>
                      void runAction(async () => {
                        await createBsideClient().setVolume(
                          activeDevice.volume_percent + 10,
                        );
                      })
                    }
                  />
                  <Action
                    title="Decrease Volume (-10%)"
                    icon={Icon.SpeakerDown}
                    shortcut={{ modifiers: ["cmd"], key: "arrowDown" }}
                    onAction={() =>
                      void runAction(async () => {
                        await createBsideClient().setVolume(
                          activeDevice.volume_percent - 10,
                        );
                      })
                    }
                  />
                </>
              )}
            </ActionPanel.Section>
          )}

          <ActionPanel.Section title="Navigation">
            <Action
              title="Search & Play"
              icon={Icon.MagnifyingGlass}
              shortcut={{ modifiers: ["cmd", "shift"], key: "k" }}
              onAction={() => {
                void launchCommand({
                  name: "search-and-play",
                  type: LaunchType.UserInitiated,
                });
              }}
            />
            <Action
              title="Switch Device"
              icon={Icon.SpeakerOn}
              shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
              onAction={() => {
                void launchCommand({
                  name: "switch-device",
                  type: LaunchType.UserInitiated,
                });
              }}
            />
            <Action
              title="Friend Activity & Listen Along"
              icon={Icon.TwoPeople}
              shortcut={{ modifiers: ["cmd", "shift"], key: "f" }}
              onAction={() => {
                void launchCommand({
                  name: "friend-activity",
                  type: LaunchType.UserInitiated,
                });
              }}
            />
            <Action.OpenInBrowser
              title="Open Dashboard"
              url={getBsideDashboardUrl()}
            />
            {track?.spotify_url && (
              <>
                <Action.OpenInBrowser
                  title="Open Track in Spotify"
                  url={track.spotify_url}
                />
                <Action.CopyToClipboard
                  title="Copy Spotify Link"
                  content={track.spotify_url}
                  shortcut={Keyboard.Shortcut.Common.Copy}
                />
              </>
            )}
          </ActionPanel.Section>

          <ActionPanel.Section>
            <Action
              title="Refresh"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={() => void revalidate()}
            />
            <Action
              title="Open Extension Preferences"
              icon={Icon.Gear}
              onAction={() => void openExtensionPreferences()}
            />
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}
