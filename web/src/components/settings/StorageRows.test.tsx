// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageRows } from '@/components/settings/StorageRows';
import type { Storage } from '@/lib/storageApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MB = 1024 * 1024;
let container: HTMLDivElement;
let root: Root;
let storage: Storage;
let sent: { url: string; body: unknown }[];

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (init?.method) sent.push({ url, body: JSON.parse(String(init.body)) });
  if (url === '/api/storage/clear') {
    const { what } = JSON.parse(String(init?.body)) as { what: 'songs' | 'pictures' };
    storage = { ...storage, [what]: { ...storage[what], bytes: 0 } };
  }
  return new Response(JSON.stringify(storage));
}

const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(async () => {
  storage = {
    songs: { bytes: 214 * MB, limit_mb: 512, limits_mb: [256, 512, 1024] },
    pictures: { bytes: 38 * MB, limit_mb: 256, limits_mb: [128, 256] },
  };
  sent = [];
  vi.stubGlobal('fetch', vi.fn(answer));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('StorageRows', () => {
  it('says what songs and pictures take, and clears one without the other', async () => {
    await act(async () => root.render(<StorageRows />));
    expect(container.textContent).toContain('214 MB');
    expect(container.textContent).toContain('38.0 MB');
    expect(container.textContent).toContain('Room for about 50 songs');

    await act(async () => button('Clear songs')!.click());
    expect(sent).toEqual([{ url: '/api/storage/clear', body: { what: 'songs' } }]);
    expect(container.textContent).toContain('Nothing yet');
    expect(container.textContent).toContain('38.0 MB');
    expect(button('Clear songs')!.disabled).toBe(true);
    expect(button('Clear pictures')!.disabled).toBe(false);
  });

  it('has no songs without the built-in player', async () => {
    storage = { ...storage, songs: null };
    await act(async () => root.render(<StorageRows />));
    expect(button('Clear songs')).toBeNull();
    expect(button('Clear pictures')).not.toBeNull();
  });
});
