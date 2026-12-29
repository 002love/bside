import { showHUD, showToast, Toast } from "@raycast/api";
import { createBsideClient, showBsideErrorToast } from "./api/raycast";

export default async function Command() {
  try {
    const client = createBsideClient();
    const player = await client.getPlayerState();
    const track = player.track;

    if (!track?.uri) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Nothing Is Playing",
        message: "Start playing a track in bside to like or unlike it.",
      });
      return;
    }

    const saved = await client.getLikedStatus([track.uri]);
    const isLiked = saved.includes(track.uri);
    await client.setSavedSongs([track.uri], !isLiked);

    await showHUD(
      isLiked
        ? `Removed from Liked Songs: ${track.name}`
        : `Saved to Liked Songs: ${track.name}`,
    );
  } catch (err) {
    await showBsideErrorToast(err, "Failed to update Liked Songs");
  }
}
