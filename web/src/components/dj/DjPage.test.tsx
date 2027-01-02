// @vitest-environment jsdom
import { act } from 'react';
import { MotionGlobalConfig } from 'motion/react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { moodRequest } from '@/components/dj/moodRequest';
import { ready, song, turn } from '@/components/dj/testTalk';
import { question } from '@/components/library/edit/dialogs';
import { EditLayer } from '@/components/library/edit/EditLayer';
import { LibraryProvider } from '@/components/library/LibraryNav';
import { clearResourceCache } from '@/lib/resourceCache';
import { putStreamedTalk } from '@/lib/djApi';
import { DJ_URI } from '@/types/library';
import type { DjTalk } from '@/types/dj';
import { DjPage } from './DjPage';

const player = vi.hoisted(() => ({
  isPlaying: true,
  isPaused: false,
  isBuffering: false,
  position: 0,
  track: null as { uri: string } | null,
  context: null as { uri: string } | null,
  play: vi.fn(),
  togglePlay: vi.fn(),
  addToQueue: vi.fn(),
}));
const positionNow = vi.hoisted(() => () => player.position);
vi.mock('@/headless', () => ({
  usePlayerState: () => player,
  usePlayerPositionNow: () => positionNow,
  useListenAlongState: () => ({ active: false, isFollowing: () => false }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The app fetches the file of the windows ahead of time as well.
await import('@/components/library/edit/EditDialogs');

let root: Root;
let host: HTMLDivElement;
let talk: DjTalk;
let loadRefusal: { status: number; body: unknown } | null;
let refusal: { status: number; body: unknown } | null;
let sent: { path: string; body: Record<string, unknown> }[];

const show = () =>
  act(async () =>
    root.render(
      <LibraryProvider
        nav={{ selfUri: 'me', refreshTick: 0, open: vi.fn(), showRebuilt: vi.fn() }}
        people={{ liveFriends: [], friends: [], avatarMap: {} }}
      >
        <DjPage />
        <EditLayer />
      </LibraryProvider>,
    ),
  );
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (it) => (it.getAttribute('aria-label') ?? it.textContent) === name,
  );
const press = (name: string) => act(async () => button(name)!.click());
const fill = (selector: string, text: string) =>
  act(async () => {
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    const kind = field instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(kind.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const send = () =>
  act(async () => {
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  vi.clearAllMocks();
  player.isPlaying = true;
  player.isPaused = false;
  player.position = 0;
  player.track = null;
  player.context = null;
  talk = { turns: [], moods: [ready('Night drive'), ready('Workout')], takes_pictures: true };
  loadRefusal = null;
  refusal = null;
  sent = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/dj/ideas') return Response.json({ ideas: ['Lo-fi for the evening'] });
    if (!init?.method) {
      if (path.startsWith('/api/dj') && loadRefusal) {
        return Response.json(loadRefusal.body, { status: loadRefusal.status });
      }
      return Response.json(path.startsWith('/api/dj') ? talk : {});
    }
    sent.push({ path, body: JSON.parse(init.body as string) });
    if (refusal) return Response.json(refusal.body, { status: refusal.status });
    if (path === '/api/dj/clear') {
      talk = { ...talk, turns: [] };
      return Response.json(talk);
    }
    if (path === '/api/dj/moods/save') {
      const mood = ready('Dinner');
      return Response.json({ mood, dj: { ...talk, moods: [mood, ...talk.moods] } });
    }
    return Response.json(talk);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => {
    question.close();
    moodRequest.close();
  });
  await act(async () => root.unmount());
  host.remove();
  clearResourceCache();
});

describe('without a talk', () => {
  it('asks what one wants to hear, with moods, ideas and the DJ as it is', async () => {
    await show();
    expect(host.querySelector('h2')?.textContent).toBe('What do you want to hear?');
    await press('Play Workout');
    await press('Lo-fi for the evening');
    expect(sent.map(({ body }) => body)).toEqual([
      { words: 'Workout, please', mood_id: 'Workout' },
      { words: 'Lo-fi for the evening', mood_id: null },
    ]);
    await press('Surprise me');
    expect(player.play).toHaveBeenCalledExactlyOnceWith({ context_uri: DJ_URI });
  });
});

describe('the field', () => {
  const FIELD = 'input[aria-label="Tell the DJ what to play"]';
  const field = () => document.querySelector<HTMLInputElement>(FIELD)!;

  it('sends what was written and is empty again', async () => {
    await show();
    await send();
    expect(sent).toEqual([]);
    talk = { ...talk, turns: [turn(1, { says: null, songs: [], is_waiting: true })] };
    await fill(FIELD, '  dinner with friends ');
    await send();
    expect(sent[0]).toEqual({
      path: '/api/dj/ask',
      body: { words: 'dinner with friends', mood_id: null },
    });
    expect(field().value).toBe('');
    expect(host.textContent).toContain('Looking for songs');
  });

  it('keeps the words if they did not get there, and says why', async () => {
    refusal = { status: 403, body: { error: 'Only the host picks the music', code: 'not_allowed' } };
    await show();
    await fill(FIELD, 'rain');
    await send();
    expect(field().value).toBe('rain');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Only the host picks the music.');
  });

  it('explains calmly when Spotify DJ is unavailable in the user country', async () => {
    refusal = {
      status: 403,
      body: { error: "Spotify DJ isn't available in your country yet.", code: 'dj_unavailable' },
    };
    await show();
    await fill(FIELD, 'rain');
    await send();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Spotify DJ isn't available in your country yet.",
    );
  });
});

describe('when DJ is unavailable in the region', () => {
  it('shows a calm regional message instead of a generic error for dj_unavailable', async () => {
    loadRefusal = {
      status: 403,
      body: { error: "Spotify DJ isn't available in your country yet.", code: 'dj_unavailable' },
    };
    await show();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Spotify DJ isn't available in your country yet.",
    );
    expect(host.textContent).not.toContain('Spotify did not answer.');
    expect(button('Try again')).toBeUndefined();
    expect(host.querySelector('form')).toBeNull();
  });

  it('also shows the regional message when the DJ endpoint responds with not_allowed', async () => {
    loadRefusal = {
      status: 403,
      body: { error: 'Forbidden', code: 'not_allowed' },
    };
    await show();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Spotify DJ isn't available in your country yet.",
    );
    expect(button('Try again')).toBeUndefined();
  });
});

describe('the talk', () => {
  it('stays at the end of the talk while it grows, unless somebody went up to read', async () => {
    const observers: (() => void)[] = [];
    const resized = () => observers.forEach((tell) => tell());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    talk.turns = [turn(1)];
    await show();
    const scroller = host.querySelector('ol')!.parentElement!.parentElement!;
    let height = 500;
    Object.defineProperty(scroller, 'scrollHeight', { get: () => height });
    Object.defineProperty(scroller, 'clientHeight', { value: 300 });
    const scrollTo = (top: number) => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event('scroll'));
    };
    resized();
    scrollTo(200);

    // The songs replace their empty places: the browser moves the talk before it says that it grew.
    height = 800;
    scrollTo(120);
    resized();
    expect(scroller.scrollTop).toBe(800);

    scrollTo(100);
    height = 900;
    resized();
    expect(scroller.scrollTop).toBe(100);
  });

  it('shows what plays, and pauses it with the record of its mood', async () => {
    talk.turns = [turn(1), turn(2, { mood_id: 'Workout' })];
    player.context = { uri: DJ_URI };
    player.track = { uri: song('2a').uri };
    await show();
    expect(host.querySelectorAll('article')).toHaveLength(2);
    expect(button('Pause 2a by SZA')).toBeDefined();
    // It came from a mood, so there is nothing to keep.
    expect(button('Keep as a mood')).toBeUndefined();
    await press('Pause Workout');
    expect(player.togglePlay).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
    // The DJ stays on and goes on from there.
    await press('Play 1b by SZA');
    expect(player.play).toHaveBeenCalledWith({ context_uri: DJ_URI, skip_to_uri: song('1b').uri });
  });

  it('animates the DJ icon on the latest turn while waiting or speaking a voice clip', async () => {
    talk.turns = [turn(1), turn(2, { is_waiting: true, says: null, songs: [] })];
    await show();
    const icons = () => [...host.querySelectorAll('article svg.dj-orb')];
    expect(icons().map((svg) => svg.getAttribute('data-speaking'))).toEqual([null, 'true']);

    talk.turns = [turn(1), turn(2)];
    player.track = { uri: 'spotify:media:dj-intro' };
    player.isPlaying = true;
    player.isPaused = false;
    await act(async () => putStreamedTalk(talk));
    await show();
    expect(icons().map((svg) => svg.getAttribute('data-speaking'))).toEqual([null, 'true']);

    player.isPaused = true;
    await show();
    expect(icons().map((svg) => svg.getAttribute('data-speaking'))).toEqual([null, null]);
  });

  it('says why there is no answer, and asks once more', async () => {
    talk.turns = [
      turn(1, { mood_id: 'Workout', says: null, songs: [], problem: 'The DJ did not answer.' }),
    ];
    await show();
    expect(host.querySelector('article')?.textContent).toContain('The DJ did not answer.');
    await press('Try again');
    expect(sent[0].body).toEqual({ words: 'request 1', mood_id: 'Workout' });
  });

  it('keeps cover placeholders while the DJ has spoken but songs are still loading', async () => {
    talk.turns = [
      turn(1, { says: 'Russian rap, let me find some good stuff.', songs: [], is_waiting: true }),
    ];
    await show();
    const article = host.querySelector('article')!;
    expect(article.textContent).toContain('Russian rap, let me find some good stuff.');
    expect(article.querySelector('div[aria-hidden="true"]')).not.toBeNull();
    expect(button('Keep as a mood')).toBeUndefined();
    expect(button('Save as a playlist')).toBeUndefined();
  });

  it('shows the problem note and Try again if the DJ spoke but never delivered songs', async () => {
    talk.turns = [
      turn(1, {
        says: 'Russian rap, let me find some good stuff.',
        songs: [],
        is_waiting: false,
        problem: 'The DJ moved on to something else. Try again.',
      }),
    ];
    await show();
    const article = host.querySelector('article')!;
    expect(article.textContent).toContain('Russian rap, let me find some good stuff.');
    expect(article.textContent).toContain('The DJ moved on to something else. Try again.');
    expect(article.querySelector('div[aria-hidden="true"]')).toBeNull();
    expect(button('Try again')).toBeDefined();
    expect(button('Save as a playlist')).toBeUndefined();
  });

  it('makes a playlist of the songs', async () => {
    talk.turns = [turn(1)];
    await show();
    await press('Save as a playlist');
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('It starts with 2 songs.');
    expect(dialog.querySelector('input')?.value).toBe('request 1');
  });

  it('shows unprompted DJ monologues without a prompt and clears the talk', async () => {
    talk.turns = [turn(1, { asked: null, says: 'Some favorites from your library.' })];
    await show();
    const article = host.querySelector('article')!;
    expect(article.textContent).toContain('Some favorites from your library.');
    expect(button('Keep as a mood')).toBeUndefined();
    await press('Save as a playlist');
    expect(document.querySelector('[role="dialog"] input')?.getAttribute('value')).toBe(
      'Some favorites from your library.',
    );
    await act(async () => question.close());

    await press('DJ settings');
    await press('Clear the talk');
    expect(sent.at(-1)).toEqual({ path: '/api/dj/clear', body: {} });
    expect(host.querySelector('h2')?.textContent).toBe('What do you want to hear?');
    // An older server has no settings, so there is nothing left to open.
    expect(button('DJ settings')).toBeUndefined();
  });

  it('shows everything the DJ says, in the order it says it', async () => {
    talk.turns = [
      turn(1, {
        asked: null,
        says: "Alright, let's move on.",
        announces: 'OK, a few loud ones.',
        closes: 'That was SZA.',
      }),
    ];
    await show();
    const text = host.querySelector('article')!.textContent!;
    const places = ["Alright, let's move on.", 'OK, a few loud ones.', '1a', 'That was SZA.'].map((it) =>
      text.indexOf(it),
    );
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    // The first words say nothing about the songs.
    await press('Save as a playlist');
    expect(document.querySelector('[role="dialog"] input')?.getAttribute('value')).toBe(
      'OK, a few loud ones.',
    );
  });

  it('lights up words and covers while the DJ says them, one thing at a time', async () => {
    const named = { ...song('2'), name: 'Kill Bill' };
    const other = { ...song('3'), artists: [{ uri: '', name: 'Mitski' }] };
    talk.turns = [
      turn(1, {
        says: "Alright, let's move on.",
        announces: 'Loud ones. SZA goes first.',
        songs: [song('1'), named, other],
      }),
    ];
    player.context = { uri: DJ_URI };
    const says = async (uri: string) => {
      player.track = { uri };
      await show();
      const covers = [...host.querySelectorAll('.dj-cover')];
      return {
        text: host.querySelector('article')!.textContent!,
        spoken: [...host.querySelectorAll<HTMLElement>('.dj-word')],
        dim: covers.map((cover) => cover.classList.contains('dj-cover-dim')),
        named: covers.map((cover) => cover.classList.contains('dj-cover-named')),
      };
    };

    const first = await says('spotify:media:0000000000000000000000');
    expect(first.spoken.map((word) => word.textContent).join(' ')).toBe("Alright, let's move on.");
    expect(first.text).not.toContain('Loud ones.');
    expect(first.dim).toEqual([true, true, true]);

    const second = await says('spotify:media:1');
    expect(second.spoken.map((word) => word.textContent)).toEqual(
      ['Loud', 'ones.', 'SZA', 'goes', 'first.'],
    );
    const delays = second.spoken.map((word) => parseInt(word.style.animationDelay));
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(second.named).toEqual([true, true, false]);
    expect(second.dim).toEqual([false, false, true]);
    const cover = host.querySelector<HTMLElement>('.dj-cover-named')!;
    expect(cover.style.animationDelay).toBe(second.spoken[2].style.animationDelay);

    for (const stop of ['isPaused', 'isBuffering'] as const) {
      player[stop] = true;
      await show();
      expect(cover.style.animationPlayState).toBe('paused');
      player[stop] = false;
    }

    // Then the songs: what has played goes dark.
    const song2 = await says(named.uri);
    expect(song2.spoken).toEqual([]);
    expect(song2.text).toContain('Loud ones.');
    expect(song2.dim).toEqual([false, false, false]);
    const covers = [...host.querySelectorAll('.dj-cover')];
    expect(covers.map((cover) => cover.classList.contains('dj-cover-played'))).toEqual(
      [true, false, false],
    );
  });

  it('shrinks and mutes the last line when speech ends', async () => {
    talk.turns = [turn(1, { announces: 'SZA goes first.' })];
    player.track = { uri: 'spotify:media:1a' };
    await show();
    const line = () =>
      [...host.querySelectorAll('article p')].find((p) => p.textContent === 'SZA goes first.')!;
    expect(line().classList.contains('text-[27px]')).toBe(true);
    player.isPaused = true;
    await show();
    expect(line().classList.contains('text-white')).toBe(true);
    expect(line().classList.contains('text-[27px]')).toBe(true);

    player.isPaused = false;
    player.track = { uri: song('1a').uri };
    await show();
    expect(line().className).toContain('motion-safe:delay-[1750ms]');
    expect(line().classList.contains('text-[20px]')).toBe(true);
    expect(line().classList.contains('text-[var(--ink-muted)]')).toBe(true);
    expect(button('Pause 1a by SZA')?.style.width).toBe('104px');

    talk = { ...talk, turns: [...talk.turns, turn(2)] };
    await act(async () => putStreamedTalk(talk));
    expect(line().classList.contains('text-[var(--ink-muted)]')).toBe(true);
    expect(line().className).not.toContain('delay-');
  });

  it('is dark until the DJ says it, and not once more when the songs start', async () => {
    const asked = turn(1, { announces: 'SZA goes first.', is_waiting: true });
    const isAhead = () => host.querySelector('.dj-ahead') !== null;
    const isDim = () => host.querySelector('.dj-cover-dim') !== null;
    talk.turns = [asked];
    await show();
    expect([isAhead(), isDim()]).toEqual([true, true]);
    player.track = { uri: 'spotify:media:1a' };
    await show();
    expect(isAhead()).toBe(false);
    // The song is on before the answer counts as complete.
    player.track = { uri: song('1a').uri };
    await show();
    expect([isAhead(), isDim()]).toEqual([false, false]);
  });

  it('lights up a cover in time that comes in the middle of a sentence', async () => {
    const waiting = turn(1, { asked: null, says: null, announces: 'Loud ones. SZA goes first.' });
    const starts = (selector: string) =>
      [...host.querySelectorAll<HTMLElement>(selector)].map((it) =>
        parseInt(it.style.animationDelay),
      );
    talk.turns = [{ ...waiting, songs: [song('1a')] }];
    player.track = { uri: 'spotify:media:1a' };
    await show();
    const words = starts('.dj-word');
    expect(starts('.dj-cover-named')).toEqual([words[2]]);

    player.position = 700;
    talk.turns = [{ ...waiting, songs: [song('1a'), song('1b')] }];
    await act(async () => putStreamedTalk({ ...talk }));
    // What is there already goes on by itself.
    expect(starts('.dj-word')).toEqual(words);
    expect(starts('.dj-cover-named')).toEqual([words[2], words[2] - 700]);
  });

  it('does not say its first words twice while the next ones are on their way', async () => {
    const jumped = turn(1, { asked: null, says: "Alright, let's move on.", songs: [] });
    const words = () => [...host.querySelectorAll('.dj-word')].map((word) => word.textContent);
    const isDim = () => host.querySelector('.dj-cover-dim') !== null;
    talk.turns = [jumped];
    player.track = { uri: 'spotify:media:0000000000000000000000' };
    await show();
    expect(words()).toHaveLength(4);

    // The next clip is on, first without its songs, then without its words.
    player.track = { uri: 'spotify:media:1a' };
    await show();
    expect(words()).toEqual([]);
    talk.turns = [{ ...jumped, songs: [song('1a'), song('1b')] }];
    await act(async () => putStreamedTalk({ ...talk }));
    expect(words()).toEqual([]);
    expect(isDim()).toBe(true);
    talk.turns = [{ ...talk.turns[0], announces: 'SZA goes first.' }];
    await act(async () => putStreamedTalk({ ...talk }));
    expect(words()).toEqual(['SZA', 'goes', 'first.']);
  });

  it('offers Let DJ pick in the mood shelf and calls /api/dj/jump', async () => {
    talk.turns = [turn(1)];
    await show();
    await press('Let DJ pick');
    expect(sent).toContainEqual({ path: '/api/dj/jump', body: {} });
  });
});

