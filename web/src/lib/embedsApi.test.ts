import { describe, expect, it } from 'vitest';
import { buildReadmeSnippet } from './embedsApi';

describe('embedsApi snippet helpers', () => {
  it('generates a README snippet for both GitHub themes', () => {
    const snippet = buildReadmeSnippet('https://bside.example.com/embed/', {
      kind: 'stats',
      theme: 'dark',
      compact: false,
      days: 30,
      metric: 'time',
    });
    expect(snippet).toBe(
      [
        '<a href="https://github.com/002love/bside">',
        '  <picture>',
        '    <source media="(prefers-color-scheme: dark)" srcset="https://bside.example.com/embed/stats.svg?theme=dark&amp;days=30&amp;metric=time">',
        '    <img alt="My last 30 days on Spotify, via bside" src="https://bside.example.com/embed/stats.svg?theme=light&amp;days=30&amp;metric=time">',
        '  </picture>',
        '</a>',
      ].join('\n'),
    );
  });

  it('puts cards from a relay under the address the relay gave', () => {
    const snippet = buildReadmeSnippet('https://relay.example.com/cards/k3j9x2m4p7qa', {
      kind: 'now-playing',
      theme: 'dark',
      compact: true,
      days: 30,
    });
    expect(snippet).toContain(
      'src="https://relay.example.com/cards/k3j9x2m4p7qa/now-playing.svg?theme=light&amp;compact=1"',
    );
    // Without the options of the card: they change how it looks, not where it leads.
    expect(snippet).toContain(
      '<a href="https://relay.example.com/cards/k3j9x2m4p7qa/now-playing">',
    );
  });

  it('wraps scarf snippets in attribution links too', () => {
    const scarfStats = buildReadmeSnippet('https://bside.dentry.rocks/cards/k3j9x2m4p7qa', {
      kind: 'stats',
      style: 'scarf',
      theme: 'dark',
      compact: false,
      days: 30,
    });
    expect(scarfStats).toContain('<a href="https://github.com/002love/bside">');
    expect(scarfStats).toContain('style=scarf');

    const scarfNow = buildReadmeSnippet('https://bside.dentry.rocks/cards/k3j9x2m4p7qa', {
      kind: 'now-playing',
      style: 'scarf',
      theme: 'dark',
      compact: false,
      days: 30,
    });
    expect(scarfNow).toContain(
      '<a href="https://bside.dentry.rocks/cards/k3j9x2m4p7qa/now-playing">',
    );
    expect(scarfNow).toContain('style=scarf');
  });

  it('gives OBS the bare address of the overlay', () => {
    const opts = { kind: 'overlay', theme: 'dark', compact: false, days: 30 } as const;
    expect(buildReadmeSnippet('http://127.0.0.1:8787/embed', opts)).toBe(
      'http://127.0.0.1:8787/embed/overlay',
    );
  });
});
