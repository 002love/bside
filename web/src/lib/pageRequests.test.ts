import { describe, expect, it } from 'vitest';
import type { ContextSummary } from '@/types/api';
import { buildApiUrl, historyUrl, playlistTracksUrl } from './pageRequests';

const context = (fields: Partial<ContextSummary>): ContextSummary =>
  ({
    user_uri: 'spotify:user:anna',
    context_uri: 'spotify:playlist:p1',
    context_name: 'Mix',
    context_type: 'playlist',
    listeners: [{ user_uri: 'spotify:user:anna', user_name: 'Anna', image_url: null }],
    ...fields,
  }) as ContextSummary;

const paramsOf = (url: string | null) =>
  Object.fromEntries(new URLSearchParams(url?.split('?')[1]).entries());

describe('buildApiUrl', () => {
  it('encodes values and leaves out empty ones', () => {
    expect(buildApiUrl('/api/overview', { users: 'spotify:user:a&b', days: 30 })).toBe(
      '/api/overview?users=spotify%3Auser%3Aa%26b&days=30',
    );
    expect(buildApiUrl('/api/overview', { users: '', days: null })).toBe('/api/overview');
  });
});

describe('historyUrl', () => {
  it('asks for the first page unless told otherwise', () => {
    expect(historyUrl(null, 30)).toBe('/api/history?limit=50&offset=0&days=30');
    expect(historyUrl('a', null, { offset: 50, query: 'x y' })).toBe(
      '/api/history?limit=50&offset=50&users=a&q=x+y',
    );
  });
});

describe('playlistTracksUrl', () => {
  it('limits a playlist only one person played to that person', () => {
    expect(paramsOf(playlistTracksUrl(context({}), null, null, 30))).toEqual({
      friend: 'spotify:user:anna',
      days: '30',
      context: 'spotify:playlist:p1',
    });
  });

  it('covers everyone, or the people picked, when several played it', () => {
    const listeners = ['anna', 'bob'].map((name) => ({
      user_uri: `spotify:user:${name}`,
      user_name: name,
      image_url: null,
    }));
    const shared = context({ listeners });
    expect(paramsOf(playlistTracksUrl(shared, null, null, null))).toEqual({
      context: 'spotify:playlist:p1',
    });
    expect(paramsOf(playlistTracksUrl(shared, null, 'spotify:user:bob', null))).toEqual({
      users: 'spotify:user:bob',
      context: 'spotify:playlist:p1',
    });
  });

  it('always asks for the owner of Liked Songs, whoever is picked', () => {
    const liked = context({
      context_uri: 'spotify:user:anna:collection',
      context_type: 'liked_songs',
    });
    expect(paramsOf(playlistTracksUrl(liked, null, 'spotify:user:bob', null))).toEqual({
      friend: 'spotify:user:anna',
      context: 'spotify:user:anna:collection',
    });
  });

  it('falls back to a linked playlist that is not in the library, and to nothing', () => {
    expect(paramsOf(playlistTracksUrl(null, 'spotify:playlist:p2', null, null))).toEqual({
      context: 'spotify:playlist:p2',
    });
    expect(playlistTracksUrl(null, null, null, 30)).toBeNull();
  });
});
