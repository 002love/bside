import { showHUD } from "@raycast/api";
import { createBsideClient, showBsideErrorToast } from "./api/raycast";

export default async function Command() {
  try {
    const client = createBsideClient();
    const res = await client.togglePlayPause();
    const trackName = res.player?.track?.name;
    const isPaused = res.action === "paused" || res.player?.is_paused;
    const label = isPaused ? "Paused" : "Playing";
    await showHUD(trackName ? `${label}: ${trackName}` : label);
  } catch (err) {
    await showBsideErrorToast(err, "Failed to toggle playback");
  }
}
