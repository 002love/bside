// @vitest-environment jsdom
import { act } from 'react';
import { MotionGlobalConfig } from 'motion/react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { turn } from '@/components/dj/testTalk';
import { useDjTalk } from '@/components/dj/useDj';
import { hideNotice, useNotice } from '@/components/library/edit/notice';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { JamStateContext } from '@/hooks/jamContext';
import { putStreamedTalk } from '@/lib/djApi';
import { clearResourceCache } from '@/lib/resourceCache';
import type { DjTalk } from '@/types/dj';
import type { JamState } from '@/types/jam';
import { DJ_URI } from '@/types/library';
import { DjMenu } from './DjMenu';

const player = vi.hoisted(() => ({
  isPlaying: false,
  isPaused: false,
  volumePercent: 60,
  context: null as { uri: string } | null,
  pause: vi.fn(),
  resume: vi.fn(),
}));
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  useListenAlongState: () => ({ active: false, isFollowing: () => false }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeAudio {
  static all: FakeAudio[] = [];
  volume = 1;
  isOn = false;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly src: string) {
    FakeAudio.all.push(this);
  }
  play() {
    this.isOn = true;
    return Promise.resolve();
  }
  pause() {
    this.isOn = false;
  }
}
const isHeard = () => FakeAudio.all.filter((it) => it.isOn).map((it) => it.src);

const voice = (name: string, accent: string | null) => ({
  id: `id-${name}`,
  name,
  accent,
  about: `${name} is nice.`,
  sample: `${name}.mp3`,
});
const VOICES = {
  languages: [
    { language: 'English', voices: [voice('Casey', 'US'), voice('Nell', 'UK')] },
    { language: 'French', voices: [voice('Maia', null)] },
  ],
};

let root: Root;
let host: HTMLDivElement;
let talk: DjTalk;
let jam: JamState | null;
let refusal: { status: number; body: unknown } | null;
let sent: { path: string; body: unknown }[];
let holdAnswer: Promise<void> | null;

function Page() {
  const { data } = useDjTalk();
  const notice = useNotice();
  return (
    <>
      {data && <DjMenu talk={data} />}
      <output>{notice?.text}</output>
    </>
  );
}

const show = () =>
  act(async () =>
    root.render(
      <JamStateContext value={jam}>
        <LibraryProvider
          nav={{ selfUri: 'me', refreshTick: 0, open: vi.fn(), showRebuilt: vi.fn() }}
          people={{ liveFriends: [], friends: [], avatarMap: {} }}
        >
          <Page />
        </LibraryProvider>
      </JamStateContext>,
    ),
  );
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((it) =>
    (it.getAttribute('aria-label') ?? it.textContent)!.startsWith(name),
  );
const press = (name: string) => act(async () => button(name)!.click());
const settle = () => act(async () => new Promise((done) => setTimeout(done, 30)));
const picked = () =>
  [...document.querySelectorAll('[role="radio"][aria-checked="true"]')].map((it) => it.textContent);
const openVoices = async () => {
  await show();
  await press('DJ settings');
  await press('Voice');
};

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  vi.clearAllMocks();
  Object.assign(player, { isPlaying: false, isPaused: false, context: null });
  player.pause.mockResolvedValue({});
  player.resume.mockResolvedValue({});
  FakeAudio.all = [];
  vi.stubGlobal('Audio', FakeAudio);
  talk = { turns: [], moods: [], takes_pictures: true, voice: 'Casey', talks: 'every_set' };
  jam = null;
  refusal = null;
  sent = [];
  holdAnswer = null;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/dj/voices') return Response.json(VOICES);
    if (!init?.method) return Response.json(talk);
    const body = JSON.parse(init.body as string);
    sent.push({ path, body });
    await holdAnswer;
    if (refusal) return Response.json(refusal.body, { status: refusal.status });
    if (path === '/api/dj/voice') {
      talk = { ...talk, voice: body.id.replace('id-', '') };
    } else if (path === '/api/dj/talks') talk = { ...talk, talks: body.talks };
    return Response.json(talk);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  hideNotice();
  clearResourceCache();
  vi.unstubAllGlobals();
});

