import { describe, expect, it } from 'vitest';
import { describeFeedItem } from './feed';
import type { FeedItem, FeedKind } from '@/types/feed';

function item(kind: FeedKind, over: Partial<FeedItem> = {}): FeedItem {
  return {
    kind,
    user_uri: 'spotify:user:maya',
    user_name: 'maya',
    user_image_url: null,
    at_ms: 1,
    artist_name: 'Mitski',
    track_name: 'The Frost',
    track_uri: 'spotify:track:1',
    cover_url: null,
    context_uri: null,
    context_name: null,
    count: 4,
    ...over,
  };
}

const say = (feedItem: FeedItem) =>
  describeFeedItem(feedItem)
    ?.parts.map((p) => p.text)
    .join('');

describe('describeFeedItem', () => {
  it.each<[FeedKind, string]>([
    ['artist_streak', 'maya has played Mitski 4 days in a row'],
    ['on_repeat', 'maya has The Frost on repeat'],
    ['new_artist', 'maya just got into Mitski'],
    ['shared_track', 'You and maya are both playing The Frost'],
    ['taste_match', 'You and maya are a 4% match'],
  ])('words %s', (kind, sentence) => {
    expect(say(item(kind))).toBe(sentence);
  });

  it('names an added playlist', () => {
    expect(say(item('playlist_added', { context_name: 'rain' }))).toBe(
      'maya added a playlist, rain',
    );
  });

  it('skips facts that miss their subject, and kinds it does not know', () => {
    expect(describeFeedItem(item('artist_streak', { artist_name: null }))).toBeNull();
    expect(describeFeedItem(item('on_repeat', { track_name: null }))).toBeNull();
    expect(describeFeedItem(item('playlist_added'))).toBeNull();
    expect(describeFeedItem(item('something_new' as FeedKind))).toBeNull();
  });
});
