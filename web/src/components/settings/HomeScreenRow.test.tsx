// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeScreenRow } from '@/components/settings/HomeScreenRow';
import { keepInstallOffer } from '@/lib/homeScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const usedWith = (pointer: 'coarse' | 'fine') =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes(pointer) }));
const render = () => act(async () => root.render(<HomeScreenRow />));

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('bside on the home screen', () => {
  it('is not a thing on a computer', async () => {
    usedWith('fine');
    await render();
    expect(container.textContent).toBe('');
  });

  it('says how where the browser has no button for it', async () => {
    usedWith('coarse');
    await render();
    expect(container.textContent).toContain('Put bside on your home screen');
    expect(container.querySelector('button')).toBeNull();
  });

  it('asks the browser, and says when it is there', async () => {
    usedWith('coarse');
    keepInstallOffer();
    await render();
    const prompt = vi.fn(async () => ({ outcome: 'accepted' }));
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), { prompt }));
    });
    await act(async () => container.querySelector('button')!.click());
    expect(prompt).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('bside is on your home screen');
  });
});
