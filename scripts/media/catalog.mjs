#!/usr/bin/env node
// Builds src/demo/catalog.json, the real-music catalog behind `bside demo`.
//
// Album titles, tracklists, durations, release dates, labels, cover and artist-photo URLs come
// from Deezer's public API (no account or key needed). Only metadata and image URLs are written;
// the demo downloads images at runtime and caches them. Responses are cached under
// scripts/media/out/deezer-cache, so reruns are instant.
//
//   cd scripts/media && node catalog.mjs

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const OUT = join(ROOT, 'src', 'demo', 'catalog.json');
const CACHE = join(HERE, 'out', 'deezer-cache');
const MAX_TRACKS = 12;
const COVER_SIZE = 640;

// Scene keys must match `GENRES` in src/demo/dataset.rs (same order).
const SCENES = ['indie_rock', 'bedroom', 'hip_hop', 'rnb', 'pop', 'electronic', 'alt_rock', 'throwbacks'];

// `hits` are the songs everyone knows; they get higher popularity and always make the cut.
const ARTISTS = [
  // indie rock
  { name: 'Arctic Monkeys', scene: 'indie_rock', popularity: 86, genres: ['indie rock', 'garage rock', 'sheffield indie'], albums: [
    { title: 'AM', hits: ['Do I Wanna Know?', 'R U Mine?', "Why'd You Only Call Me When You're High?", 'Arabella'] },
    { title: 'Favourite Worst Nightmare', hits: ['505', 'Fluorescent Adolescent', 'Brianstorm'] },
  ] },
  { name: 'The Strokes', scene: 'indie_rock', popularity: 76, genres: ['indie rock', 'garage rock revival'], albums: [
    { title: 'Is This It', hits: ['Last Nite', 'Someday', 'Hard to Explain'] },
  ] },
  { name: 'Tame Impala', scene: 'indie_rock', popularity: 81, genres: ['psychedelic rock', 'neo-psychedelic'], albums: [
    { title: 'Currents', hits: ['The Less I Know the Better', 'Let It Happen', 'Eventually'] },
    { title: 'The Slow Rush', hits: ['Borderline', 'Lost in Yesterday'] },
  ] },
  { name: 'Mac DeMarco', scene: 'indie_rock', popularity: 71, genres: ['slacker rock', 'jangle pop', 'indie'], albums: [
    { title: 'Salad Days', hits: ['Chamber of Reflection', 'Salad Days', 'Let Her Go'] },
    { title: '2', hits: ['My Kind of Woman', 'Ode to Viceroy', 'Freaking Out the Neighborhood'] },
  ] },
  { name: 'The Neighbourhood', scene: 'indie_rock', popularity: 80, genres: ['alternative', 'indie pop'], albums: [
    { title: 'I Love You.', hits: ['Sweater Weather', 'Afraid'] },
  ] },

  // bedroom pop / indie singer-songwriters
  { name: 'Mitski', scene: 'bedroom', popularity: 82, genres: ['indie rock', 'bedroom pop'], albums: [
    { title: 'Be the Cowboy', hits: ['Nobody', 'Washing Machine Heart', 'Me and My Husband'] },
    { title: 'The Land Is Inhospitable and So Are We', hits: ['My Love Mine All Mine', 'Heaven'] },
  ] },
  { name: 'Phoebe Bridgers', scene: 'bedroom', popularity: 73, genres: ['indie folk', 'indie rock'], albums: [
    { title: 'Punisher', hits: ['Kyoto', 'Garden Song', 'I Know the End', 'Savior Complex'] },
  ] },
  { name: 'Clairo', scene: 'bedroom', popularity: 77, genres: ['bedroom pop', 'indie pop'], albums: [
    { title: 'Charm', hits: ['Sexy to Someone', 'Juna', 'Add Up My Love'] },
    { title: 'Immunity', hits: ['Bags', 'Sofia'] },
  ] },
  { name: 'beabadoobee', scene: 'bedroom', popularity: 76, genres: ['bedroom pop', 'indie rock'], albums: [
    { title: 'Beatopia', hits: ['The Perfect Pair', 'Talk', 'See you Soon'] },
  ] },
  { name: 'Lana Del Rey', scene: 'bedroom', popularity: 88, genres: ['art pop', 'dream pop'], albums: [
    { title: 'Born To Die', hits: ['Summertime Sadness', 'Born To Die', 'Video Games', 'Blue Jeans'] },
    { title: 'Norman Fucking Rockwell!', hits: ['Mariners Apartment Complex', 'Doin\' Time', 'Cinnamon Girl', 'Venice Bitch'] },
  ] },
  { name: 'Cigarettes After Sex', scene: 'bedroom', popularity: 81, genres: ['dream pop', 'ambient pop'], albums: [
    { title: 'Cigarettes After Sex', hits: ['Apocalypse', 'Sweet', 'K.', 'Each Time You Fall in Love'] },
  ] },

  // hip-hop
  { name: 'Kendrick Lamar', scene: 'hip_hop', popularity: 92, genres: ['hip hop', 'west coast hip hop', 'conscious hip hop'], albums: [
    { title: 'GNX', hits: ['luther', 'squabble up', 'tv off', 'wacced out murals'] },
    { title: 'good kid, m.A.A.d city', hits: ['Money Trees', 'Swimming Pools (Drank)', "Bitch, Don't Kill My Vibe", 'Poetic Justice'] },
  ] },
  { name: 'Tyler, The Creator', scene: 'hip_hop', popularity: 88, genres: ['alternative hip hop', 'hip hop'], albums: [
    { title: 'CHROMAKOPIA', hits: ['St. Chroma', 'Sticky', 'Darling, I', 'Noid'] },
    { title: 'Flower Boy', hits: ['See You Again', '911 / Mr. Lonely', 'Who Dat Boy'] },
  ] },
  { name: 'Travis Scott', scene: 'hip_hop', popularity: 90, genres: ['rap', 'trap'], albums: [
    { title: 'ASTROWORLD', hits: ['SICKO MODE', 'STARGAZING', 'BUTTERFLY EFFECT'] },
    { title: 'UTOPIA', hits: ['FE!N', 'MY EYES', 'I KNOW ?'] },
  ] },
  { name: 'Playboi Carti', scene: 'hip_hop', popularity: 86, genres: ['rage rap', 'trap'], albums: [
    { title: 'Whole Lotta Red', hits: ['Sky', 'Stop Breathing', 'ILoveUIHateU'] },
  ] },
  { name: 'Mac Miller', scene: 'hip_hop', popularity: 80, genres: ['hip hop', 'pittsburgh rap'], albums: [
    { title: 'Swimming', hits: ['Self Care', 'Come Back to Earth', 'Ladders'] },
    { title: 'Circles', hits: ['Good News', 'Blue World'] },
  ] },

  // r&b
  { name: 'Frank Ocean', scene: 'rnb', popularity: 85, genres: ['alternative r&b', 'neo soul'], albums: [
    { title: 'Blonde', hits: ['Pink + White', 'Nights', 'Ivy', 'Self Control', 'White Ferrari'] },
    { title: 'channel ORANGE', released: '2012-07-10', hits: ['Thinkin Bout You', 'Pyramids', 'Lost', 'Super Rich Kids'] },
  ] },
  { name: 'SZA', scene: 'rnb', popularity: 90, genres: ['r&b', 'alternative r&b'], albums: [
    { title: 'SOS', hits: ['Kill Bill', 'Snooze', 'Good Days', 'Nobody Gets Me'] },
    { title: 'Ctrl', hits: ['The Weekend', 'Love Galore', 'Broken Clocks'] },
  ] },
  { name: 'Daniel Caesar', scene: 'rnb', popularity: 80, genres: ['canadian contemporary r&b'], albums: [
    { title: 'Freudian', hits: ['Best Part', 'Get You', 'Hold Me Down'] },
  ] },
  { name: 'Steve Lacy', scene: 'rnb', popularity: 77, genres: ['alternative r&b', 'bedroom soul'], albums: [
    { title: 'Gemini Rights', hits: ['Bad Habit', 'Static', 'Helmet'] },
  ] },
  { name: 'The Weeknd', scene: 'rnb', popularity: 94, genres: ['canadian pop', 'r&b'], albums: [
    { title: 'After Hours', hits: ['Blinding Lights', 'Save Your Tears', 'After Hours', 'In Your Eyes'] },
    { title: 'Starboy', hits: ['Starboy', 'I Feel It Coming', 'Die For You'] },
  ] },

  // pop
  { name: 'Billie Eilish', scene: 'pop', popularity: 94, genres: ['art pop', 'pop'], albums: [
    { title: 'HIT ME HARD AND SOFT', hits: ['BIRDS OF A FEATHER', 'WILDFLOWER', 'LUNCH', 'CHIHIRO'] },
    { title: 'Happier Than Ever', hits: ['Happier Than Ever', 'Lost Cause', 'NDA'] },
  ] },
  { name: 'Charli xcx', scene: 'pop', popularity: 84, genres: ['hyperpop', 'art pop'], albums: [
    { title: 'BRAT', hits: ['360', 'Apple', 'Von dutch', '365', 'Sympathy is a knife'] },
  ] },
  { name: 'Sabrina Carpenter', scene: 'pop', popularity: 92, genres: ['pop'], albums: [
    { title: "Short n' Sweet", hits: ['Espresso', 'Please Please Please', 'Taste', 'Bed Chem'] },
  ] },
  { name: 'Olivia Rodrigo', scene: 'pop', popularity: 88, genres: ['pop', 'pop rock'], albums: [
    { title: 'GUTS', hits: ['vampire', 'bad idea right?', 'get him back!'] },
    { title: 'SOUR', hits: ['drivers license', 'good 4 u', 'traitor', 'deja vu'] },
  ] },
  { name: 'Chappell Roan', scene: 'pop', popularity: 88, genres: ['indie pop', 'pop'], albums: [
    { title: 'The Rise and Fall of a Midwest Princess', hits: ['Pink Pony Club', 'HOT TO GO!', 'Casual', 'Red Wine Supernova', 'Femininomenon'] },
  ] },

  // electronic
  { name: 'Fred again..', scene: 'electronic', popularity: 80, genres: ['house', 'uk dance'], albums: [
    { title: 'Actual Life 3 (January 1 - September 9 2022)', hits: ['Delilah (pull me out of this)', 'Danielle (smile on my face)', 'Kammy (like i do)'] },
    { title: 'ten days', hits: ['adore u', 'places to be', 'just stand there'] },
  ] },
  { name: 'Daft Punk', scene: 'electronic', popularity: 84, genres: ['french house', 'electronic'], albums: [
    { title: 'Random Access Memories', hits: ['Get Lucky', 'Instant Crush', 'Lose Yourself to Dance'] },
    { title: 'Discovery', released: '2001-03-12', hits: ['One More Time', 'Digital Love', 'Harder, Better, Faster, Stronger', 'Something About Us'] },
  ] },
  { name: 'Jamie xx', scene: 'electronic', popularity: 69, genres: ['uk house', 'electronic'], albums: [
    { title: 'In Colour', hits: ["I Know There's Gonna Be (Good Times)", 'Loud Places', 'Gosh'] },
    { title: 'In Waves', hits: ['Treat Each Other Right', 'Baddy On The Floor', 'Life'] },
  ] },
  { name: 'Disclosure', scene: 'electronic', popularity: 74, genres: ['uk garage', 'house'], albums: [
    { title: 'Settle', hits: ['Latch', 'White Noise', 'You & Me'] },
  ] },
  { name: 'KAYTRANADA', scene: 'electronic', popularity: 74, genres: ['electronic', 'alternative r&b'], albums: [
    { title: '99.9%', hits: ["YOU'RE THE ONE", 'GLOWED UP', 'LITE SPOTS'] },
  ] },

  // alt rock / shoegaze / metal
  { name: 'Deftones', scene: 'alt_rock', popularity: 82, genres: ['alternative metal', 'nu metal', 'shoegaze'], albums: [
    { title: 'White Pony', released: '2000-06-20', hits: ['Change (In the House of Flies)', 'Digital Bath', 'Passenger'] },
    { title: 'Diamond Eyes', hits: ['Sextape', 'Diamond Eyes', 'Beauty School'] },
  ] },
  { name: 'Radiohead', scene: 'alt_rock', popularity: 82, genres: ['art rock', 'alternative rock'], albums: [
    { title: 'In Rainbows', hits: ['Weird Fishes / Arpeggi', 'Reckoner', 'Nude', 'All I Need', 'Jigsaw Falling Into Place'] },
    { title: 'OK Computer', hits: ['Karma Police', 'No Surprises', 'Paranoid Android', 'Let Down'] },
  ] },
  { name: 'Nirvana', scene: 'alt_rock', popularity: 81, genres: ['grunge', 'alternative rock'], albums: [
    { title: 'Nevermind', released: '1991-09-24', hits: ['Smells Like Teen Spirit', 'Come As You Are', 'Something In The Way', 'Lithium'] },
  ] },
  { name: 'Slowdive', scene: 'alt_rock', popularity: 69, genres: ['shoegaze', 'dream pop'], albums: [
    { title: 'Souvlaki', released: '1993-05-17', hits: ['When the Sun Hits', 'Alison', '40 Days'] },
  ] },
  { name: 'Beach House', scene: 'alt_rock', popularity: 76, genres: ['dream pop', 'indie'], albums: [
    { title: 'Depression Cherry', hits: ['Space Song', 'Levitation', 'PPP'] },
    { title: 'Bloom', released: '2012-05-15', hits: ['Myth', 'Wild', 'Lazuli'] },
  ] },

  // throwbacks
  { name: 'Fleetwood Mac', scene: 'throwbacks', popularity: 84, genres: ['classic rock', 'soft rock'], albums: [
    { title: 'Rumours', released: '1977-02-04', hits: ['Dreams', 'The Chain', 'Go Your Own Way', "Don't Stop"] },
  ] },
  { name: 'Michael Jackson', scene: 'throwbacks', popularity: 87, genres: ['pop', 'r&b', 'soul'], albums: [
    { title: 'Thriller', released: '1982-11-30', hits: ['Billie Jean', 'Beat It', 'Thriller', 'Human Nature'] },
  ] },
  { name: 'Mariya Takeuchi', scene: 'throwbacks', popularity: 62, genres: ['city pop', 'j-pop'], albums: [
    { title: 'VARIETY', released: '1984-04-25', hits: ['Plastic Love', 'Mouichido', 'Honkide Only You'] },
  ] },
  { name: 'Stevie Wonder', scene: 'throwbacks', popularity: 77, genres: ['soul', 'motown', 'funk'], albums: [
    { title: 'Songs In the Key of Life', released: '1976-09-28', hits: ['Sir Duke', "Isn't She Lovely", 'I Wish', 'As'] },
  ] },
  { name: 'Talking Heads', scene: 'throwbacks', popularity: 71, genres: ['new wave', 'art punk'], albums: [
    { title: 'Remain In Light', hits: ['Once in a Lifetime', 'Born Under Punches (The Heat Goes On)'] },
    { title: 'Speaking In Tongues', hits: ['This Must Be the Place (Naive Melody)', 'Burning Down the House'] },
  ] },
  { name: 'Kate Bush', scene: 'throwbacks', popularity: 77, genres: ['art pop', 'art rock'], albums: [
    { title: 'Hounds of Love', released: '1985-09-16', hits: ['Running Up That Hill (A Deal With God)', 'Cloudbusting', 'Hounds of Love'] },
  ] },
];

