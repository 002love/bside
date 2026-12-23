// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePublicDemo } from '@/hooks/usePublicDemo';
import { hasSeenDemoWelcome, rememberDemoWelcome } from '@/lib/demo';
import { DemoStrip } from './DemoStrip';
import { DemoWelcome } from './DemoWelcome';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();

const visit = (hostname: string) => vi.stubGlobal('location', { ...window.location, hostname });
const reply = (body: unknown, status = 200) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  window.localStorage.clear();
  vi.stubGlobal('fetch', fetchMock);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe('usePublicDemo', () => {
  function Probe() {
    return <>{String(usePublicDemo())}</>;
  }
  const answer = async () => {
    await act(async () => root.render(<Probe />));
    return container.textContent;
  };

  it('is on for the demo on a public address', async () => {
    visit('bside.dentry.rocks');
    reply({ demo_mode: true });
    expect(await answer()).toBe('true');
  });

  it('is off for a real bside on another computer', async () => {
    visit('192.168.1.20');
    reply({ demo_mode: false });
    expect(await answer()).toBe('false');
  });

  it('is off without asking on your own computer', async () => {
    visit('127.0.0.1');
    reply({ demo_mode: true });
    expect(await answer()).toBe('false');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is off when the server does not answer', async () => {
    visit('bside.dentry.rocks');
    reply({ error: 'nope' }, 500);
    expect(await answer()).toBe('false');
  });
});

describe('DemoWelcome', () => {
  const button = () =>
    [...document.querySelectorAll('button')].find((el) => el.textContent === 'Try the demo');

  it('opens the demo from the button and with Escape', async () => {
    const onClose = vi.fn();
    await act(async () => root.render(<DemoWelcome open onClose={onClose} />));
    await act(async () => button()?.click());
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('links to the install guide', async () => {
    await act(async () => root.render(<DemoWelcome open onClose={() => {}} />));
    expect(document.querySelector<HTMLAnchorElement>('[role="dialog"] a')?.href).toBe(
      'https://github.com/002love/bside#install',
    );
  });

  it('is shown once per browser', () => {
    expect(hasSeenDemoWelcome()).toBe(false);
    rememberDemoWelcome();
    expect(hasSeenDemoWelcome()).toBe(true);
  });
});

it('DemoStrip links to the repository and the install guide', async () => {
  await act(async () => root.render(<DemoStrip />));
  expect([...container.querySelectorAll('a')].map((link) => link.href)).toEqual([
    'https://github.com/002love/bside',
    'https://github.com/002love/bside#install',
  ]);
});
