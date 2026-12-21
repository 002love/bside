import { describe, expect, it } from 'vitest';
import { buildReadmeSnippet, normalizeBaseUrl } from './embedsApi';

describe('embedsApi snippet helpers', () => {
  it('normalizes public base URLs and falls back to origin', () => {
    expect(normalizeBaseUrl('https://bside.example.com///', 'http://127.0.0.1:8787')).toBe(
      'https://bside.example.com',
    );
    expect(normalizeBaseUrl('   ', 'http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787');
    expect(normalizeBaseUrl('not-a-url', 'http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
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
  });
});
