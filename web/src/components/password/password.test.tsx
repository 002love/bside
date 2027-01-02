// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Onboarding } from '@/components/onboarding/Onboarding';
import { PasswordGate } from './PasswordGate';
import { PasswordSettings } from '@/components/settings/PasswordSettings';
import { takeFirstLive } from '@/lib/firstLive';
import { setShelf, type ShelfAnswer } from '@/lib/keptAnswers';
import { reportIfLocked } from '@/lib/passwordApi';
import { cachedResource, clearResourceCache } from '@/lib/resourceCache';

vi.hoisted(() => vi.useFakeTimers());

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// It has a file of its own, and the clock stands still here while that is read.
await import('./LockScreen');

let container: HTMLDivElement;
let root: Root;
/** What the server knows: the password, and whether this browser has the cookie. */
let server: {
  available: boolean;
  password: string | null;
  session: boolean;
  down: boolean;
  /** Who is connected, and whether it takes long to say so. */
  account?: string;
  slow?: boolean;
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const done = () => new Response(null, { status: 204 });
const wrong = () => json({ error: 'That’s not the password.', code: 'wrong_password' }, 403);

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (server.down) throw new TypeError('Failed to fetch');
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  switch (`${init?.method ?? 'GET'} ${url}`) {
    case 'GET /api/password':
      return json({
        available: server.available,
        enabled: server.password !== null,
        unlocked: server.password === null || server.session,
      });
    case 'POST /api/password/unlock':
      if (body.password !== server.password) return wrong();
      server.session = true;
      return done();
    case 'PUT /api/password':
      if (server.password !== null && body.current !== server.password) return wrong();
      server.password = body.password;
      server.session = true;
      return done();
    case 'POST /api/password/lock':
      server.session = false;
      return done();
    case 'POST /api/auth/login':
      return json({ auth_url: 'https://accounts.spotify.com/authorize' });
    default:
      return json({});
  }
}

