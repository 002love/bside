import { describe, expect, it } from 'vitest';
import type { ReleaseNote } from '@/types/updates';
import {
  compareVersions,
  formatReleaseDate,
  isAllowedMediaUrl,
  parseReleaseNotes,
  pickAutoOpenRelease,
  pickOtherVersions,
  pickPostUpdateRelease,
} from './releaseNotes';

function makeRelease(version: string, body: string, published_at = '2026-12-26T00:00:00Z'): ReleaseNote {
  return {
    version,
    name: `bside v${version}`,
    body,
    published_at,
    url: `https://github.com/002love/bside/releases/tag/v${version}`,
  };
}

describe('parseReleaseNotes', () => {
  it('cuts everything from What’s Changed onward and treats PR-list-only bodies as empty', () => {
    const prOnly = `## What's Changed
* perf: optimize scroll by @002love in https://github.com/002love/bside/pull/119

**Full Changelog**: https://github.com/002love/bside/compare/v0.28.0...v0.28.1`;

    const parsed = parseReleaseNotes(prOnly);
    expect(parsed.hasNotes).toBe(false);
    expect(parsed.hasPictures).toBe(false);
    expect(parsed.sections).toEqual([]);
  });

  it('parses feature sections with pictures, text-only sections, and compact Fixed lists', () => {
    const body = `## Talk to the DJ

![A talk with the DJ](https://github.com/user-attachments/assets/f5db2f80-7f85-46a8-8405-a01d04c1da26)

Spotify's DJ has a page of its own now. Press **Try it** or see [issues](https://github.com/002love/bside/issues).

## Music without Spotify open

When no Spotify is open, bside offers \`Soloist\`.

## Fixed

- Liked Songs stay in sync.
- Pause and play keep your queue.

## What's Changed
* feat: dj`;

    const parsed = parseReleaseNotes(body);
    expect(parsed.hasNotes).toBe(true);
    expect(parsed.hasPictures).toBe(true);
    expect(parsed.firstPictureUrl).toBe(
      'https://github.com/user-attachments/assets/f5db2f80-7f85-46a8-8405-a01d04c1da26',
    );
    expect(parsed.firstHeading).toBe('Talk to the DJ');
    expect(parsed.sections).toHaveLength(3);
    expect(parsed.sections[0].kind).toBe('media');
    expect(parsed.sections[0].media).toHaveLength(1);
    expect(parsed.sections[1].kind).toBe('text');
    expect(parsed.sections[2].kind).toBe('compact');
  });

  it('parses bold-only subheadings and markdown tables like v0.29.3', () => {
    const body = `## Big flashes on the right beat

Measured on 41 songs:

| | v0.29.2 | Now |
|---|---|---|
| Right on beat | 17% | 84% |

**Good to know:**

- **Calm** still has no flashes.`;

    const parsed = parseReleaseNotes(body);
    expect(parsed.sections).toHaveLength(1);
    expect(parsed.sections[0].blocks.map((b) => b.type)).toEqual([
      'paragraph',
      'table',
      'subheading',
      'list',
    ]);
    const table = parsed.sections[0].blocks[1];
    expect(table.type === 'table' && table.rows).toHaveLength(1);
    const sub = parsed.sections[0].blocks[2];
    expect(sub).toEqual({ type: 'subheading', text: 'Good to know:' });
  });

  it('rejects images from untrusted hosts', () => {
    expect(isAllowedMediaUrl('https://github.com/user-attachments/assets/abc')).toBe(true);
    expect(isAllowedMediaUrl('https://user-images.githubusercontent.com/1/2.png')).toBe(true);
    expect(isAllowedMediaUrl('https://evil.example.com/pic.png')).toBe(false);
    expect(isAllowedMediaUrl('http://github.com/user-attachments/assets/abc')).toBe(false);
    expect(isAllowedMediaUrl('javascript:alert(1)')).toBe(false);

    const parsed = parseReleaseNotes('## Feature\n\n![bad](https://evil.example.com/x.png)\n\nText.');
    expect(parsed.hasPictures).toBe(false);
    expect(parsed.sections[0].media).toEqual([]);
  });
});

describe('release selection helpers', () => {
  const releases = [
    makeRelease('0.38.0', '## DJ\n\nText without picture.'),
    makeRelease('0.37.1', '## Fixed\n\n- Patch fix.'),
    makeRelease(
      '0.37.0',
      '## Keep what you like\n\n![Album](https://github.com/user-attachments/assets/a1)\n\nNotes.',
    ),
    makeRelease(
      '0.36.0',
      '## Home page\n\n![Home](https://github.com/user-attachments/assets/a2)\n\nNotes.',
    ),
    makeRelease('0.35.0', '## Earlier\n\nText.'),
    makeRelease('0.34.0', '## Older\n\nText.'),
    makeRelease('0.33.0', '## Soloist\n\nText.'),
    makeRelease('0.32.0', '## More\n\nText.'),
  ];

  it('opens on 0.37.0 when jumping from 0.36.0 to 0.37.1', () => {
    const picked = pickAutoOpenRelease(releases, '0.37.1', '0.36.0');
    expect(picked?.release.version).toBe('0.37.0');
  });

  it('does not auto-open for patch-only updates', () => {
    expect(pickAutoOpenRelease(releases, '0.37.1', '0.37.0')).toBeNull();
  });

  it('falls back to the newest feature with a picture when skipping several versions', () => {
    const picked = pickAutoOpenRelease(releases, '0.38.0', '0.35.0');
    expect(picked?.release.version).toBe('0.37.0');
  });

  it('picks newest release with handwritten notes for the quiet line', () => {
    expect(pickPostUpdateRelease(releases, '0.37.1', '0.37.0')?.release.version).toBe('0.37.1');
    expect(compareVersions('0.38.0', '0.37.1')).toBeGreaterThan(0);
  });

  it('shows five other versions, or extends up to ten to reach updatedFrom', () => {
    const standard = pickOtherVersions(releases, '0.38.0', '0.37.0');
    expect(standard).toHaveLength(5);
    expect(standard[0].release.version).toBe('0.37.1');

    const extended = pickOtherVersions(releases, '0.38.0', '0.32.0');
    expect(extended).toHaveLength(7);
    expect(extended[extended.length - 1].release.version).toBe('0.32.0');
  });

  it('formats dates as day and month in the current year', () => {
    const now = new Date('2026-12-26T12:00:00Z');
    expect(formatReleaseDate('2026-12-26T01:44:55Z', now)).toBe('26 December');
    expect(formatReleaseDate('2025-11-04T12:00:00Z', now)).toBe('4 November 2025');
  });
});