const SHOWS = [
  { name: 'Song Exploder', publisher: 'Hrishikesh Hirway' },
  { name: 'Switched on Pop', publisher: 'Vulture' },
];

// --- Deezer client --------------------------------------------------------------------------

let lastCall = 0;
async function deezer(path, params = {}) {
  const url = new URL(`https://api.deezer.com/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const file = join(CACHE, `${createHash('sha1').update(url.href).digest('hex')}.json`);
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    // not cached yet
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = lastCall + 150 - Date.now(); // the API allows 50 requests per 5 seconds
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const res = await fetch(url, { headers: { 'user-agent': 'bside-demo-catalog' } });
    const json = res.ok ? await res.json() : null;
    if (json && !json.error) {
      await mkdir(CACHE, { recursive: true });
      await writeFile(file, JSON.stringify(json));
      return json;
    }
    console.warn(`  ${res.status} ${JSON.stringify(json?.error ?? '')} for ${url}, retrying`);
    await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
  }
  throw new Error(`Deezer request failed: ${url}`);
}

const sized = (url) => url.replace(/\/\d+x\d+-/, `/${COVER_SIZE}x${COVER_SIZE}-`);

// --- matching helpers ------------------------------------------------------------------------

const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/ - (single|ep)$/i, '')
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(/[^a-z0-9*]+/g, '');

const FEAT = /\s*[([](?:feat\.?|featuring|with)\s+([^)\]]+)[)\]]/i;
const REMASTER = /\s*[([][^)\]]*remaster[^)\]]*[)\]]/i;
const REMASTER_DASH = /\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?$/i;

function cleanTrack(name) {
  let featured = [];
  const m = name.match(FEAT);
  if (m) {
    featured = m[1].split(/\s*(?:,|&| and )\s*/).map((s) => s.trim()).filter(Boolean);
    name = name.replace(FEAT, '');
  }
  name = name.replace(REMASTER, '').replace(REMASTER_DASH, '').trim();
  return { name, featured };
}

function label(copyright) {
  if (!copyright) return null;
  let l = copyright
    .replace(/^this compilation\s*/i, '')
    .replace(/^[℗©]\s*(\d{4}(\s*,\s*\d{4})*)?\s*/u, '')
    .replace(/^(\d{4}\s+)/, '')
    .split(/\s+under (exclusive )?licen[cs]e/i)[0]
    .split(/\s+[℗©]/u)[0]
    .trim()
    .replace(/[.,]$/, '');
  return l || null;
}

function pickAlbum(results, artistName, wanted) {
  const target = norm(wanted.title);
  const candidates = results.filter(
    (r) => norm(r.artist.name) === norm(artistName) && norm(r.title) === target && r.nb_tracks > 3,
  );
  const exact = (r) => (r.title.toLowerCase() === wanted.title.toLowerCase() ? 0 : 1);
  const partial = (r) => (/\b(dis[ck]|cd|part)\s*\d/i.test(r.title) ? 1 : 0);
  candidates.sort(
    (a, b) =>
      partial(a) - partial(b) ||
      exact(a) - exact(b) ||
      Number(b.explicit_lyrics) - Number(a.explicit_lyrics) ||
      a.title.length - b.title.length ||
      a.nb_tracks - b.nb_tracks,
  );
  return candidates[0];
}

// --- build -----------------------------------------------------------------------------------

const catalog = { source: 'Deezer API', scenes: SCENES, artists: [], shows: [] };
let problems = 0;

for (const artist of ARTISTS) {
  if (!SCENES.includes(artist.scene)) throw new Error(`unknown scene ${artist.scene}`);
  const out = { name: artist.name, scene: artist.scene, popularity: artist.popularity, genres: artist.genres, picture: null, albums: [] };

  for (const wanted of artist.albums) {
    const q = `artist:"${artist.name}" album:"${wanted.title}"`;
    let search = await deezer('search/album', { q, limit: 25 });
    let col = pickAlbum(search.data, artist.name, wanted);
    if (!col) {
      search = await deezer('search/album', { q: `${artist.name} ${wanted.title}`, limit: 50 });
      col = pickAlbum(search.data, artist.name, wanted);
    }
    if (!col) {
      problems++;
      const near = search.data.map((r) => `${r.title} [${r.artist.name}]`).slice(0, 15);
      console.error(`✗ ${artist.name} — "${wanted.title}" not found. Some albums:\n    ${near.join('\n    ')}`);
      continue;
    }
    out.picture ??= col.artist.picture_xl ? sized(col.artist.picture_xl) : null;
    const album = await deezer(`album/${col.id}`);
    const tracks = album.tracks.data.map((s, i) => {
      const { name, featured } = cleanTrack(s.title);
      return {
        name,
        featured,
        disc: 1,
        number: i + 1,
        duration_ms: s.duration * 1000,
        explicit: Boolean(s.explicit_lyrics),
        hit: false,
      };
    });
    const missingHits = [];
    for (const h of wanted.hits ?? []) {
      const t = tracks.find((t) => norm(t.name) === norm(h)) ?? tracks.find((t) => norm(t.name).startsWith(norm(h)));
      if (t) t.hit = true;
      else missingHits.push(h);
    }
    if (missingHits.length) {
      problems++;
      console.error(`✗ ${artist.name} — ${album.title}: hits not found: ${missingHits.join(', ')}\n    tracks: ${tracks.map((t) => t.name).join(' | ')}`);
    }
    // Keep every hit, then fill with the album in running order, skipping short interludes.
    const keep = new Set(tracks.filter((t) => t.hit));
    for (const t of tracks) {
      if (keep.size >= MAX_TRACKS) break;
      if (t.duration_ms >= 75_000) keep.add(t);
    }
    const kept = tracks.filter((t) => keep.has(t)).map(({ featured, ...t }) => (featured.length ? { ...t, featured } : t));

    out.albums.push({
      title: album.title,
      album_type: album.record_type === 'single' ? 'single' : album.record_type === 'compile' ? 'compilation' : 'album',
      release_date: wanted.released ?? album.release_date,
      label: label(album.label),
      total_tracks: album.nb_tracks,
      cover: sized(album.cover_xl),
      tracks: kept,
    });
    console.log(`✓ ${artist.name} — ${album.title} (${kept.length}/${tracks.length} tracks, ${album.release_date}, ${album.label})`);
  }
  catalog.artists.push(out);
}

for (const show of SHOWS) {
  const res = await deezer('search/podcast', { q: show.name, limit: 10 });
  const pod = res.data.find((r) => norm(r.title) === norm(show.name));
  if (!pod) {
    problems++;
    console.error(`✗ podcast "${show.name}" not found: ${res.data.map((r) => r.title).join(' | ')}`);
    continue;
  }
  const eps = await deezer(`podcast/${pod.id}/episodes`, { limit: 20 });
  const episodes = eps.data
    .filter((r) => r.duration > 10 * 60)
    .slice(0, 8)
    .map((r) => ({ name: r.title, duration_ms: r.duration * 1000 }));
  catalog.shows.push({ name: pod.title, publisher: show.publisher, cover: sized(pod.picture_xl), episodes });
  console.log(`✓ podcast ${pod.title} (${episodes.length} episodes)`);
}

const albums = catalog.artists.reduce((n, a) => n + a.albums.length, 0);
const tracks = catalog.artists.reduce((n, a) => n + a.albums.reduce((m, al) => m + al.tracks.length, 0), 0);
await writeFile(OUT, `${JSON.stringify(catalog, null, 1)}\n`);
console.log(`\n${catalog.artists.length} artists, ${albums} albums, ${tracks} tracks, ${catalog.shows.length} shows → ${OUT}`);
if (problems) {
  console.error(`${problems} problem(s); fix the source lists above and rerun.`);
  process.exitCode = 1;
}
