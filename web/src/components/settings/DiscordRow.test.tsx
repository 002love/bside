// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { DiscordRow } from '@/components/settings/DiscordRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player = { track: { uri: 'spotify:track:1', cover_url: 'https://i.scdn.co/image/first' }, isPlaying: true, isPaused: false };
vi.mock('@/headless', () => ({ usePlayerState: () => player }));

const defaults = {
  enabled: false, show_cover: true, show_progress: true, show_context: true,
  daily_stat: 'off', spotify_button: true, bside_button: true,
};

let root: Root;
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function render(settings: typeof defaults | null, fail = false) {
  let current = settings;
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/discord/preview') return Response.json({
      details: 'First song', state: 'Artist A · 2 plays today',
      assets: current?.show_cover ? { large_image: player.track.cover_url } : undefined,
      timestamps: { start: 100, end: 280 },
      buttons: [
        { label: 'Listen on Spotify', url: 'https://open.spotify.com/track/1' },
        ...(current?.bside_button ? [{ label: 'Open bside', url: 'https://bside.dentry.rocks/#open-bside' }] : []),
      ],
    });
    if (init?.method === 'PUT' && fail) return new Response(null, { status: 500 });
    if (init?.body) current = JSON.parse(String(init.body));
    return Response.json(current);
  });
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div');
  root = createRoot(container);
  await act(async () => root.render(<DiscordRow />));
  const toggle = (name: string) => {
    const label = Array.from(container.querySelectorAll('label')).find((l) => l.textContent?.startsWith(name))!;
    return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="switch"]')).find((b) => b.id === label.htmlFor)!;
  };
  const expand = () => act(async () => container.querySelector<HTMLButtonElement>('[aria-expanded]')!.click());
  return { request, container, toggle, expand };
}

it('shares in one click without asking for an app ID and does not poll while collapsed', async () => {
  const { request, container, toggle } = await render(defaults);
  expect(container.querySelector('input')).toBeNull();
  for (const enabled of [true, false]) {
    await act(async () => toggle('Discord').click());
    expect(toggle('Discord').getAttribute('aria-checked')).toBe(String(enabled));
    expect(request).toHaveBeenLastCalledWith('/api/discord/settings', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ ...defaults, enabled }),
    }));
  }
  expect(request).toHaveBeenCalledTimes(3);
});

it('lets people customize before sharing', async () => {
  const { container, toggle, expand, request } = await render(defaults);
  await expand();
  expect(container.textContent).not.toContain('First song');
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => toggle('Album cover').click());
  const plays = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((b) => b.textContent === 'Plays')!;
  await act(async () => plays.click());
  expect(request).toHaveBeenCalledWith('/api/discord/settings', expect.objectContaining({
    body: JSON.stringify({ ...defaults, show_cover: false, daily_stat: 'plays' }),
  }));
  await act(async () => toggle('Discord').click());
  expect(container.textContent).toContain('Artist A · 2 plays today');
  expect(container.textContent).toContain('03:00');
  expect(container.querySelector('a')?.href).toBe('https://open.spotify.com/track/1');
});

it('links to bside independently of Spotify and shows the current track cover', async () => {
  const { container, toggle, expand } = await render({ ...defaults, enabled: true });
  await expand();
  const links = () => Array.from(container.querySelectorAll('a')).map((a) => [a.textContent, a.href]);
  expect(links()).toEqual([
    ['Listen on Spotify', 'https://open.spotify.com/track/1'],
    ['Open bside', 'https://bside.dentry.rocks/#open-bside'],
  ]);
  const cover = () => decodeURIComponent(container.querySelector('img')?.src ?? '');
  expect(cover()).toContain(player.track.cover_url);
  const original = player.track;
  try {
    player.track = { uri: 'spotify:track:2', cover_url: 'https://i.scdn.co/image/second' };
    await act(async () => root.render(<DiscordRow />));
    expect(cover()).toContain(player.track.cover_url);
    await act(async () => toggle('Album cover').click());
    expect(container.querySelector('img')).toBeNull();
    await act(async () => toggle('Open bside').click());
    expect(links()).toEqual([['Listen on Spotify', 'https://open.spotify.com/track/1']]);
  } finally {
    player.track = original;
  }
});

it('keeps the previous setting when saving fails', async () => {
  const { toggle } = await render(defaults, true);
  await act(async () => toggle('Discord').click());
  expect(toggle('Discord').getAttribute('aria-checked')).toBe('false');
});

it('hides the feature on a remote server', async () => {
  const { container } = await render(null);
  expect(container.textContent).toBe('');
});
