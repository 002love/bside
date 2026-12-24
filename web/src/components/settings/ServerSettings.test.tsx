// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Onboarding } from '@/components/onboarding/Onboarding';
import { PasswordGate } from '@/components/password/PasswordGate';
import { ServerSettings } from '@/components/settings/ServerSettings';
import { bsideHostname, bsideOrigin, connectedServer, type ServerChoice } from '@/lib/server';

vi.hoisted(() => vi.useFakeTimers());

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SERVER = 'http://192.168.1.10:8787';
const NO_ANSWER = 'Nothing answers at http://10.0.0.1.';

let container: HTMLDivElement;
let root: Root;
/** What the app has stored, and whether the bside it shows is locked. */
let choice: ServerChoice;
let locked: boolean;
let requests: string[];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function answer(url: string, init?: RequestInit): Promise<Response> {
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const request = `${init?.method ?? 'GET'} ${url}`;
  requests.push(request);
  switch (request) {
    case 'GET /api/server':
      return json(choice);
    case 'PUT /api/server':
      if (body.address !== '192.168.1.10:8787') return json({ error: NO_ANSWER, code: 'no_answer' }, 502);
      choice = { available: true, address: SERVER };
      return json(choice);
    case 'DELETE /api/server':
      choice = { available: true, address: null };
      return json(choice);
    case 'GET /api/password':
      return json({ available: true, enabled: locked, unlocked: !locked });
    case 'POST /api/auth/login':
      return json({ auth_url: 'https://accounts.spotify.com/authorize' });
    default:
      return json({});
  }
}

/** The app writes the address into the page while it is connected. */
function writeAddress(address: string) {
  const meta = document.createElement('meta');
  meta.name = 'bside-server';
  meta.content = address;
  document.head.appendChild(meta);
}

const settle = async () => {
  for (let slice = 0; slice < 6; slice += 1) {
    await act(async () => vi.advanceTimersByTimeAsync(100));
  }
};
const render = async (children: React.ReactNode) => {
  await act(async () => root.render(children));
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
const type = (value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>('input[inputmode="url"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  choice = { available: true, address: null };
  locked = false;
  requests = [];
  vi.stubGlobal('fetch', vi.fn(answer));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.querySelector('meta[name="bside-server"]')?.remove();
  vi.unstubAllGlobals();
});

describe('ServerSettings', () => {
  it('is not there in a browser', async () => {
    choice = { available: false, address: null };
    await render(<ServerSettings />);
    expect(text()).toBe('');
  });

  it('says why an address does not work, and connects to one that does', async () => {
    await render(<ServerSettings />);
    await click('Connect');
    expect(text()).toContain('What is on this computer stays');

    await type('10.0.0.1');
    await click('Connect');
    expect(text()).toContain(NO_ANSWER);

    await type('192.168.1.10:8787');
    expect(text()).not.toContain(NO_ANSWER);
    await click('Connect');
    expect(text()).toContain('The app starts again');
    expect(choice.address).toBe(SERVER);
  });

  it('asks before it disconnects', async () => {
    choice = { available: true, address: SERVER };
    await render(<ServerSettings />);
    expect(text()).toContain('192.168.1.10:8787');
    await click('Disconnect');
    expect(requests).not.toContain('DELETE /api/server');
    await click('Yes, disconnect');
    expect(choice.address).toBeNull();
    expect(text()).toContain('The app starts again');
  });
});

describe('the first run of the app', () => {
  const start = () =>
    render(
      <Onboarding
        open
        snapshot={null}
        hasArchive={false}
        onConnected={() => {}}
        onClose={() => {}}
      />,
    );

  it('offers the bside on a server', async () => {
    await start();
    await click('Connect to it');
    expect(text()).toContain('Where is your bside?');
    await type('10.0.0.1');
    await click('Connect');
    expect(text()).toContain(NO_ANSWER);
    await click('Use bside on this computer');
    expect(text()).toContain('Continue with Spotify');
  });

  it('does not offer it in a browser', async () => {
    choice = { available: false, address: null };
    await start();
    expect(text()).toContain('Continue with Spotify');
    expect(text()).not.toContain('Connect to it');
  });
});

describe('a connected app', () => {
  it('goes by the address of the server, not by its own', () => {
    expect(connectedServer()).toBeNull();
    expect(bsideOrigin()).toBe(window.location.origin);
    expect(bsideHostname()).toBe(window.location.hostname);
    writeAddress(SERVER);
    expect(bsideOrigin()).toBe(SERVER);
    expect(bsideHostname()).toBe('192.168.1.10');
  });

  it('can leave a server whose password nobody knows', async () => {
    locked = true;
    choice = { available: true, address: SERVER };
    writeAddress(SERVER);
    await render(<PasswordGate>the app</PasswordGate>);
    expect(text()).toContain('The bside at 192.168.1.10:8787 is protected');
    await click('Use bside on this computer');
    expect(choice.address).toBeNull();
  });
});
