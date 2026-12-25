// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { OpenThing, RebuiltMenu } from '@/components/library/LibraryRebuiltParts';
import type { RebuiltTrack } from '@/types/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const URI = 'spotify:album:4aawyAB9vmqN3uQ7FjRGTy';
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.querySelectorAll('button')].find((node) => node.textContent === text);

it('opens the page of an album, and offers none for a private one', async () => {
  const open = vi.fn();
  const show = (isPrivate: boolean) =>
    act(async () =>
      root.render(
        <LibraryProvider
          nav={{ selfUri: null, refreshTick: 0, open, showRebuilt: vi.fn() }}
          people={{ liveFriends: [], friends: [], avatarMap: {} }}
        >
          <OpenThing uri={URI} isPrivate={isPrivate} />
        </LibraryProvider>,
      ),
    );
  await show(false);
  await act(async () => button('Open album')!.click());
  expect(open).toHaveBeenCalledWith(URI);
  await show(true);
  expect(button('Open album')).toBeUndefined();
});

it('keeps the exports behind the dots and says that something was copied', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const track = (id: number) => ({ spotify_url: `https://song/${id}` }) as RebuiltTrack;
  await act(async () =>
    root.render(
      <RebuiltMenu
        title="late"
        fileName="late"
        contextUri={URI}
        spotifyUrl={null}
        tracks={[track(1), track(2), track(3)]}
        shownTracks={[track(1), track(3)]}
      />,
    ),
  );
  expect(button('Save as .csv')).toBeUndefined();
  await act(async () => host.querySelector<HTMLElement>('[aria-label="More for late"]')!.click());
  expect(button('Save as .csv')).toBeDefined();
  expect(button('Open in Spotify')).toBeUndefined();
  await act(async () => button('Copy the links of the songs')!.click());
  expect(writeText).toHaveBeenCalledWith('https://song/1\nhttps://song/3');
  expect(host.textContent).toContain('Copied');
});