const settle = async (ms = 600) => {
  for (let slice = 0; slice < 6; slice += 1) {
    await act(async () => vi.advanceTimersByTimeAsync(ms / 6));
  }
};
const render = async (children: React.ReactNode) => {
  await act(async () => root.render(<PasswordGate>{children}</PasswordGate>));
  await settle();
};
const text = () => document.body.textContent ?? '';
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (el) => el.textContent?.trim() === label || el.getAttribute('aria-label') === label,
  );
  if (!found) throw new Error(`No button "${label}" in: ${text()}`);
  return found;
};
const click = async (label: string) => {
  await act(async () => button(label).click());
  await settle();
};
const field = (label: string) => {
  const found = [...document.querySelectorAll<HTMLInputElement>('input:not([hidden])')].find(
    (el) => (el.getAttribute('aria-label') ?? el.labels?.[0]?.textContent ?? '').startsWith(label),
  );
  if (!found) throw new Error(`No field "${label}" in: ${text()}`);
  return found;
};
const type = (label: string, value: string) =>
  act(async () => {
    const input = field(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  server = { available: true, password: null, session: false, down: false };
  vi.stubGlobal('fetch', vi.fn(answer));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('PasswordGate', () => {
  it('shows the app right away without a password', async () => {
    await render('the app');
    expect(text()).toBe('the app');
  });

  describe('and the pages that were open the last time', () => {
    const URL = '/api/library';
    const isKept = (value: unknown): value is { name: string } => value !== null;
    let shelf: ShelfAnswer[];
    /** What the app finds when it is drawn. */
    const App = () => <>{cachedResource(URL, isKept)?.name ?? 'nothing'}</>;

    beforeEach(() => {
      clearResourceCache();
      void takeFirstLive();
      shelf = [{ url: URL, text: '{"name":"3am drive"}', at: Date.now() }];
      setShelf({
        read: async () => ({ owner: `spotify:user:robin  ${__APP_VERSION__}`, answers: shelf }),
        write: async () => undefined,
        clear: async () => void (shelf = []),
      });
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
        url === '/api/live' && (server.password === null || server.session)
          ? new Promise((resolve) => {
              const live = {
                status: 'live',
                friends: [],
                account_profile: { user_uri: server.account ?? 'spotify:user:robin' },
              };
              window.setTimeout(() => resolve(json(live)), server.slow ? 5_000 : 10);
            })
          : answer(url, init),
      );
    });
    afterEach(() => setShelf(null));

    it('has them in its first frame', async () => {
      await render(<App />);
      expect(text()).toBe('3am drive');
    });

    it('does not wait long for a slow server', async () => {
      server.slow = true;
      await render(<App />);
      expect(text()).toBe('nothing');
    });

    it('does not show them to another account', async () => {
      server.account = 'spotify:user:kiki';
      await render(<App />);
      expect(text()).toBe('nothing');
      expect(shelf).toEqual([]);
    });

    it('deletes them when the dashboard is locked', async () => {
      server.password = 'correct horse';
      await render(<App />);
      expect(text()).toContain('Enter your password');
      expect(shelf).toEqual([]);
    });
  });

  it('does not keep people out when the server cannot be reached', async () => {
    server.down = true;
    await render('the app');
    expect(text()).toBe('the app');
  });

  it('asks for the password, says when it is wrong and then opens the app', async () => {
    server.password = 'correct horse';
    await render('the app');
    expect(text()).toContain('Enter your password');
    expect(text()).not.toContain('the app');
    expect(document.activeElement).toBe(field('Password'));

    await type('Password', 'nope');
    await click('Unlock');
    expect(text()).toContain('That’s not the password.');

    await type('Password', 'correct horse');
    await click('Unlock');
    expect(text()).toBe('the app');
  });

  it('locks an open app when the password was changed on another device', async () => {
    server.password = 'correct horse';
    server.session = true;
    await render('the app');
    expect(text()).toBe('the app');

    server.session = false;
    // Spotify being signed out is a 401 too, and no reason to lock.
    await act(async () => reportIfLocked(json({ code: 'unauthenticated' }, 401)));
    await settle();
    expect(text()).toBe('the app');

    await act(async () => reportIfLocked(json({ code: 'password_required' }, 401)));
    await settle();
    expect(text()).toContain('Enter your password');
  });
});

describe('the first run', () => {
  const visit = (hostname: string) =>
    vi.stubGlobal('location', { ...window.location, hostname });
  const start = (hasArchive = false) =>
    render(
      <Onboarding
        open
        snapshot={null}
        hasArchive={hasArchive}
        onConnected={() => {}}
        onClose={() => {}}
      />,
    );

  it('starts with a password on another device and goes on to Spotify', async () => {
    visit('192.168.1.20');
    await start();
    expect(text()).toContain('Choose a password');

    await type('New password', 'short');
    await click('Set password');
    expect(text()).toContain('Use at least 8 characters.');
    expect(server.password).toBeNull();

    await type('New password', 'correct horse');
    await click('Set password');
    expect(server.password).toBe('correct horse');
    expect(text()).toContain('Continue with Spotify');
  });

  it('can be skipped', async () => {
    visit('my-pc.tail1234.ts.net');
    await start();
    await click('Skip');
    expect(text()).toContain('Continue with Spotify');
    expect(server.password).toBeNull();
  });

  it.each([
    ['on the computer that runs bside', '127.0.0.1', true, false],
    ['when there are plays already', '192.168.1.20', true, true],
    ['in the demo', '192.168.1.20', false, false],
  ])('is not there %s', async (_, hostname, available, hasArchive) => {
    server.available = available;
    visit(hostname);
    await start(hasArchive);
    expect(text()).toContain('Continue with Spotify');
    expect(text()).not.toContain('Choose a password');
  });
});

describe('PasswordSettings', () => {
  it('sets, changes and removes the password', async () => {
    await render(<PasswordSettings />);
    await click('Set password');
    await type('New password', 'correct horse');
    await click('Save password');
    expect(server.password).toBe('correct horse');

    await click('Change');
    await type('Current password', 'nope');
    await type('New password', 'battery staple');
    await click('Save password');
    expect(text()).toContain('That’s not the password.');
    expect(server.password).toBe('correct horse');

    await type('Current password', 'correct horse');
    await click('Save password');
    expect(server.password).toBe('battery staple');

    await click('Remove');
    await type('Current password', 'battery staple');
    await click('Remove password');
    expect(server.password).toBeNull();
    expect(text()).toContain('everyone who can open this address');
  });

  it('locks this browser', async () => {
    server.password = 'correct horse';
    server.session = true;
    await render(<PasswordSettings />);
    await click('Lock');
    expect(text()).toContain('Enter your password');
  });

  it('is not there in the desktop app', async () => {
    server.available = false;
    await render(<PasswordSettings />);
    expect(text()).toBe('');
  });
});
