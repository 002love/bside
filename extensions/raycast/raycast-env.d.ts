/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {
  /** bside Server URL - Leave empty for the bside app, bside ui or Docker on this Mac. Fill in for a server elsewhere. */
  "serverUrl"?: string,
  /** API Token - Optional Bearer token from bside Settings -> Links or --api-token / BSIDE_API_TOKEN. */
  "apiToken"?: string,
  /** Dashboard Password - Optional password if your bside dashboard is password-protected (used when API Token is not set). */
  "dashboardPassword"?: string
}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `now-playing` command */
  export type NowPlaying = ExtensionPreferences & {}
  /** Preferences accessible in the `menu-bar-player` command */
  export type MenuBarPlayer = ExtensionPreferences & {}
  /** Preferences accessible in the `play-pause` command */
  export type PlayPause = ExtensionPreferences & {}
  /** Preferences accessible in the `next-track` command */
  export type NextTrack = ExtensionPreferences & {}
  /** Preferences accessible in the `previous-track` command */
  export type PreviousTrack = ExtensionPreferences & {}
  /** Preferences accessible in the `toggle-like` command */
  export type ToggleLike = ExtensionPreferences & {}
  /** Preferences accessible in the `search-and-play` command */
  export type SearchAndPlay = ExtensionPreferences & {}
  /** Preferences accessible in the `switch-device` command */
  export type SwitchDevice = ExtensionPreferences & {}
  /** Preferences accessible in the `friend-activity` command */
  export type FriendActivity = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `now-playing` command */
  export type NowPlaying = {}
  /** Arguments passed to the `menu-bar-player` command */
  export type MenuBarPlayer = {}
  /** Arguments passed to the `play-pause` command */
  export type PlayPause = {}
  /** Arguments passed to the `next-track` command */
  export type NextTrack = {}
  /** Arguments passed to the `previous-track` command */
  export type PreviousTrack = {}
  /** Arguments passed to the `toggle-like` command */
  export type ToggleLike = {}
  /** Arguments passed to the `search-and-play` command */
  export type SearchAndPlay = {}
  /** Arguments passed to the `switch-device` command */
  export type SwitchDevice = {}
  /** Arguments passed to the `friend-activity` command */
  export type FriendActivity = {}
}

