import { showHUD } from "@raycast/api";
import { createBsideClient, showBsideErrorToast } from "./api/raycast";

export default async function Command() {
  try {
    const client = createBsideClient();
    const res = await client.previousTrack();
    const track = res.player?.track;
    await showHUD(
      track
        ? `Previous: ${track.name} — ${track.all_artists}`
        : "Returned to previous track",
    );
  } catch (err) {
    await showBsideErrorToast(err, "Failed to go to previous track");
  }
}
