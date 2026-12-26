// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { CoverBackdrop } from '@/components/lyrics/CoverBackdrop';
import type { AccentPalette } from '@/lib/extractColor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('is black while the DJ speaks, whose picture is blue', async () => {
  const box = document.createElement('div');
  const root = createRoot(box);
  const palette = { field: 'rgb(20, 40, 160)' } as AccentPalette;
  const field = async (songUri: string) => {
    await act(async () => root.render(<CoverBackdrop songUri={songUri} palette={palette} />));
    return (box.firstElementChild as HTMLElement).style.backgroundColor;
  };
  expect(await field('spotify:track:1')).toBe('rgb(20, 40, 160)');
  expect(await field('spotify:media:audio/voice')).toBe('var(--bg-canvas)');
  await act(async () => root.unmount());
});
