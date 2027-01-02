// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { EmbedSettings } from '@/components/settings/EmbedSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const player: {
  track: { uri: string; cover_url: string };
  isPlaying: boolean;
  isPaused: boolean;
  isBuffering: boolean;
  connected: boolean;
} = {
  track: { uri: 'spotify:track:1', cover_url: 'https://i.scdn.co/image/first' },
  isPlaying: true,
  isPaused: false,
  isBuffering: false,
  connected: true,
};
vi.mock('@/headless', () => ({ usePlayerState: () => player }));

const defaults = {
  enabled: false,
  show_cover: true,
  show_progress: true,
  show_context: true,
  daily_stat: 'off',
  spotify_button: true,
  bside_button: true,
};

const embedResponse = {
  settings: {
    now_playing_enabled: false,
    stats_enabled: false,
    overlay_enabled: false,
    default_theme: 'dark',
    default_stats_days: 30,
    relay_url: null,
    public_base_url: null,
    relay_cards_enabled: false,
  },
  relay: { card_base_url: null, last_update_ms: null, error: null },
  default_relay_url: null,
  api_token_configured: false,
  api_token_source: 'none',
  api_token_preview: null,
};

let root: Root;
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function render(settings: typeof defaults | null, fail = false) {
  let current = settings;
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/embeds/settings') return Response.json(embedResponse);
    if (url === '/api/discord/preview') {
      return Response.json({
        details: 'First song',
        state: 'Artist A · 2 plays today',
        assets: current?.show_cover
          ? {
              large_image: player.track.cover_url,
              small_image: 'icon-maskable-512',
              small_text: 'bside',
            }
          : undefined,
        timestamps: { start: 100, end: 280 },
        buttons: [
          { label: 'Listen on Spotify', url: 'https://open.spotify.com/track/1' },
          ...(current?.bside_button
            ? [{ label: 'Open bside', url: 'https://bside.dentry.rocks/#open-bside' }]
            : []),
        ],
      });
    }
    if (url === '/api/discord/settings') {
      if (init?.method === 'PUT' && fail) return new Response(null, { status: 500 });
      if (init?.body) current = JSON.parse(String(init.body));
      return Response.json(current);
    }
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div');
  root = createRoot(container);
  await act(async () => root.render(<EmbedSettings profile={null} onOpenLinks={vi.fn()} />));

  const discordTab = () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find(
      (b) => b.textContent?.trim() === 'Discord',
    );
  const openDiscord = () => act(async () => discordTab()!.click());
  const toggle = (name: string) => {
    const label = Array.from(container.querySelectorAll('label')).find((l) =>
      l.textContent?.startsWith(name),
    )!;
    return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="switch"]')).find(
      (b) => b.id === label.htmlFor,
    )!;
  };
  return { request, container, toggle, discordTab, openDiscord };
}

it('shares in one click without asking for an app ID and does not poll while disabled', async () => {
  const { request, container, toggle, openDiscord } = await render(defaults);
  await openDiscord();
  expect(container.querySelector('input')).toBeNull();
  const previewCallsBefore = request.mock.calls.filter(([u]) => u === '/api/discord/preview').length;
  expect(previewCallsBefore).toBe(0);

  for (const enabled of [true, false]) {
    await act(async () => toggle('Show on Discord').click());
    expect(toggle('Show on Discord').getAttribute('aria-checked')).toBe(String(enabled));
    expect(request).toHaveBeenCalledWith(
      '/api/discord/settings',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ ...defaults, enabled }),
      }),
    );
  }
});

it('lets people customize before sharing and previews live once enabled', async () => {
  const { container, toggle, openDiscord, request } = await render(defaults);
  await openDiscord();
  expect(container.textContent).not.toContain('First song');
  await act(async () => toggle('Album cover').click());
  const plays = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(
    (b) => b.textContent === 'Plays',
  )!;
  await act(async () => plays.click());
  expect(request).toHaveBeenCalledWith(
    '/api/discord/settings',
    expect.objectContaining({
      body: JSON.stringify({ ...defaults, show_cover: false, daily_stat: 'plays' }),
    }),
  );
  await act(async () => toggle('Show on Discord').click());
  expect(container.textContent).toContain('Artist A · 2 plays today');
  expect(container.textContent).toContain('03:00');
  expect(container.querySelector('a')?.href).toBe('https://open.spotify.com/track/1');
});

