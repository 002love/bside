import type { Song } from '@/types/library';

/*
 * An order in which every song goes well with the next one. Two songs do if they are about as fast,
 * or one of them twice as fast, and if their keys are the same or next to each other on the Camelot
 * wheel. The first song stays the first one.
 */

/** Songs whose tempo differs by half an octave, the most there is, cost this much. */
const FARTHEST_TEMPO_COST = 4.2;
const UNKNOWN_TEMPO_COST = 3.2;
/** Each step on the wheel costs 1, up to this. */
const FARTHEST_KEY_COST = 4;
const UNKNOWN_KEY_COST = 3;
const SAME_ARTIST_COST = 1.5;

/** An order that is better by less than this part is not worth the change. */
const WORTH_IT = 0.02;
/** With so many looks at two songs it takes less than a second. */
const MOST_LOOKS = 40_000_000;
const MOST_ROUNDS = 30;

const canMix = (song: Song) => song.playable && song.uri.startsWith('spotify:track:');

/**
 * `songs` in a smart order, or `songs` itself if that is no better. What the player cannot mix goes
 * to the end.
 */
export function smartOrder(songs: readonly Song[]): readonly Song[] {
  const mixed = songs.filter(canMix);
  const others = songs.filter((song) => !canMix(song));
  const cost = costBetween(mixed);
  const own = mixed.map((_, index) => index);
  const found = untangled(fromNearestToNearest(own.length, cost), cost);
  if (costOf(found, cost) >= costOf(own, cost) * (1 - WORTH_IT)) return songs;
  return [...found.map((index) => mixed[index]), ...others];
}

type Cost = (a: number, b: number) => number;

/** How badly two songs go together. It is the same in both directions. */
function costBetween(songs: readonly Song[]): Cost {
  // Twice as fast is the same place on this circle, which is 1 around.
  const tempo = Float64Array.from(songs, ({ bpm }) => (bpm ? Math.log2(bpm) % 1 : NaN));
  const hour = Float64Array.from(songs, ({ key }) => (key ? parseInt(key.camelot, 10) % 12 : NaN));
  const isMajor = Uint8Array.from(songs, ({ key }) => Number(key?.camelot.endsWith('B')));
  const artists = new Map<string, number>();
  const artist = Int32Array.from(songs, (song) => {
    const { uri, name } = song.artists[0] ?? { uri: song.uri, name: '' };
    const id = uri || name;
    if (!artists.has(id)) artists.set(id, artists.size);
    return artists.get(id)!;
  });

  return (a, b) => {
    const faster = Math.abs(tempo[a] - tempo[b]);
    const tempoCost = 2 * FARTHEST_TEMPO_COST * Math.min(faster, 1 - faster);
    const later = Math.abs(hour[a] - hour[b]);
    const keyCost = Math.min(later, 12 - later) + Math.abs(isMajor[a] - isMajor[b]);
    return (
      (tempoCost >= 0 ? tempoCost : UNKNOWN_TEMPO_COST) +
      (keyCost >= 0 ? Math.min(keyCost, FARTHEST_KEY_COST) : UNKNOWN_KEY_COST) +
      (artist[a] === artist[b] ? SAME_ARTIST_COST : 0)
    );
  };
}

function costOf(order: readonly number[], cost: Cost): number {
  return order.reduce((sum, song, place) => sum + (place > 0 ? cost(order[place - 1], song) : 0), 0);
}

/** Begins with the first song and always goes on with the one that fits best. */
function fromNearestToNearest(count: number, cost: Cost): number[] {
  const left = Array.from({ length: count }, (_, index) => index);
  const order = left.splice(0, 1);
  while (left.length > 0) {
    const last = order[order.length - 1];
    let best = 0;
    let least = Infinity;
    for (let place = 0; place < left.length; place += 1) {
      const costs = cost(last, left[place]);
      if (costs < least) {
        least = costs;
        best = place;
      }
    }
    order.push(...left.splice(best, 1));
  }
  return order;
}

/**
 * Turns parts of the order around as long as that helps, because the songs that were left over at the
 * end fit nowhere there. In a very long list only parts up to some length.
 */
function untangled(order: number[], cost: Cost): number[] {
  const count = order.length;
  const longest = Math.ceil(MOST_LOOKS / MOST_ROUNDS / Math.max(1, count));
  let isBetter = true;
  for (let round = 0; isBetter && round < MOST_ROUNDS; round += 1) {
    isBetter = false;
    for (let start = 1; start < count - 1; start += 1) {
      const before = order[start - 1];
      const until = Math.min(count, start + longest);
      for (let end = start + 1; end < until; end += 1) {
        const after = end + 1 < count ? order[end + 1] : null;
        const now =
          cost(before, order[start]) + (after === null ? 0 : cost(order[end], after));
        const turned = cost(before, order[end]) + (after === null ? 0 : cost(order[start], after));
        if (turned < now - 1e-9) {
          for (let a = start, b = end; a < b; a += 1, b -= 1) {
            [order[a], order[b]] = [order[b], order[a]];
          }
          isBetter = true;
        }
      }
    }
  }
  return order;
}
