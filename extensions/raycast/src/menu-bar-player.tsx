import {
  Icon,
  LaunchType,
  MenuBarExtra,
  launchCommand,
  open,
  openExtensionPreferences,
  showHUD,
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
  formatListenAlongStatus,
  formatRepeatLabel,
  nextRepeatMode,
  truncateText,
} from "./lib/format";

interface MenuBarData {
  player: PlayerSnapshot;
  isLiked: boolean;
  listenAlong: ListenAlongState | null;
}

async function fetchMenuBarData(): Promise<MenuBarData> {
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

export default function Command() {
  const { data, isLoading, error, revalidate } = useCachedPromise(
    fetchMenuBarData,
    [],
    {
      keepPreviousData: true,
    },
  );

  const player = data?.player;
  const track = player?.track ?? null;
  const isPlaying = Boolean(player?.is_playing && !player?.is_paused);
  const isLiked = data?.isLiked ?? false;
  const listenAlong = data?.listenAlong ?? null;

  let menuTitle: string | undefined;
  let tooltip = "bside";

  if (error && !player) {
    const info = describeBsideError(error);
    tooltip = `bside — ${info.title}: ${info.message}`;
  } else if (track) {
    const shortTrack = truncateText(track.name, 26);
    const shortArtist = truncateText(track.all_artists, 18);
    menuTitle = isPlaying
      ? `${shortTrack}${shortArtist ? ` — ${shortArtist}` : ""}`
      : `Paused · ${shortTrack}`;
    tooltip = `${track.name}${track.all_artists ? ` — ${track.all_artists}` : ""}`;
  } else {
    tooltip = "bside — Nothing playing";
  }

  async function runAction(action: () => Promise<void>, hudMessage?: string) {
    try {
      await action();
      if (hudMessage) {
        await showHUD(hudMessage);
      }
      await revalidate();
    } catch (err) {
      await showBsideErrorToast(err);
    }
  }

  return (
    <MenuBarExtra
      icon={
        error && !player ? Icon.ExclamationMark : { source: "command-icon.png" }
      }
      title={menuTitle}
      tooltip={tooltip}
      isLoading={isLoading}
    >
      {error && !player ? (
        <MenuBarExtra.Section title={describeBsideError(error).title}>
          <MenuBarExtra.Item
            title={truncateText(describeBsideError(error).message, 72)}
            icon={Icon.Warning}
            onAction={() => void revalidate()}
          />
          <MenuBarExtra.Item
            title="Retry Connection"
            icon={Icon.ArrowClockwise}
            onAction={() => void revalidate()}
          />
          <MenuBarExtra.Item
            title="Open Extension Preferences"
            icon={Icon.Gear}
            onAction={() => void openExtensionPreferences()}
          />
        </MenuBarExtra.Section>
      ) : (
        <>
          <MenuBarExtra.Section
            title={track ? (isPlaying ? "Now Playing" : "Paused") : "Player"}
          >
            {track ? (
              <>
                <MenuBarExtra.Item
                  title={truncateText(track.name, 48)}
                  subtitle={truncateText(track.all_artists, 32)}
                  icon={
                    track.cover_url ? { source: track.cover_url } : Icon.Music
                  }
                  onAction={() => {
                    void launchCommand({
                      name: "now-playing",
                      type: LaunchType.UserInitiated,
                    });
                  }}
                />
                {track.album?.name && (
                  <MenuBarExtra.Item
                    title={`Album: ${truncateText(track.album.name, 44)}`}
                    icon={Icon.Cd}
                    onAction={() => {
                      void launchCommand({
                        name: "now-playing",
                        type: LaunchType.UserInitiated,
                      });
                    }}
                  />
                )}
              </>
            ) : (
              <MenuBarExtra.Item
                title="Nothing is currently playing"
                icon={Icon.Music}
                onAction={() => {
                  void launchCommand({
                    name: "search-and-play",
                    type: LaunchType.UserInitiated,
                  });
                }}
              />
            )}
          </MenuBarExtra.Section>

          <MenuBarExtra.Section title="Controls">
            <MenuBarExtra.Item
              title={isPlaying ? "Pause" : "Play"}
              icon={isPlaying ? Icon.Pause : Icon.Play}
              onAction={() =>
                void runAction(async () => {
                  await createBsideClient().togglePlayPause();
                })
              }
            />
            <MenuBarExtra.Item
              title="Next Track"
              icon={Icon.Forward}
              onAction={() =>
                void runAction(async () => {
                  await createBsideClient().nextTrack();
                })
              }
            />
            <MenuBarExtra.Item
              title="Previous Track"
              icon={Icon.Rewind}
              onAction={() =>
                void runAction(async () => {
                  await createBsideClient().previousTrack();
                })
              }
            />
            {track?.uri && (
              <MenuBarExtra.Item
                title={
                  isLiked ? "Remove from Liked Songs" : "Save to Liked Songs"
                }
                icon={isLiked ? Icon.HeartDisabled : Icon.Heart}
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
            {player && (
              <>
                <MenuBarExtra.Item
                  title={`Shuffle: ${player.shuffle ? "On" : "Off"}`}
                  icon={Icon.Shuffle}
                  onAction={() =>
                    void runAction(async () => {
                      await createBsideClient().setShuffle(!player.shuffle);
                    })
                  }
                />
                <MenuBarExtra.Item
                  title={`Repeat: ${formatRepeatLabel(player.repeat_mode)}`}
                  icon={Icon.Repeat}
                  onAction={() =>
                    void runAction(async () => {
                      await createBsideClient().setRepeat(
                        nextRepeatMode(player.repeat_mode),
                      );
                    })
                  }
                />
              </>
            )}
          </MenuBarExtra.Section>

          {listenAlong?.active && listenAlong.target && (
            <MenuBarExtra.Section title="Listen Along">
              <MenuBarExtra.Item
                title={`Following ${listenAlong.target.user_name}`}
                subtitle={formatListenAlongStatus(listenAlong.status)}
                icon={Icon.TwoPeople}
                onAction={() => {
                  void launchCommand({
                    name: "friend-activity",
                    type: LaunchType.UserInitiated,
                  });
                }}
              />
              <MenuBarExtra.Item
                title="Resync Listen Along"
                icon={Icon.ArrowClockwise}
                onAction={() =>
                  void runAction(async () => {
                    await createBsideClient().resyncListenAlong();
                  }, "Resynced Listen Along")
                }
              />
              <MenuBarExtra.Item
                title="Stop Listen Along"
                icon={Icon.Stop}
                onAction={() =>
                  void runAction(async () => {
                    await createBsideClient().stopListenAlong(false);
                  }, "Stopped Listen Along")
                }
              />
            </MenuBarExtra.Section>
          )}
        </>
      )}

      <MenuBarExtra.Section title="bside">
        <MenuBarExtra.Item
          title="Now Playing"
          icon={Icon.Play}
          onAction={() => {
            void launchCommand({
              name: "now-playing",
              type: LaunchType.UserInitiated,
            });
          }}
        />
        <MenuBarExtra.Item
          title="Search & Play"
          icon={Icon.MagnifyingGlass}
          onAction={() => {
            void launchCommand({
              name: "search-and-play",
              type: LaunchType.UserInitiated,
            });
          }}
        />
        <MenuBarExtra.Item
          title="Switch Device"
          icon={Icon.SpeakerOn}
          onAction={() => {
            void launchCommand({
              name: "switch-device",
              type: LaunchType.UserInitiated,
            });
          }}
        />
        <MenuBarExtra.Item
          title="Friend Activity & Listen Along"
          icon={Icon.TwoPeople}
          onAction={() => {
            void launchCommand({
              name: "friend-activity",
              type: LaunchType.UserInitiated,
            });
          }}
        />
        <MenuBarExtra.Item
          title="Open bside Dashboard"
          icon={Icon.Globe}
          onAction={() => void open(getBsideDashboardUrl())}
        />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
