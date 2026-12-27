import { requestJson } from '@/lib/partyApi';
import type { JamLook, JamTrack } from '@/types/jam';

/** What a relay tells about a room to somebody who has not joined it. */
interface RelayLook {
  /** The relay's clock, which `position_timestamp_ms` is from. */
  now_ms: number;
  name: string;
  /** Of a party there is only the name. */
  is_jam: boolean;
  people: { id: number; name: string; image_url?: string | null }[];
  track: (Omit<JamTrack, 'artist_name'> & { all_artists: string }) | null;
  is_playing: boolean;
  position_ms: number;
  position_timestamp_ms: number;
}

/** The host among the people of a Jam. */
const HOST_ID = 0;

/** The Jam behind a code, seen without joining it. Null if there is a party behind it. */
export async function lookBehindCode(code: string, signal?: AbortSignal): Promise<JamLook | null> {
  const look = await requestJson<RelayLook>(`/p/${encodeURIComponent(code)}/look`, { signal });
  if (!look?.is_jam) return null;
  const { track } = look;
  return {
    status: 'open',
    name: look.name,
    people: look.people.map((person) => ({
      name: person.name,
      image_url: person.image_url ?? null,
      is_host: person.id === HOST_ID,
    })),
    track: track && { ...track, artist_name: track.all_artists },
    is_playing: look.is_playing,
    position_ms: look.position_ms,
    position_timestamp_ms: look.position_timestamp_ms + (Date.now() - look.now_ms),
  };
}
