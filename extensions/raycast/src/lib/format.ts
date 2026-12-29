import { Icon } from "@raycast/api";
import type { NamedUri, PlayerSnapshot, RepeatMode } from "../api/types";

export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms < 0) {
    return "0:00";
  }
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const paddedSeconds = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${paddedSeconds}`;
  }
  return `${minutes}:${paddedSeconds}`;
}

export function estimatePositionMs(
  player: PlayerSnapshot,
  nowMs = Date.now(),
): number {
  const base = Math.max(0, player.position_ms || 0);
  if (!player.is_playing || player.is_paused || !player.position_timestamp_ms) {
    return player.duration_ms > 0 ? Math.min(base, player.duration_ms) : base;
  }
  const elapsed = Math.max(0, nowMs - player.position_timestamp_ms);
  const speed = player.playback_speed > 0 ? player.playback_speed : 1;
  const estimated = base + Math.round(elapsed * speed);
  return player.duration_ms > 0
    ? Math.min(estimated, player.duration_ms)
    : estimated;
}

export function formatRelativeTime(
  timestampMs: number,
  nowMs = Date.now(),
): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) {
    return "just now";
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

export function formatArtists(artists: NamedUri[]): string {
  return artists
    .map((a) => a.name)
    .filter(Boolean)
    .join(", ");
}

export function nextRepeatMode(current: RepeatMode): RepeatMode {
  switch (current) {
    case "off":
      return "context";
    case "context":
      return "track";
    case "track":
      return "off";
  }
}

export function formatRepeatLabel(mode: RepeatMode): string {
  switch (mode) {
    case "off":
      return "Off";
    case "context":
      return "All";
    case "track":
      return "Track";
  }
}

export function deviceIcon(deviceType: string): Icon {
  const normalized = deviceType.toLowerCase();
  if (normalized.includes("computer") || normalized.includes("mac")) {
    return Icon.Desktop;
  }
  if (normalized.includes("phone") || normalized.includes("smartphone")) {
    return Icon.Mobile;
  }
  if (normalized.includes("tablet")) {
    return Icon.Mobile;
  }
  if (
    normalized.includes("speaker") ||
    normalized.includes("cast") ||
    normalized.includes("audio")
  ) {
    return Icon.SpeakerOn;
  }
  if (normalized.includes("tv")) {
    return Icon.Monitor;
  }
  return Icon.Music;
}

export function formatDeviceType(deviceType: string): string {
  if (!deviceType) {
    return "Device";
  }
  return deviceType
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatListenAlongStatus(status: string): string {
  switch (status) {
    case "synced":
      return "Synced";
    case "syncing":
      return "Syncing";
    case "connecting":
      return "Connecting";
    case "waiting":
      return "Waiting for friend";
    case "host_paused":
      return "Friend paused";
    case "paused":
      return "Paused";
    case "diverged":
      return "Out of sync";
    case "error":
      return "Error";
    default:
      return "Idle";
  }
}
