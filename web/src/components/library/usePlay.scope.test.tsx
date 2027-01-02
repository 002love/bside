// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryProvider } from '@/components/library/LibraryNav';
import {
  usePlayActions,
  useSongStatus,
  useThingStatus,
  type PlayActions,
} from '@/components/library/usePlay';
import { JamStateProvider } from '@/hooks/JamStateProvider';
import { PlayerProvider } from '@/hooks/usePlayer';
import { stubPlayerStream } from '@/hooks/testPlayerStream';
import type { JamState } from '@/types/jam';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'spotify:track:a';
const B = 'spotify:track:b';
const LIST = 'spotify:playlist:one';
const JAM = {
  role: 'member',
  can_control: false,
  sync: 'in_sync',
  on_a_break: false,
  people: [],
  position_ms: 0,
  track: { uri: B, name: 'B', artist_name: '', cover_url: null, duration_ms: 1 },
  context: { uri: 'spotify:playlist:jam', name: '', context_type: 'playlist', image_url: null },
} as unknown as JamState;

const nav = { selfUri: 'spotify:user:me', open: () => {}, showRebuilt: () => {} };
const people = { liveFriends: [], friends: [], avatarMap: {} };
let root: Root;
let box: HTMLDivElement;
let push: ReturnType<typeof stubPlayerStream>;
let sent: { url: string; body: unknown }[];
let renders: Record<string, number>;
let status: Record<string, string>;
let actions: PlayActions;

const noteStatus = (uri: string, now: string) => {
  status[uri] = now;
  renders[uri] = (renders[uri] ?? 0) + 1;
  return null;
};
const noteActions = (now: PlayActions) => {
  actions = now;
  renders.actions = (renders.actions ?? 0) + 1;
  return null;
};
const SongProbe = ({ uri }: { uri: string }) => noteStatus(uri, useSongStatus(uri));
const ThingProbe = ({ uri }: { uri: string }) => noteStatus(uri, useThingStatus(uri));
const ActionsProbe = () => noteActions(usePlayActions());

// The same elements every time, so that only what they subscribe to can draw them again.
const probes = (
  <>
    <SongProbe uri={A} />
    <SongProbe uri={B} />
    <ThingProbe uri={LIST} />
    <ThingProbe uri="spotify:playlist:jam" />
    <ActionsProbe />
  </>
);
const show = (jam: JamState | null = null) =>
  act(async () =>
    root.render(
      <PlayerProvider options={{ fallbackPollMs: 60_000 }}>
        <JamStateProvider value={jam}>
          <LibraryProvider nav={nav} people={people}>
            {probes}
          </LibraryProvider>
        </JamStateProvider>
      </PlayerProvider>,
    ),
  );

beforeEach(() => {
  renders = {};
  status = {};
  sent = [];
  push = stubPlayerStream();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push({ url, body: JSON.parse(String(init.body ?? 'null')) });
    return new Response('{}', { status: 503 });
  });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

describe('playback of one song or thing', () => {
  it('draws only what the change is about', async () => {
    await show();
    await push({ song: A, from: LIST });
    expect(status).toMatchObject({ [A]: 'playing', [B]: 'none', [LIST]: 'playing' });
    const before = { ...renders };

    await push({ song: A, from: LIST, isPaused: true });
    expect(status).toMatchObject({ [A]: 'paused', [B]: 'none', [LIST]: 'paused' });
    expect(renders[B]).toBe(before[B]);
    expect(renders.actions).toBe(before.actions);
    expect(renders[A]).toBe(before[A] + 1);
  });

  it('pauses the song that is on now, though nothing was drawn since', async () => {
    await show();
    await push({ song: A, from: LIST });
    await act(async () => actions.playSong(A, null));
    expect(sent.map(({ url }) => url)).toEqual(['/api/player/toggle']);
    await act(async () => actions.playSong(B, LIST));
    expect(sent.at(-1)).toMatchObject({
      url: '/api/player/play',
      body: { context_uri: LIST, skip_to_uri: B },
    });
  });

  it('follows the song and the place of a Jam, and lets its guests only pause', async () => {
    await show(JAM);
    await push({ song: A, from: LIST });
    expect(status).toMatchObject({
      [A]: 'none',
      [B]: 'playing',
      [LIST]: 'none',
      'spotify:playlist:jam': 'playing',
    });
    expect(actions).toMatchObject({ canControl: false, isJamMember: true });
    await act(async () => {
      actions.playSong(A, null);
      actions.playThing(LIST);
    });
    expect(sent).toEqual([]);
    await act(async () => actions.playThing('spotify:playlist:jam'));
    expect(sent).toHaveLength(1);
  });

  it('is not drawn by every heartbeat of a Jam', async () => {
    await show(JAM);
    await push({ song: B, from: LIST });
    const before = { ...renders };
    await show({ ...JAM, position_ms: 5000, people: [...JAM.people] });
    expect(renders).toEqual(before);
  });
});
