import { togetherWith } from '@/components/jam/jamWords';
import type { JamLook } from '@/types/jam';

/** What somebody hears, and with whom, once they are in the Jam. */
export function WhatPlays({ look }: { look: JamLook }) {
  return (
    <>
      {look.track ? (
        <span className="line-clamp-3">
          <span className="text-white">{look.track.name}</span> by {look.track.artist_name} is{' '}
          {look.is_playing ? 'playing' : 'paused'}.
        </span>
      ) : (
        <span className="block">Nothing is playing yet.</span>
      )}
      <span className="block">{togetherWith(look)}</span>
    </>
  );
}
