import type {
  ApiErrorBody,
  LikedAnswer,
  ListenAlongState,
  LiveSnapshot,
  PlayerCommandResponse,
  PlayerDevicesResponse,
  PlayerSnapshot,
  PlayRequest,
  RepeatMode,
  SearchKind,
  SearchResults,
} from "./types";

export interface SessionStorage {
  getItem(key: string): Promise<string | undefined>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export type BsideErrorCode =
  | "invalid_url"
  | "unreachable"
  | "timeout"
  | "auth_required"
  | "invalid_credentials"
  | "api_error";

export class BsideError extends Error {
  readonly code: BsideErrorCode;
  readonly status?: number;
  readonly serverCode?: string;

  constructor(
    message: string,
    options: {
      code: BsideErrorCode;
      status?: number;
      serverCode?: string;
    },
  ) {
    super(message);
    this.name = "BsideError";
    this.code = options.code;
    this.status = options.status;
    this.serverCode = options.serverCode;
  }
}

export interface BsideClientOptions {
  serverUrl: string;
  apiToken?: string;
  dashboardPassword?: string;
  sessionStorage?: SessionStorage;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new BsideError(
      "bside Server URL is empty. Set it in extension preferences (default: http://127.0.0.1:8787).",
      {
        code: "invalid_url",
      },
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BsideError(
      `Invalid bside Server URL: "${trimmed}". Use http:// or https://.`,
      {
        code: "invalid_url",
      },
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BsideError(
      `Unsupported URL protocol "${parsed.protocol}". Use http:// or https://.`,
      {
        code: "invalid_url",
      },
    );
  }
  return parsed.toString().replace(/\/+$/, "");
}

function extractSessionCookie(setCookieHeader: string | null): string | null {
  if (!setCookieHeader) {
    return null;
  }
  const firstSegment = setCookieHeader.split(";")[0]?.trim();
  if (!firstSegment || !firstSegment.includes("=")) {
    return null;
  }
  return firstSegment;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

export class BsideClient {
  readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly dashboardPassword: string;
  private readonly sessionStorage?: SessionStorage;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private memoryCookie: string | null = null;

  constructor(options: BsideClientOptions) {
    this.baseUrl = normalizeServerUrl(options.serverUrl);
    this.apiToken = (options.apiToken ?? "").trim();
    this.dashboardPassword = options.dashboardPassword ?? "";
    this.sessionStorage = options.sessionStorage;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private cookieStorageKey(): string {
    return `bside:session-cookie:${this.baseUrl}`;
  }

  private async getCachedCookie(): Promise<string | null> {
    if (this.memoryCookie) {
      return this.memoryCookie;
    }
    if (!this.sessionStorage) {
      return null;
    }
    const stored = await this.sessionStorage.getItem(this.cookieStorageKey());
    this.memoryCookie = stored ?? null;
    return this.memoryCookie;
  }

  private async setCachedCookie(cookie: string): Promise<void> {
    this.memoryCookie = cookie;
    if (this.sessionStorage) {
      await this.sessionStorage.setItem(this.cookieStorageKey(), cookie);
    }
  }

  private async clearCachedCookie(): Promise<void> {
    this.memoryCookie = null;
    if (this.sessionStorage) {
      await this.sessionStorage.removeItem(this.cookieStorageKey());
    }
  }

  private async performFetch(
    path: string,
    init: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      if (isAbortError(err)) {
        throw new BsideError(
          `bside at ${this.baseUrl} timed out. Check if the server is responsive.`,
          {
            code: "timeout",
          },
        );
      }
      throw new BsideError(
        `Cannot reach bside at ${this.baseUrl}. Make sure bside is running (e.g. "bside ui") or check your Server URL in preferences.`,
        { code: "unreachable" },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async unlockWithPassword(): Promise<string> {
    const response = await this.performFetch("/api/password/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: this.dashboardPassword }),
    });

    if (!response.ok) {
      await this.clearCachedCookie();
      const body = await this.parseErrorBody(response);
      if (response.status === 403 || body.code === "wrong_password") {
        throw new BsideError(
          "Dashboard password is incorrect. Update it in extension preferences.",
          {
            code: "invalid_credentials",
            status: response.status,
            serverCode: body.code,
          },
        );
      }
      if (response.status === 429 || body.code === "too_many_attempts") {
        const wait = body.retry_after_secs
          ? ` Wait ${body.retry_after_secs}s and try again.`
          : "";
        throw new BsideError(`Too many wrong password attempts.${wait}`, {
          code: "invalid_credentials",
          status: response.status,
          serverCode: body.code,
        });
      }
      throw new BsideError(
        body.error ||
          `Failed to unlock bside dashboard (HTTP ${response.status}).`,
        {
          code: "api_error",
          status: response.status,
          serverCode: body.code,
        },
      );
    }

    const cookie = extractSessionCookie(response.headers.get("set-cookie"));
    if (!cookie) {
      throw new BsideError(
        "bside unlocked the dashboard but did not return a session cookie.",
        {
          code: "auth_required",
          status: response.status,
        },
      );
    }
    await this.setCachedCookie(cookie);
    return cookie;
  }

  private async parseErrorBody(response: Response): Promise<ApiErrorBody> {
    try {
      const data = (await response.json()) as ApiErrorBody;
      return data && typeof data === "object" ? data : {};
    } catch {
      return {};
    }
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    allowUnlockRetry = true,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    if (this.apiToken) {
      headers["Authorization"] = `Bearer ${this.apiToken}`;
    } else if (this.dashboardPassword) {
      const cookie = await this.getCachedCookie();
      if (cookie) {
        headers["Cookie"] = cookie;
      }
    }

    const response = await this.performFetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (response.status === 401) {
      const errBody = await this.parseErrorBody(response);

      if (errBody.code === "invalid_api_token") {
        throw new BsideError(
          "Invalid API Token. Check your token in bside Settings -> Links and Raycast preferences.",
          {
            code: "invalid_credentials",
            status: 401,
            serverCode: errBody.code,
          },
        );
      }

      if (errBody.code === "password_required") {
        if (!this.apiToken && this.dashboardPassword && allowUnlockRetry) {
          await this.clearCachedCookie();
          await this.unlockWithPassword();
          return this.request<T>(method, path, body, false);
        }
        throw new BsideError(
          "This bside server is password-protected. Set Dashboard Password or API Token in extension preferences.",
          {
            code: "auth_required",
            status: 401,
            serverCode: errBody.code,
          },
        );
      }

      throw new BsideError(errBody.error || "Unauthorized request to bside.", {
        code: "auth_required",
        status: 401,
        serverCode: errBody.code,
      });
    }

    if (!response.ok) {
      const errBody = await this.parseErrorBody(response);
      throw new BsideError(
        errBody.error || `bside returned HTTP ${response.status}.`,
        {
          code: "api_error",
          status: response.status,
          serverCode: errBody.code,
        },
      );
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  }

  // --- Player ---

  getPlayerState(): Promise<PlayerSnapshot> {
    return this.request<PlayerSnapshot>("GET", "/api/player");
  }

  getDevices(): Promise<PlayerDevicesResponse> {
    return this.request<PlayerDevicesResponse>("GET", "/api/player/devices");
  }

  togglePlayPause(deviceId?: string): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>(
      "POST",
      "/api/player/toggle",
      deviceId ? { device_id: deviceId } : {},
    );
  }

  pause(deviceId?: string): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>(
      "POST",
      "/api/player/pause",
      deviceId ? { device_id: deviceId } : {},
    );
  }

  resume(deviceId?: string): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>(
      "POST",
      "/api/player/resume",
      deviceId ? { device_id: deviceId } : {},
    );
  }

  nextTrack(deviceId?: string): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>(
      "POST",
      "/api/player/next",
      deviceId ? { device_id: deviceId } : {},
    );
  }

  previousTrack(deviceId?: string): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>(
      "POST",
      "/api/player/previous",
      deviceId ? { device_id: deviceId } : {},
    );
  }

