import { useEffect, useState } from 'react';
import { getTrackMood } from '@/lib/playerApi';
import type { TrackMood } from '@/types/player';

const CACHE_LIMIT = 32;
const moods = new Map<string, Promise<TrackMood | null>>();

/** Without an answer the song simply does not move the page. It is asked for again next time. */
function loadMood(uri: string): Promise<TrackMood | null> {
  let mood = moods.get(uri);
  if (!mood) {
    mood = getTrackMood(uri).catch(() => {
      if (moods.get(uri) === mood) moods.delete(uri);
      return null;
    });
    moods.set(uri, mood);
    if (moods.size > CACHE_LIMIT) moods.delete(moods.keys().next().value!);
  }
  return mood;
}

const isTrack = (uri?: string | null): uri is string => Boolean(uri?.startsWith('spotify:track:'));

/** What happens in the song, or null. The one of the next song is there before it starts. */
export function useTrackMood(
  trackUri: string | null | undefined,
  nextUri: string | null | undefined,
  isOn: boolean,
): TrackMood | null {
  const [mood, setMood] = useState<TrackMood | null>(null);
  useEffect(() => {
    if (!isOn || !isTrack(trackUri)) return;
    let isCurrent = true;
    void loadMood(trackUri).then((loaded) => {
      if (!isCurrent) return;
      setMood(loaded);
      if (loaded && isTrack(nextUri)) void loadMood(nextUri);
    });
    return () => {
      isCurrent = false;
    };
  }, [trackUri, nextUri, isOn]);
  return isOn && mood && mood.track_uri === trackUri ? mood : null;
}
