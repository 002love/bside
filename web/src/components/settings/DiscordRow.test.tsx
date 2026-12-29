// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { DiscordRow } from '@/components/settings/DiscordRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.unstubAllGlobals());

it('requires a public ID and an explicit switch, then keeps the ID when disabled', async () => {
  const request = vi.fn(async (_url: string, init?: RequestInit) =>
    new Response(init?.body ?? JSON.stringify({ enabled: false, application_id: '' })),
  );
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<DiscordRow />));
  const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle().disabled).toBe(true);
  const id = '1234567890123456789';
  const input = container.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, id);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(request).toHaveBeenCalledTimes(1);
  for (const enabled of [true, false]) {
    await act(async () => toggle().click());
    expect(toggle().getAttribute('aria-checked')).toBe(String(enabled));
    expect(request).toHaveBeenLastCalledWith('/api/discord/settings', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ enabled, application_id: id }),
    }));
  }
  await act(async () => root.unmount());
});
