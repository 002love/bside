import { showHUD } from "@raycast/api";
import { createBsideClient, showBsideErrorToast } from "./api/raycast";

export default async function Command() {
  try {
    const client = createBsideClient();
    const res = await client.nextTrack();
    const track = res.player?.track;
    await showHUD(
      track
        ? `Next: ${track.name} — ${track.all_artists}`
        : "Skipped to next track",
    );
  } catch (err) {
    await showBsideErrorToast(err, "Failed to skip to next track");
  }
}
