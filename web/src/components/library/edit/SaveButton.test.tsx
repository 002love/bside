// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RowSaveButton } from './SaveButton';
import { clearSavedSongs } from '@/lib/savedSongs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLElement;
const show = (uri: string) =>
  act(async () => root.render(<RowSaveButton song={{ uri, name: 'Nights' }} />));
const place = () => (box.firstElementChild as HTMLElement).className;
const label = () => box.querySelector('button')?.getAttribute('aria-label');

beforeEach(() => {
  clearSavedSongs();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ saved: ['spotify:track:2'] })));
  box = document.createElement('div');
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('the plus in a row', () => {
  it('has its place before it is known whether the song is saved, so nothing moves', async () => {
    await show('spotify:track:1');
    expect(label()).toBeUndefined();
    const before = place();
    await act(async () => new Promise((done) => setTimeout(done, 40)));
    expect(label()).toBe('Save Nights to Liked Songs');
    expect(box.querySelector('button')!.className).toContain('group-hover:opacity-100');
    expect(place()).toBe(before);

    await show('spotify:track:2');
    await act(async () => new Promise((done) => setTimeout(done, 40)));
    expect(label()).toBe('Choose playlists for Nights');
    expect(box.querySelector('button')!.className).not.toContain('opacity');
  });

  it('leaves the place empty for podcasts, so the columns stay straight', async () => {
    await show('spotify:episode:1');
    await act(async () => new Promise((done) => setTimeout(done, 40)));
    expect(label()).toBeUndefined();
    expect(place()).toContain('w-[18px]');
  });
});