  play(req: PlayRequest): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>("POST", "/api/player/play", req);
  }

  addToQueue(
    trackUri: string,
    deviceId?: string,
  ): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>("POST", "/api/player/queue", {
      track_uri: trackUri,
      ...(deviceId ? { device_id: deviceId } : {}),
    });
  }

  transferDevice(
    deviceId: string,
    play = true,
  ): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>("POST", "/api/player/transfer", {
      device_id: deviceId,
      play,
    });
  }

  setShuffle(
    enabled: boolean,
    deviceId?: string,
  ): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>("POST", "/api/player/shuffle", {
      enabled,
      ...(deviceId ? { device_id: deviceId } : {}),
    });
  }

  setRepeat(
    mode: RepeatMode,
    deviceId?: string,
  ): Promise<PlayerCommandResponse> {
    return this.request<PlayerCommandResponse>("POST", "/api/player/repeat", {
      mode,
      ...(deviceId ? { device_id: deviceId } : {}),
    });
  }

  setVolume(
    volumePercent: number,
    deviceId?: string,
  ): Promise<PlayerCommandResponse> {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    return this.request<PlayerCommandResponse>("POST", "/api/player/volume", {
      volume_percent: clamped,
      ...(deviceId ? { device_id: deviceId } : {}),
    });
  }

  // --- Library / Liked Songs / Search ---

  async getLikedStatus(uris: string[]): Promise<string[]> {
    const cleaned = uris.map((u) => u.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      return [];
    }
    const params = new URLSearchParams({ uris: cleaned.join(",") });
    const res = await this.request<LikedAnswer>(
      "GET",
      `/api/library/liked?${params.toString()}`,
    );
    return res.saved ?? [];
  }

  async setSavedSongs(uris: string[], saved: boolean): Promise<string[]> {
    const res = await this.request<LikedAnswer>("POST", "/api/library/liked", {
      uris,
      saved,
    });
    return res.saved ?? [];
  }

  search(
    query: string,
    kind: SearchKind = "all",
    limit = 15,
  ): Promise<SearchResults> {
    const params = new URLSearchParams({
      q: query,
      kind,
      limit: String(limit),
    });
    return this.request<SearchResults>(
      "GET",
      `/api/search?${params.toString()}`,
    );
  }

  // --- Friends & Listen Along ---

  getLiveFriends(): Promise<LiveSnapshot> {
    return this.request<LiveSnapshot>("GET", "/api/live");
  }

  refreshLiveFriends(): Promise<LiveSnapshot> {
    return this.request<LiveSnapshot>("POST", "/api/live/refresh");
  }

  getListenAlongState(): Promise<ListenAlongState> {
    return this.request<ListenAlongState>("GET", "/api/listen-along");
  }

  startListenAlong(
    userUri: string,
    deviceId?: string,
  ): Promise<ListenAlongState> {
    return this.request<ListenAlongState>("POST", "/api/listen-along/start", {
      user_uri: userUri,
      ...(deviceId ? { device_id: deviceId } : {}),
    });
  }

  stopListenAlong(pausePlayback = false): Promise<ListenAlongState> {
    return this.request<ListenAlongState>("POST", "/api/listen-along/stop", {
      pause_playback: pausePlayback,
    });
  }

  resyncListenAlong(deviceId?: string): Promise<ListenAlongState> {
    return this.request<ListenAlongState>(
      "POST",
      "/api/listen-along/resync",
      deviceId ? { device_id: deviceId } : {},
    );
  }
}