describe('DjMenu', () => {
  it('says who the DJ is and how much it talks', async () => {
    await show();
    await press('DJ settings');
    expect(button('Voice')!.textContent).toBe('VoiceCasey');
    expect(button('Talks')!.textContent).toBe('TalksIntroduce each set');
    expect(button('Clear the talk')).toBeUndefined();

    await act(async () => putStreamedTalk({ ...talk, turns: [turn(1)], voice: 'Maïa', talks: null }));
    expect(button('Voice')!.textContent).toBe('VoiceMaia');
    expect(button('Talks')!.textContent).toBe('Talks');
    expect(button('Clear the talk')).toBeDefined();
  });

  it('only clears the talk on an older server', async () => {
    talk = { turns: [turn(1)], moods: [], takes_pictures: true };
    await show();
    await press('DJ settings');
    expect(button('Voice')).toBeUndefined();
    expect(button('Clear the talk')).toBeDefined();
  });

  it('shows another voice at once', async () => {
    let answer = () => {};
    holdAnswer = new Promise((done) => (answer = done));
    await openVoices();
    expect(picked()).toEqual(['CaseyUSCasey is nice.']);
    await press('Nell');
    expect(picked()).toEqual(['NellUKNell is nice.']);
    expect(sent).toEqual([{ path: '/api/dj/voice', body: { id: 'id-Nell' } }]);
    await act(async () => answer());
    await settle();
    expect(picked()).toEqual(['NellUKNell is nice.']);
    // The same once more is no change.
    await press('Nell');
    expect(sent).toHaveLength(1);
  });

  it('goes back to what is true if Spotify refuses', async () => {
    refusal = { status: 403, body: { error: 'No', code: 'not_allowed' } };
    await show();
    await press('DJ settings');
    await press('Talks');
    await press("Don't break the flow");
    await settle();
    expect(picked()[0]).toContain('Introduce each set');
    expect(host.querySelector('output')!.textContent).toBe('Spotify does not let you change this.');
  });

  it('says when a change is heard while the DJ is on', async () => {
    await openVoices();
    expect(document.body.textContent).not.toContain('from the next set');
    player.context = { uri: DJ_URI };
    await show();
    expect(document.body.textContent).toContain('from the next set');
  });

  it('can be used with the keyboard', async () => {
    const key = (name: string) =>
      act(async () => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
        );
      });
    await show();
    await press('DJ settings');
    await settle();
    expect(document.activeElement).toBe(button('Voice'));
    await key('ArrowDown');
    expect(document.activeElement).toBe(button('Talks'));
    await press('Talks');
    await settle();
    expect(document.activeElement).toBe(button('Introduce each set'));
    await key('ArrowLeft');
    await settle();
    expect(document.activeElement).toBe(button('Talks'));
    await key('Escape');
    expect(document.activeElement).toBe(button('DJ settings'));
    expect(button('Talks')).toBeUndefined();
  });
});

describe('Samples', () => {
  const music = async (isOn: boolean) => {
    Object.assign(player, { isPlaying: isOn, isPaused: !isOn });
    await show();
  };

  it('pauses the music for a sample and lets it go on after the last one', async () => {
    player.isPlaying = true;
    await openVoices();
    await press('Hear Casey');
    expect(isHeard()).toEqual(['Casey.mp3']);
    expect(FakeAudio.all[0].volume).toBe(0.6);
    expect(player.pause).toHaveBeenCalledTimes(1);
    await music(false);

    await press('Hear Nell');
    expect(isHeard()).toEqual(['Nell.mp3']);
    expect(player.pause).toHaveBeenCalledTimes(1);
    expect(player.resume).not.toHaveBeenCalled();
    await act(async () => FakeAudio.all[1].onended!());
    expect(player.resume).toHaveBeenCalledTimes(1);
    expect(button('Hear Nell')).toBeDefined();
  });

  it('lets the music go on when the menu is closed', async () => {
    player.isPlaying = true;
    await openVoices();
    await press('Hear Casey');
    await music(false);
    await press('DJ settings');
    await settle();
    expect(isHeard()).toEqual([]);
    expect(player.resume).toHaveBeenCalledTimes(1);
  });

  it('is quiet as soon as somebody starts the music again', async () => {
    player.isPlaying = true;
    await openVoices();
    await press('Hear Casey');
    await music(false);
    await music(true);
    expect(isHeard()).toEqual([]);
    expect(player.resume).not.toHaveBeenCalled();
  });

  it('does not start music that was off', async () => {
    await openVoices();
    await press('Hear Casey');
    await press('Stop Casey');
    expect(isHeard()).toEqual([]);
    expect(player.pause).not.toHaveBeenCalled();
    expect(player.resume).not.toHaveBeenCalled();
  });

  it('leaves the music of a Jam alone', async () => {
    jam = { role: 'host' } as JamState;
    player.isPlaying = true;
    await openVoices();
    await press('Hear Casey');
    expect(isHeard()).toEqual(['Casey.mp3']);
    expect(player.pause).not.toHaveBeenCalled();
  });

  it('says so when a sample cannot be played', async () => {
    player.isPlaying = true;
    await openVoices();
    await press('Hear Casey');
    await music(false);
    await act(async () => FakeAudio.all[0].onerror!());
    expect(host.querySelector('output')!.textContent).toBe('This voice cannot be played right now.');
    expect(player.resume).toHaveBeenCalledTimes(1);
  });
});
