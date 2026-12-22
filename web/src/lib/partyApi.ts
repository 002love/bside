import type {
  PartyErrorCode,
  PartyHostState,
  PartyNetworkInfo,
  PartyRelayStatus,
  StartPartyPayload,
  UpdatePartySettingsPayload,
} from '@/types/party';

export const PARTY_HOST_STREAM_URL = '/api/party/stream';

export class PartyApiError extends Error {
  readonly code: PartyErrorCode;
  readonly status: number;
  readonly retryAfterSecs?: number;

  constructor(
    message: string,
    code: PartyErrorCode = 'unknown',
    status = 0,
    retryAfterSecs?: number,
  ) {
    super(message);
    this.name = 'PartyApiError';
    this.code = code;
    this.status = status;
    this.retryAfterSecs = retryAfterSecs;
  }
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    throw new PartyApiError(
      err instanceof Error ? err.message : 'Network request failed',
      'network_error',
      0,
    );
  }

  // Error responses may have no JSON body; treat that as an empty one.
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
    const message =
      (typeof obj?.error === 'string' && obj.error.trim()) ||
      `Request failed (${response.status})`;
    const code =
      (typeof obj?.code === 'string' ? (obj.code as PartyErrorCode) : undefined) ??
      'unknown';
    const retryAfterSecs =
      typeof obj?.retry_after_secs === 'number' ? obj.retry_after_secs : undefined;
    throw new PartyApiError(message, code, response.status, retryAfterSecs);
  }

  return body as T;
}

// --- Host API --------------------------------------------------------------------------------

export function getPartyHostState(): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party');
}

export function startParty(payload?: StartPartyPayload): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
}

export function stopParty(): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/stop', { method: 'POST' });
}

export function pauseParty(): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/pause', { method: 'POST' });
}

export function resumeParty(): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/resume', { method: 'POST' });
}

export function regeneratePartyCode(): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/regenerate', { method: 'POST' });
}

export function updatePartySettings(
  payload: UpdatePartySettingsPayload,
): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function blockPartyGuest(guestId: string): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/guests/block', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guest_id: guestId }),
  });
}

export function unblockPartyGuest(guestId: string): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/guests/unblock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guest_id: guestId }),
  });
}

export function dismissPartyRequest(id: number): Promise<PartyHostState> {
  return requestJson<PartyHostState>('/api/party/requests/dismiss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  });
}

// --- URL & Code helpers ----------------------------------------------------------------------

export function formatRoomCodeDisplay(code: string | null | undefined): string {
  if (!code) return '';
  const clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

/** The command that restarts bside so phones on the same Wi-Fi can reach it. */
export function partyLanCommand(port: number | null | undefined): string {
  return port && port !== 8787 ? `bside ui --host 0.0.0.0 --port ${port}` : 'bside ui --host 0.0.0.0';
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export interface ShareUrlResolution {
  url: string;
  source: 'public_url' | 'relay' | 'origin' | 'lan' | 'localhost_only';
  lanUrl: string | null;
}

/**
 * Picks the best shareable party URL for the QR code & copy link button:
 * 1. Explicit host-configured `public_url` (e.g. Tailscale Serve / Cloudflare Tunnel / domain).
 * 2. The link through the relay, which works from any network.
 * 3. Current browser origin when it's already a non-loopback address (LAN IP or reverse proxy).
 * 4. Server-detected LAN IP URL when bound to a LAN-accessible interface (`0.0.0.0` / LAN IP).
 * 5. Fallback to current browser origin (with `localhost_only` hint so host knows how to expose).
 */
export function resolvePartyShareUrl(
  code: string,
  publicUrl: string | null | undefined,
  relay: PartyRelayStatus | null | undefined,
  network: PartyNetworkInfo | null | undefined,
  browserOrigin: string,
): ShareUrlResolution {
  const path = `/party/${encodeURIComponent(code)}`;
  const lanUrl = network?.suggested_lan_url
    ? `${network.suggested_lan_url.replace(/\/+$/, '')}${path}`
    : null;

  if (publicUrl && publicUrl.trim()) {
    return {
      url: `${publicUrl.trim().replace(/\/+$/, '')}${path}`,
      source: 'public_url',
      lanUrl,
    };
  }

  if (relay?.url) {
    return { url: relay.url, source: 'relay', lanUrl };
  }

  const cleanOrigin = browserOrigin.replace(/\/+$/, '');
  if (cleanOrigin && !isLoopbackOrigin(cleanOrigin)) {
    return {
      url: `${cleanOrigin}${path}`,
      source: 'origin',
      lanUrl,
    };
  }

  if (network?.is_lan_accessible && lanUrl) {
    return {
      url: lanUrl,
      source: 'lan',
      lanUrl,
    };
  }

  return {
    url: `${cleanOrigin || 'http://127.0.0.1:8787'}${path}`,
    source: 'localhost_only',
    lanUrl,
  };
}

/**
 * Recognizes a pasted Spotify track URL or `spotify:track:<id>` URI client-side
 * so the guest UI can offer an instant "Add link directly" action even before search finishes.
 */
export function parseSpotifyTrackInput(raw: string): string | null {
  const trimmed = raw
    .trim()
    .replace(/^["'<]+|["'>]+$/g, '')
    .trim();
  if (!trimmed) return null;

  const uriMatch = /^spotify:track:([A-Za-z0-9]{22})(?:[?#&\s].*)?$/i.exec(trimmed);
  if (uriMatch) {
    return `spotify:track:${uriMatch[1]}`;
  }

  const candidate =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : trimmed.startsWith('open.spotify.com/') || trimmed.startsWith('play.spotify.com/')
        ? `https://${trimmed}`
        : null;
  if (!candidate) return null;

  try {
    const url = new URL(candidate);
    const host = url.hostname.toLowerCase();
    if (host !== 'open.spotify.com' && host !== 'play.spotify.com') return null;
    const segments = url.pathname.split('/').filter(Boolean);
    const trackIdx = segments.findIndex((s) => s.toLowerCase() === 'track');
    if (trackIdx === -1) return null;
    const id = segments[trackIdx + 1];
    if (id && /^[A-Za-z0-9]{22}$/.test(id)) {
      return `spotify:track:${id}`;
    }
  } catch {
    return null;
  }
  return null;
}

export function isPartyHostState(value: unknown): value is PartyHostState {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.active === 'boolean' &&
    typeof obj.status === 'string' &&
    typeof obj.settings === 'object' &&
    Array.isArray(obj.guests) &&
    Array.isArray(obj.requests)
  );
}
