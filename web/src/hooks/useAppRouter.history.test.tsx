// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useAppRouter, type UseAppRouterResult } from './useAppRouter';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let router: UseAppRouterResult;

function Probe({ onRender }: { onRender: (shown: UseAppRouterResult) => void }) {
  onRender(useAppRouter());
  return null;
}

const open = async () => {
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe onRender={(shown) => (router = shown)} />));
};
/** The page is loaded anew. The browser keeps the address and `history.state`. */
const reload = async () => {
  await act(async () => root.unmount());
  await open();
};
/** jsdom goes back and forward a moment later, like browsers do. */
const travel = (go: () => void) =>
  act(async () => {
    const arrived = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true }),
    );
    go();
    await arrived;
  });
const arrows = () => [router.canGoBack, router.canGoForward];

beforeEach(async () => {
  window.sessionStorage.clear();
  window.history.pushState(null, '', '/');
  await open();
});

afterEach(() => act(async () => root.unmount()));

describe('the steps in the history', () => {
  it('has nowhere to go at first', () => {
    expect(arrows()).toEqual([false, false]);
  });

  it.each(['jam', 'party'] as const)('replaces the %s with Home on exit', async (tab) => {
    await act(async () => router.navigateTab('library'));
    await act(async () => router.navigateTab(tab));
    await act(async () => router.returnHomeFromRoom());
    expect(router.activeTab).toBe('home');
    expect(window.location.pathname).toBe('/');
    await travel(router.goBack);
    expect(router.activeTab).toBe('library');
  });

  it('ignores a late reply after moving on to another room', async () => {
    await act(async () => router.navigateTab('jam'));
    const onExit = router.returnHomeFromRoom;
    await act(async () => router.navigateTab('party'));
    await act(async () => onExit());
    expect(router.activeTab).toBe('party');
    expect(window.location.pathname).toBe('/party');
  });

  it('goes back and forward between pages', async () => {
    await act(async () => router.navigateTab('library'));
    await act(async () => router.navigateThing('spotify:album:A1'));
    expect(arrows()).toEqual([true, false]);

    await travel(router.goBack);
    expect(router.activeTab).toBe('library');
    expect(arrows()).toEqual([true, true]);

    await travel(router.goBack);
    expect(arrows()).toEqual([false, true]);

    await travel(router.goForward);
    expect(router.activeTab).toBe('library');
  });

  it('forgets the way forward once it goes somewhere else', async () => {
    await act(async () => router.navigateTab('library'));
    await travel(router.goBack);
    await act(async () => router.navigateTab('history'));
    expect(arrows()).toEqual([true, false]);
  });

  it('still knows both ways after a reload', async () => {
    await act(async () => router.navigateTab('library'));
    await act(async () => router.navigateTab('history'));
    await travel(router.goBack);
    await reload();
    expect(router.activeTab).toBe('library');
    expect(arrows()).toEqual([true, true]);
  });

  it('is one step for a whole search', async () => {
    await act(async () => {
      router.navigateSearch('t');
      router.navigateSearch('ta');
    });
    await act(async () => router.navigateSearch('tame'));
    expect(router.searchText).toBe('tame');
    expect(window.location.search).toBe('?q=tame');
    expect(arrows()).toEqual([true, false]);

    await travel(router.goBack);
    expect(router.activeTab).toBe('home');
    expect(arrows()).toEqual([false, true]);
  });

  it('gives every step a name of its own, the same one when it comes back', async () => {
    const first = router.stepKey;
    await act(async () => router.navigateTab('library'));
    const second = router.stepKey;
    expect(second).not.toBe(first);
    await travel(router.goBack);
    expect(router.stepKey).toBe(first);
    await act(async () => router.navigateTab('library'));
    expect([first, second]).not.toContain(router.stepKey);
  });

  it('keeps the step when only the address is put right', async () => {
    await act(async () => router.navigatePlaylist('spotify:playlist:p1'));
    const key = router.stepKey;
    await act(async () => router.clearPlaylistContext());
    expect(window.location.search).toBe('');
    expect(router.stepKey).toBe(key);
    await reload();
    expect(router.stepKey).toBe(key);
    expect(arrows()).toEqual([true, false]);
  });
});
