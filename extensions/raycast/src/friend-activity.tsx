import {
  Action,
  ActionPanel,
  Color,
  Icon,
  Image,
  Keyboard,
  List,
  openExtensionPreferences,
  showHUD,
  showToast,
  Toast,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import {
  createBsideClient,
  describeBsideError,
  showBsideErrorToast,
} from "./api/raycast";
import type {
  ListenAlongState,
  LiveFriendItem,
  LiveSnapshot,
} from "./api/types";
import { formatListenAlongStatus, formatRelativeTime } from "./lib/format";

interface FriendActivityData {
  live: LiveSnapshot;
  listenAlong: ListenAlongState;
}

async function fetchFriendActivity(): Promise<FriendActivityData> {
  const client = createBsideClient();
  const [live, listenAlong] = await Promise.all([
    client.getLiveFriends(),
    client.getListenAlongState(),
  ]);
  return { live, listenAlong };
}

export default function Command() {
  const { data, isLoading, error, revalidate } = useCachedPromise(
    fetchFriendActivity,
    [],
    {
      keepPreviousData: true,
    },
  );

  async function startListenAlong(friend: LiveFriendItem) {
    try {
      await createBsideClient().startListenAlong(friend.user_uri);
      await showHUD(`Listening along with ${friend.user_name}`);
      await revalidate();
    } catch (err) {
      await showBsideErrorToast(
        err,
        `Failed to listen along with ${friend.user_name}`,
      );
    }
  }

  async function stopListenAlong(pausePlayback: boolean) {
    try {
      await createBsideClient().stopListenAlong(pausePlayback);
      await showHUD(
        pausePlayback
          ? "Stopped Listen Along & paused"
          : "Stopped Listen Along",
      );
      await revalidate();
    } catch (err) {
      await showBsideErrorToast(err, "Failed to stop Listen Along");
    }
  }

  async function resyncListenAlong() {
    try {
      await createBsideClient().resyncListenAlong();
      await showToast({
        style: Toast.Style.Success,
        title: "Resynced Listen Along",
      });
      await revalidate();
    } catch (err) {
      await showBsideErrorToast(err, "Failed to resync Listen Along");
    }
  }

  async function playFriendTrack(friend: LiveFriendItem) {
    try {
      await createBsideClient().play({ track_uri: friend.track_uri });
      await showHUD(`Playing: ${friend.track_name}`);
    } catch (err) {
      await showBsideErrorToast(err, "Failed to play track");
    }
  }

  async function queueFriendTrack(friend: LiveFriendItem) {
    try {
      await createBsideClient().addToQueue(friend.track_uri);
      await showToast({
        style: Toast.Style.Success,
        title: "Added to Queue",
        message: friend.track_name,
      });
    } catch (err) {
      await showBsideErrorToast(err, "Failed to add track to queue");
    }
  }

  async function refreshFriends() {
    try {
      await createBsideClient().refreshLiveFriends();
      await revalidate();
      await showToast({
        style: Toast.Style.Success,
        title: "Refreshed Friend Activity",
      });
    } catch (err) {
      await showBsideErrorToast(err, "Failed to refresh Friend Activity");
    }
  }

  const friends = (data?.live.friends ?? []).filter((f) => !f.is_self);
  const playingFriends = friends.filter((f) => f.playing);
  const recentFriends = friends.filter((f) => !f.playing);
  const listenAlong = data?.listenAlong;
  const activeTargetUri = listenAlong?.active
    ? listenAlong.target?.user_uri.toLowerCase()
    : null;

  function renderFriendItem(friend: LiveFriendItem) {
    const isTarget = activeTargetUri === friend.user_uri.toLowerCase();
    const icon = friend.cover_url
      ? { source: friend.cover_url }
      : friend.user_image_url
        ? { source: friend.user_image_url, mask: Image.Mask.Circle }
        : Icon.Person;

    const accessories: List.Item.Accessory[] = [];
    if (isTarget) {
      accessories.push({
        tag: {
          value: formatListenAlongStatus(listenAlong?.status ?? "synced"),
          color: Color.Green,
        },
      });
    } else if (friend.playing) {
      accessories.push({ tag: { value: "Live", color: Color.Blue } });
    }
    if (friend.context_name) {
      accessories.push({ text: friend.context_name });
    }
    accessories.push({ text: formatRelativeTime(friend.timestamp_ms) });

    return (
      <List.Item
        key={friend.user_uri}
        icon={icon}
        title={friend.user_name}
        subtitle={`${friend.track_name}${friend.all_artists ? ` — ${friend.all_artists}` : ""}`}
        accessories={accessories}
        actions={
          <ActionPanel>
            {isTarget ? (
              <>
                <Action
                  title="Stop Listen Along"
                  icon={Icon.Stop}
                  onAction={() => void stopListenAlong(false)}
                />
                <Action
                  title="Resync Listen Along"
                  icon={Icon.ArrowClockwise}
                  shortcut={Keyboard.Shortcut.Common.Duplicate}
                  onAction={() => void resyncListenAlong()}
                />
                <Action
                  title="Stop Listen Along & Pause"
                  icon={Icon.Pause}
                  onAction={() => void stopListenAlong(true)}
                />
              </>
            ) : (
              <Action
                title={`Listen Along with ${friend.user_name}`}
                icon={Icon.TwoPeople}
                onAction={() => void startListenAlong(friend)}
              />
            )}
            <Action
              title="Play This Track"
              icon={Icon.Play}
              shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}
              onAction={() => void playFriendTrack(friend)}
            />
            <Action
              title="Add Track to Queue"
              icon={Icon.PlusCircle}
              shortcut={{ modifiers: ["cmd", "shift"], key: "q" }}
              onAction={() => void queueFriendTrack(friend)}
            />
            {friend.spotify_url && (
              <Action.OpenInBrowser
                title="Open Track in Spotify"
                url={friend.spotify_url}
              />
            )}
            <Action
              title="Refresh Friend Activity"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={() => void refreshFriends()}
            />
            <Action
              title="Open Extension Preferences"
              icon={Icon.Gear}
              onAction={() => void openExtensionPreferences()}
            />
          </ActionPanel>
        }
      />
    );
  }

  return (
    <List
      isLoading={isLoading}
      searchBarPlaceholder="Filter friends or tracks..."
    >
      {error && !data ? (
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
      ) : !isLoading && friends.length === 0 && !listenAlong?.active ? (
        <List.EmptyView
          icon={Icon.TwoPeople}
          title="No Friend Activity Yet"
          description={
            data?.live.message ||
            "Friends who share their Spotify listening activity will appear here."
          }
          actions={
            <ActionPanel>
              <Action
                title="Refresh Friend Activity"
                icon={Icon.ArrowClockwise}
                onAction={() => void refreshFriends()}
              />
            </ActionPanel>
          }
        />
      ) : (
        <>
          {listenAlong?.active && listenAlong.target && (
            <List.Section title="Active Listen Along">
              <List.Item
                icon={
                  listenAlong.target.cover_url
                    ? { source: listenAlong.target.cover_url }
                    : Icon.TwoPeople
                }
                title={`Following ${listenAlong.target.user_name}`}
                subtitle={
                  listenAlong.target.track_name
                    ? `${listenAlong.target.track_name}${listenAlong.target.all_artists ? ` — ${listenAlong.target.all_artists}` : ""}`
                    : "Waiting for track..."
                }
                accessories={[
                  {
                    tag: {
                      value: formatListenAlongStatus(listenAlong.status),
                      color:
                        listenAlong.status === "error"
                          ? Color.Red
                          : Color.Green,
                    },
                  },
                ]}
                actions={
                  <ActionPanel>
                    <Action
                      title="Stop Listen Along"
                      icon={Icon.Stop}
                      onAction={() => void stopListenAlong(false)}
                    />
                    <Action
                      title="Resync Listen Along"
                      icon={Icon.ArrowClockwise}
                      shortcut={Keyboard.Shortcut.Common.Duplicate}
                      onAction={() => void resyncListenAlong()}
                    />
                    <Action
                      title="Stop Listen Along & Pause"
                      icon={Icon.Pause}
                      onAction={() => void stopListenAlong(true)}
                    />
                    <Action
                      title="Refresh Friend Activity"
                      icon={Icon.ArrowClockwise}
                      shortcut={Keyboard.Shortcut.Common.Refresh}
                      onAction={() => void refreshFriends()}
                    />
                  </ActionPanel>
                }
              />
            </List.Section>
          )}

          {playingFriends.length > 0 && (
            <List.Section
              title="Listening Now"
              subtitle={`${playingFriends.length}`}
            >
              {playingFriends.map(renderFriendItem)}
            </List.Section>
          )}

          {recentFriends.length > 0 && (
            <List.Section
              title="Recently Active"
              subtitle={`${recentFriends.length}`}
            >
              {recentFriends.map(renderFriendItem)}
            </List.Section>
          )}
        </>
      )}
    </List>
  );
}