it('links to bside independently of Spotify and shows the current track cover', async () => {
  const { container, toggle, openDiscord } = await render({ ...defaults, enabled: true });
  await openDiscord();
  const links = () => Array.from(container.querySelectorAll('a')).map((a) => [a.textContent, a.href]);
  expect(links()).toEqual([
    ['Listen on Spotify', 'https://open.spotify.com/track/1'],
    ['Open bside', 'https://bside.dentry.rocks/#open-bside'],
  ]);
  const cover = () =>
    decodeURIComponent(
      container.querySelector('[aria-label="Discord preview"] img')?.getAttribute('src') ?? '',
    );
  expect(cover()).toContain(player.track.cover_url);
  const original = player.track;
  try {
    player.track = { uri: 'spotify:track:2', cover_url: 'https://i.scdn.co/image/second' };
    await act(async () => root.render(<EmbedSettings profile={null} onOpenLinks={vi.fn()} />));
    expect(cover()).toContain(player.track.cover_url);
    expect(
      container.querySelector('[aria-label="Discord preview"] img[src="/icon-maskable-512.png"]'),
    ).not.toBeNull();
    await act(async () => toggle('Album cover').click());
    expect(container.querySelector('[aria-label="Discord preview"] img')).toBeNull();
    await act(async () => toggle('Open bside').click());
    expect(links()).toEqual([['Listen on Spotify', 'https://open.spotify.com/track/1']]);
  } finally {
    player.track = original;
  }
});

it('keeps the previous setting when saving fails', async () => {
  const { toggle, openDiscord } = await render(defaults, true);
  await openDiscord();
  await act(async () => toggle('Show on Discord').click());
  expect(toggle('Show on Discord').getAttribute('aria-checked')).toBe('false');
});

it('hides the Discord tile when the backend reports unavailable', async () => {
  const { discordTab } = await render(null);
  expect(discordTab()).toBeUndefined();
});

it('renders the Discord preview without a status dot and refreshes immediately after buffering or initial miss', async () => {
  vi.useFakeTimers();
  let previewCalls = 0;
  let current = { ...defaults, enabled: true };
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/embeds/settings') return Response.json(embedResponse);
    if (url === '/api/discord/preview') {
      previewCalls += 1;
      // First call while buffering, second call right after buffering finishes (simulating async lag),
      // third call returns the live activity within 250ms instead of waiting 4s.
      if (previewCalls < 3) return Response.json(null);
      return Response.json({
        details: 'First song',
        state: 'Artist A',
        assets: { large_image: player.track.cover_url },
        timestamps: { start: 100, end: 280 },
      });
    }
    if (url === '/api/discord/settings') {
      if (init?.body) current = JSON.parse(String(init.body));
      return Response.json(current);
    }
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  player.isBuffering = true;

  const container = document.createElement('div');
  root = createRoot(container);
  try {
    await act(async () => root.render(<EmbedSettings profile={null} onOpenLinks={vi.fn()} />));
    const discordTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'),
    ).find((b) => b.textContent?.trim() === 'Discord')!;
    await act(async () => discordTab.click());

    const preview = container.querySelector('[aria-label="Discord preview"]')!;
    expect(preview.querySelector('.rounded-full.h-2.w-2')).toBeNull();
    expect(preview.innerHTML).not.toContain('23a55a');
    expect(preview.textContent).toContain('Nothing playing');

    // Buffering finishes -> immediately polls again (call #2 returns null), then retries in 250ms (call #3 succeeds).
    player.isBuffering = false;
    await act(async () => root.render(<EmbedSettings profile={null} onOpenLinks={vi.fn()} />));
    expect(previewCalls).toBe(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(previewCalls).toBe(3);
    expect(preview.textContent).toContain('First song');
  } finally {
    player.isBuffering = false;
    vi.useRealTimers();
  }
});

it('does not spawn duplicate Discord preview polling chains on rapid hidden -> visible while in flight', async () => {
  vi.useFakeTimers();
  let previewCalls = 0;
  const pending: Array<() => void> = [];
  const current = { ...defaults, enabled: true };
  const previewPayload = {
    details: 'First song',
    state: 'Artist A',
    assets: { large_image: player.track.cover_url },
    timestamps: { start: 100, end: 280 },
  };
  const request = vi.fn(async (url: string) => {
    if (url === '/api/embeds/settings') return Response.json(embedResponse);
    if (url === '/api/discord/settings') return Response.json(current);
    if (url === '/api/discord/preview') {
      previewCalls += 1;
      if (previewCalls >= 2 && previewCalls <= 3) {
        await new Promise<void>((resolve) => pending.push(resolve));
      }
      return Response.json(previewPayload);
    }
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);

  const container = document.createElement('div');
  root = createRoot(container);
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    await act(async () => root.render(<EmbedSettings profile={null} onOpenLinks={vi.fn()} />));
    const discordTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'),
    ).find((b) => b.textContent?.trim() === 'Discord')!;
    await act(async () => discordTab.click());
    expect(previewCalls).toBe(1);

    // Advance 4s so poll #2 is in flight.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(previewCalls).toBe(2);
    expect(pending).toHaveLength(1);

    // Rapid hidden -> visible while poll #2 is in flight triggers poll #3.
    vis.mockReturnValue('hidden');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    vis.mockReturnValue('visible');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(previewCalls).toBe(3);
    expect(pending).toHaveLength(2);

    // Resolve both in-flight polls while visible.
    await act(async () => {
      pending.shift()?.();
      pending.shift()?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    // Over the next 12s (3 intervals at 4s), exactly 3 polls should fire — not 6.
    const before = previewCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_050);
    });
    expect(previewCalls - before).toBe(3);
  } finally {
    vis.mockRestore();
    vi.useRealTimers();
  }
});
