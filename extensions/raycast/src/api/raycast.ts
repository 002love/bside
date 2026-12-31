import {
  getPreferenceValues,
  LocalStorage,
  openExtensionPreferences,
  showToast,
  Toast,
} from "@raycast/api";
import { BsideClient, BsideError, type SessionStorage } from "./client";
import { findDesktopPort, resolveServerUrl } from "./discover";

export interface BsidePreferences {
  serverUrl?: string;
  apiToken?: string;
  dashboardPassword?: string;
}

const raycastSessionStorage: SessionStorage = {
  async getItem(key: string): Promise<string | undefined> {
    const value = await LocalStorage.getItem<string>(key);
    return typeof value === "string" ? value : undefined;
  },
  async setItem(key: string, value: string): Promise<void> {
    await LocalStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    await LocalStorage.removeItem(key);
  },
};

// Views ask on every render, so one answer serves a few seconds.
let found: { url: string; at: number } | null = null;

function serverUrl(): string {
  if (!found || Date.now() - found.at > 5000) {
    const prefs = getPreferenceValues<BsidePreferences>();
    const url = resolveServerUrl(prefs.serverUrl, findDesktopPort);
    found = { url, at: Date.now() };
  }
  return found.url;
}

export function createBsideClient(): BsideClient {
  const prefs = getPreferenceValues<BsidePreferences>();
  return new BsideClient({
    serverUrl: serverUrl(),
    apiToken: prefs.apiToken,
    dashboardPassword: prefs.dashboardPassword,
    sessionStorage: raycastSessionStorage,
  });
}

export function getBsideDashboardUrl(): string {
  return serverUrl();
}

export function describeBsideError(err: unknown): {
  title: string;
  message: string;
  canOpenPreferences: boolean;
} {
  if (err instanceof BsideError) {
    switch (err.code) {
      case "unreachable":
        return {
          title: "bside Is Not Reachable",
          message: err.message,
          canOpenPreferences: true,
        };
      case "timeout":
        return {
          title: "bside Request Timed Out",
          message: err.message,
          canOpenPreferences: true,
        };
      case "invalid_url":
        return {
          title: "Invalid bside Server URL",
          message: err.message,
          canOpenPreferences: true,
        };
      case "auth_required":
      case "invalid_credentials":
        return {
          title: "Authentication Required",
          message: err.message,
          canOpenPreferences: true,
        };
      default:
        return {
          title: "bside Error",
          message: err.message,
          canOpenPreferences: false,
        };
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    title: "Unexpected Error",
    message,
    canOpenPreferences: false,
  };
}

export async function showBsideErrorToast(
  err: unknown,
  fallbackTitle?: string,
): Promise<void> {
  const info = describeBsideError(err);
  await showToast({
    style: Toast.Style.Failure,
    title: fallbackTitle ?? info.title,
    message: info.message,
    primaryAction: info.canOpenPreferences
      ? {
          title: "Open Extension Preferences",
          onAction: () => {
            void openExtensionPreferences();
          },
        }
      : undefined,
  });
}
