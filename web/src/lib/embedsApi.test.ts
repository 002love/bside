import { describe, expect, it } from 'vitest';
import {
  buildEmbedPath,
  buildEmbedUrl,
  buildReadmeSnippet,
  normalizeBaseUrl,
} from './embedsApi';

describe('embedsApi snippet helpers', () => {
  it('normalizes public base URLs and falls back to origin', () => {
    expect(normalizeBaseUrl('https://bside.example.com///', 'http://127.0.0.1:8787')).toBe(
      'https://bside.example.com',
    );
    expect(normalizeBaseUrl('   ', 'http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787');
    expect(normalizeBaseUrl('not-a-url', 'http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
  });

  it('builds now-playing and stats SVG paths cleanly', () => {
    expect(
      buildEmbedPath({ kind: 'now-playing', theme: 'dark', compact: false, days: 30 }),
    ).toBe('/embed/now-playing.svg?theme=dark');
    expect(
      buildEmbedPath({ kind: 'now-playing', theme: 'light', compact: true, days: 30 }),
    ).toBe('/embed/now-playing.svg?theme=light&compact=1');
    expect(
      buildEmbedPath({ kind: 'stats', theme: 'dark', compact: false, days: 7 }),
    ).toBe('/embed/stats.svg?theme=dark&days=7');
    expect(
      buildEmbedPath({
        kind: 'overlay',
        theme: 'dark',
        compact: true,
        days: 30,
        alignRight: true,
        hideIdle: true,
      }),
    ).toBe('/embed/overlay?compact=1&align=right&hide_idle=1');
  });

  it('adds stats options only where they change the card', () => {
    const stats = { kind: 'stats', theme: 'dark', compact: false, days: 30 } as const;
    expect(buildEmbedPath({ ...stats, metric: 'plays', layout: 'calendar' })).toBe(
      '/embed/stats.svg?theme=dark&days=30',
    );
    expect(buildEmbedPath({ ...stats, metric: 'time', layout: 'bars' })).toBe(
      '/embed/stats.svg?theme=dark&days=30&metric=time&layout=bars',
    );
    expect(buildEmbedPath({ ...stats, days: 7, metric: 'tracks', layout: 'bars' })).toBe(
      '/embed/stats.svg?theme=dark&days=7&metric=tracks',
    );
    expect(buildEmbedPath({ ...stats, compact: true, layout: 'bars' })).toBe(
      '/embed/stats.svg?theme=dark&compact=1&days=30',
    );
  });

  it('generates a README snippet for both GitHub themes', () => {
    const snippet = buildReadmeSnippet('https://bside.example.com/', {
      kind: 'stats',
      theme: 'dark',
      compact: false,
      days: 30,
      metric: 'time',
    });
    expect(snippet).toBe(
      [
        '<picture>',
        '  <source media="(prefers-color-scheme: dark)" srcset="https://bside.example.com/embed/stats.svg?theme=dark&amp;days=30&amp;metric=time">',
        '  <img alt="My last 30 days on Spotify, via bside" src="https://bside.example.com/embed/stats.svg?theme=light&amp;days=30&amp;metric=time">',
        '</picture>',
      ].join('\n'),
    );

    expect(
      buildEmbedUrl('https://bside.example.com/', {
        kind: 'overlay',
        theme: 'dark',
        compact: false,
        days: 30,
      }),
    ).toBe('https://bside.example.com/embed/overlay');
  });
});
