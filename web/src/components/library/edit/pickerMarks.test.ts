import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markOf, pickSong, picked } from '@/components/library/edit/pickerMarks';
import { holdingUrl, isHolding } from '@/lib/libraryApi';
import { cachedResource, clearResourceCache, putResource } from '@/lib/resourceCache';

let song = '';
let songs = 0;
const LIST = 'spotify:playlist:a';

interface Sent {
  path: string;
  answer: (value: unknown, status?: number) => Promise<void>;
}
let sent: Sent[];
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

/** What the picker shows for the playlist. */
const mark = () => {
  const held = cachedResource(holdingUrl(song), isHolding);
  return markOf(picked(), song, LIST, held && new Set(held.playlists));
};
const know = (...playlists: string[]) => putResource(holdingUrl(song), { playlists });

beforeEach(() => {
  // A song of its own for each test: what was picked is remembered by song.
  song = `spotify:track:${(songs += 1)}`;
  clearResourceCache();
  sent = [];
  vi.stubGlobal('fetch', (path: string) => {
    return new Promise((resolve) => {
      sent.push({
        path,
        answer: async (value, status = 200) => {
          resolve(new Response(JSON.stringify(value), { status }));
          await settle();
        },
      });
    });
  });
});

describe('a playlist that was pressed', () => {
  it('has the song before the server says so, and after it did', async () => {
    know();
    const done = pickSong(song, LIST, true, false);
    expect(mark()).toBe(true);
    await settle();
    await sent[0].answer({ added: 1, total_songs: 2 });
    expect(await done).toBe('done');
    expect(mark()).toBe(true);
    expect(cachedResource(holdingUrl(song), isHolding)).toEqual({ playlists: [LIST] });
  });

  it('goes back when the server refuses', async () => {
    know(LIST);
    const done = pickSong(song, LIST, false, true);
    const refused = expect(done).rejects.toMatchObject({ code: 'not_allowed' });
    expect(mark()).toBe(false);
    await settle();
    await sent[0].answer({ code: 'not_allowed', error: 'no' }, 403);
    await refused;
    expect(mark()).toBe(true);
  });

  it('ends up as it was pressed last, without a request for each press', async () => {
    know();
    const done = pickSong(song, LIST, true, false);
    void pickSong(song, LIST, false, true);
    void pickSong(song, LIST, true, false);
    void pickSong(song, LIST, false, true);
    expect(mark()).toBe(false);
    await settle();
    await sent[0].answer({ added: 1, total_songs: 2 });
    expect(mark()).toBe(false);
    await sent[1].answer({ total_songs: 1 });
    await done;
    expect(sent.map(({ path }) => path)).toEqual([
      '/api/playlist/songs/add',
      '/api/playlist/songs/remove',
    ]);
    expect(mark()).toBe(false);
  });

  it('goes back only as far as the changes went that worked', async () => {
    know();
    const done = pickSong(song, LIST, true, false);
    const refused = expect(done).rejects.toMatchObject({ status: 502 });
    void pickSong(song, LIST, false, true);
    await settle();
    await sent[0].answer({ added: 1, total_songs: 2 });
    await sent[1].answer({ code: 'spotify_failed' }, 502);
    await refused;
    expect(mark()).toBe(true);
  });

  it('sends nothing more when two presses are one too many', async () => {
    know();
    const done = pickSong(song, LIST, true, false);
    void pickSong(song, LIST, false, true);
    void pickSong(song, LIST, true, false);
    await settle();
    await sent[0].answer({ added: 1, total_songs: 2 });
    await done;
    expect(sent).toHaveLength(1);
    expect(mark()).toBe(true);
  });

  it('does not undo a song added on another device when an old unchecked row is pressed twice', async () => {
    know();
    const done = pickSong(song, LIST, true, false);
    void pickSong(song, LIST, false, true);
    await settle();
    await sent[0].answer({ added: 0, total_songs: 2 });
    expect(sent).toHaveLength(1);
    expect(await done).toBe('was-there');
    expect(mark()).toBe(true);
  });
});

describe('while nobody knows where the song is', () => {
  it('has no mark until it is pressed, and keeps it then', async () => {
    expect(mark()).toBeNull();
    const done = pickSong(song, LIST, true, null);
    await settle();
    await sent[0].answer({ added: 1, total_songs: 2 });
    expect(await done).toBe('done');
    expect(mark()).toBe(true);
    // An answer that comes later knows better.
    know();
    expect(mark()).toBe(false);
  });

  it('says that the song was there, and does not take it out with a second press', async () => {
    const done = pickSong(song, LIST, true, null);
    void pickSong(song, LIST, false, true);
    await settle();
    await sent[0].answer({ added: 0, total_songs: 2 });
    expect(await done).toBe('was-there');
    expect(sent).toHaveLength(1);
    expect(mark()).toBe(true);
  });
});