describe('making a mood', () => {
  it('starts with the request and a color nobody has, and keeps what was written', async () => {
    talk.turns = [turn(1, { asked: 'dinner' })];
    await show();
    await press('Keep as a mood');
    const words = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
    expect(words.value).toBe('dinner');
    expect(button('Red')!.getAttribute('aria-pressed')).toBe('true');
    // Without a name it only goes to where one is written.
    await press('Save');
    expect(sent).toEqual([]);
    await fill('[role="dialog"] input[aria-label="Name"]', ' Dinner ');
    await press('Teal');
    await press('Save');
    expect(sent[0]).toEqual({
      path: '/api/dj/moods/save',
      body: {
        id: null,
        name: 'Dinner',
        words: 'dinner',
        color: '#0f5a56',
        label: '#e6f3c5',
        picture: null,
      },
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(button('Play Dinner')).toBeDefined();
  });

  it('puts a picture aside for a color, and takes it back', async () => {
    talk.moods = [ready('Cat', { picture: 'p1' })];
    await show();
    await press('More about Cat');
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (it) => it.textContent === 'Edit',
    )!;
    await act(async () => item.click());
    await press('Red');
    await press('Your picture');
    await press('Save');
    expect(sent[0].body).toMatchObject({ id: 'Cat', picture: 'p1' });
  });

  it('has no place for pictures where they are not kept', async () => {
    talk.takes_pictures = false;
    await show();
    await press('New mood');
    expect(button('Add a picture')).toBeUndefined();
  });
});
