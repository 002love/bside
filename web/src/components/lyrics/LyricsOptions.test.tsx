// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LyricsOptions } from '@/components/lyrics/LyricsOptions';
import { DEFAULT_LYRICS_PREFS, getLyricsPrefs, updateLyricsPrefs } from '@/lib/lyricsPrefs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = 'Your device asks for less motion';
let root: Root;

beforeEach(() => {
  updateLyricsPrefs(DEFAULT_LYRICS_PREFS);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const answers = () => [
  ...document.querySelectorAll<HTMLElement>('[aria-label="Moves with the song"] [role="radio"]'),
];
const chosen = () => answers().find((el) => el.getAttribute('aria-checked') === 'true')?.textContent;

describe('LyricsOptions', () => {
  it('says why nothing moves, until the listener chooses', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    act(() => root.render(<LyricsOptions />));
    expect(chosen()).toBe('Off');
    expect(document.body.textContent).toContain(NOTE);

    act(() => answers()[0].click());
    expect(getLyricsPrefs().moves).toBe('full');
    expect(chosen()).toBe('Full');
    expect(document.body.textContent).not.toContain(NOTE);
  });

  it('starts with everything otherwise', () => {
    act(() => root.render(<LyricsOptions />));
    expect(chosen()).toBe('Full');
    expect(document.body.textContent).not.toContain(NOTE);
  });
});
