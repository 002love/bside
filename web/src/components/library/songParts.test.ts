import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPartLoader,
  findSongs,
  joinParts,
  orderMark,
  partsOf,
  sortSongs,
} from '@/components/library/songParts';
import { testSong } from '@/components/library/testSongs';
import type { ListPart, Song } from '@/types/library';

describe('sortSongs', () => {
  const by = (name: string) => [{ uri: '', name }];
  const songs = [
    testSong('1', { name: 'track 10', artists: by('beta'), added_at_ms: 5 }),
    testSong('2', { name: 'Track 2', artists: by('Alpha'), added_at_ms: 9 }),
    testSong('3', { name: 'élan', artists: by('Beta'), added_at_ms: null }),
  ];
  const ids = (list: readonly Song[]) => list.map((song) => song.row_id).join('');

  it('sorts as people would and keeps the order of what is equal', () => {
    expect(ids(sortSongs(songs, 'own'))).toBe('123');
    expect(ids(sortSongs(songs, 'added'))).toBe('213');
    expect(ids(sortSongs(songs, 'title'))).toBe('321');
    expect(ids(sortSongs(songs, 'artist'))).toBe('213');
    expect(ids(songs)).toBe('123');
  });

  it('puts songs next to each other that sound well together', () => {
    const key = (camelot: string) => ({ name: '', camelot, color: '#ffffff' });
    const tuned = [
      testSong('1', { bpm: 128, key: key('10A') }),
      testSong('2'),
      testSong('3', { bpm: 98, key: key('2B') }),
      testSong('4', { bpm: 124, key: key('2A') }),
      testSong('5', { bpm: 90, key: key('10A') }),
    ];
    expect(ids(sortSongs(tuned, 'tempo'))).toBe('53412');
    expect(ids(sortSongs(tuned, 'key'))).toBe('43512');
  });
});

describe('findSongs', () => {
  const songs = [
    testSong('1', { name: 'Midnight City', artists: [{ uri: '', name: 'Zoë' }] }),
    null,
    testSong('2', { name: 'City Lights', album: { uri: '', name: 'After Midnight' } }),
    testSong('3', { name: 'Don’t Look', album: null }),
  ];
  const found = (typed: string) => findSongs(songs, typed).map((song) => song.row_id);

  it('looks for every word in the title, the artists and the album', () => {
    expect(found('midnight')).toEqual(['1', '2']);
    expect(found(' MIDNIGHT  zoe ')).toEqual(['1']);
    expect(found('lights artist')).toEqual(['2']);
    expect(found("don't")).toEqual(['3']);
    expect(found('nothing')).toEqual([]);
  });

  it('reads the names of a song once, no matter how often and in which order it is looked for', () => {
    const song = testSong('1');
    const read = vi.fn(() => 'Midnight City');
    Object.defineProperty(song, 'name', { get: read });
    expect(findSongs([song], 'm')).toEqual([song]);
    expect(findSongs([testSong('2'), song], 'mi')).toEqual([song]);
    expect(findSongs([song], 'x')).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('knows a song by its new name when it comes again with another one', () => {
    const song = testSong('1', { name: 'Before' });
    expect(findSongs([song], 'before')).toHaveLength(1);
    expect(findSongs([{ ...song, name: 'After' }], 'before')).toHaveLength(0);
  });
});

describe('parts of a list', () => {
  it('finds the parts that some rows are in', () => {
    expect(partsOf(0, 20, 1000)).toEqual([0]);
    expect(partsOf(190, 410, 1000)).toEqual([0, 200, 400]);
    expect(partsOf(950, 1200, 1000)).toEqual([800]);
    expect(partsOf(0, 0, 0)).toEqual([]);
  });

  it('leaves room for what is not loaded and drops what is past the end', () => {
    const songs = joinParts(new Map([[2, [testSong('c'), testSong('d')]]]), 3);
    expect(songs.map((song) => song?.row_id ?? null)).toEqual([null, null, 'c']);
  });

  it('notices songs that were added or moved, but not a song that was saved', () => {
    const [a, b] = [testSong('a'), testSong('b')];
    const list = (items: Song[], total = 2): ListPart<Song> => ({ items, total, offset: 0 });
    const mark = orderMark(list([a, b]));
    expect(orderMark(list([{ ...a, is_saved: true }, b]))).toBe(mark);
    expect(orderMark(list([b, a]))).not.toBe(mark);
    expect(orderMark(list([a, b], 3))).not.toBe(mark);
  });
});

describe('createPartLoader', () => {
  let asked: { offset: number; done: () => void; fail: () => void }[];
  const onPart = vi.fn();
  const load = (offset: number) =>
    new Promise<ListPart<Song>>((resolve, reject) =>
      asked.push({
        offset,
        done: () => resolve({ items: [testSong(String(offset))], offset, total: 999 }),
        fail: () => reject(new Error('busy')),
      }),
    );
  const offsets = () => asked.map((request) => request.offset);

  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    onPart.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('asks for a few parts at a time and for none twice', async () => {
    const loader = createPartLoader({ load, onPart, atOnce: 2 });
    loader.want([200, 400, 600]);
    loader.want([400, 600]);
    expect(offsets()).toEqual([200, 400]);
    asked[0].done();
    await vi.advanceTimersByTimeAsync(0);
    expect(offsets()).toEqual([200, 400, 600]);
    expect(onPart).toHaveBeenCalledWith(200, [expect.objectContaining({ row_id: '200' })]);
  });

  it('loads the place one is at before what was wished for earlier', async () => {
    const loader = createPartLoader({ load, onPart, atOnce: 1 });
    loader.want([200, 400]);
    loader.want([2000]);
    asked[0].done();
    await vi.advanceTimersByTimeAsync(0);
    expect(offsets()).toEqual([200, 2000]);
  });

  it('waits before it tries again, longer each time, and does not give up', async () => {
    const loader = createPartLoader({ load, onPart, retryMs: 1000 });
    loader.want([200]);
    asked[0].fail();
    await vi.advanceTimersByTimeAsync(900);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(asked).toHaveLength(2);
    for (let tries = 2; tries < 50; tries += 1) {
      asked[tries - 1].fail();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(asked).toHaveLength(tries + 1);
    }
    asked[49].done();
    await vi.advanceTimersByTimeAsync(0);
    expect(onPart).toHaveBeenCalledOnce();
  });

  it('is quiet once it was stopped', async () => {
    const loader = createPartLoader({ load, onPart });
    loader.want([200, 400, 600]);
    loader.stop();
    asked[0].done();
    asked[1].fail();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(offsets()).toEqual([200, 400]);
    expect(onPart).not.toHaveBeenCalled();
  });
});
