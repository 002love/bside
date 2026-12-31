// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePublicDemo } from '@/hooks/usePublicDemo';
import { hasSeenDemoWelcome, rememberDemoWelcome } from '@/lib/demo';
import {
  INSTALL_APP_UNIX_COMMAND,
  INSTALL_APP_WINDOWS_COMMAND,
  INSTALL_APP_WINGET_COMMAND,
} from '@/lib/project';
import { DemoStrip } from './DemoStrip';
import { DemoWelcome } from './DemoWelcome';
import { DownloadDialog } from './DownloadDialog';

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

const button = (label: string) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent === label);
const noop = () => {};

describe('DemoWelcome', () => {
  it('opens the demo from the button and with Escape', async () => {
    const onClose = vi.fn();
    await act(async () => root.render(<DemoWelcome open onClose={onClose} onGet={noop} />));
    await act(async () => button('Try the demo')?.click());
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('opens the desktop app only once and keeps download, demo and retry available', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const onClose = vi.fn();
    const onGet = vi.fn();
    window.history.replaceState(null, '', '/#open-bside');
    await act(async () => root.render(
      <StrictMode><DemoWelcome open openFromLink onClose={onClose} onGet={onGet} /></StrictMode>,
    ));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(assign).toHaveBeenCalledExactlyOnceWith('bside://open');
    expect(window.location.hash).toBe('');
    await act(async () => button('Open bside')?.click());
    expect(assign).toHaveBeenCalledTimes(2);
    await act(async () => button('Get bside')?.click());
    await act(async () => button('Try the demo')?.click());
    expect(onGet).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('offers bside itself', async () => {
    const onGet = vi.fn();
    await act(async () => root.render(<DemoWelcome open onClose={noop} onGet={onGet} />));
    await act(async () => button('Get bside')?.click());
    expect(onGet).toHaveBeenCalledOnce();
  });

  it('stays when Escape closes the download window on top of it', async () => {
    const onClose = vi.fn();
    const onCloseDownload = vi.fn();
    reply({}, 503);
    await act(async () =>
      root.render(
        <>
          <DemoWelcome open onClose={onClose} onGet={noop} />
          <DownloadDialog open onClose={onCloseDownload} />
        </>,
      ),
    );
    await act(
      async () =>
        void document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        ),
    );
    expect(onCloseDownload).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('is shown once per browser', () => {
    expect(hasSeenDemoWelcome()).toBe(false);
    rememberDemoWelcome();
    expect(hasSeenDemoWelcome()).toBe(true);
  });
});

it('DemoStrip links to the repository and offers bside itself', async () => {
  const onGet = vi.fn();
  await act(async () => root.render(<DemoStrip onGet={onGet} />));
  expect(container.querySelector('a')?.href).toBe('https://github.com/002love/bside');
  await act(async () => button('Get bside')?.click());
  expect(onGet).toHaveBeenCalledOnce();
});

describe('DownloadDialog', () => {
  const RELEASE = 'https://github.com/002love/bside/releases/download/v1.2.3/';
  const SETUP = 'bside-v1.2.3-x86_64-windows-setup.exe';
  const MAC_ARM = 'bside-v1.2.3-aarch64-macos.dmg';
  const ARCH = 'bside-x86_64-linux.pkg.tar.zst';
  const visitWith = (userAgent: string, clipboard?: { writeText: (text: string) => Promise<void> }) =>
    vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0, ...(clipboard ? { clipboard } : {}) });
  const link = (label: string) =>
    document.querySelector<HTMLAnchorElement>(`a[aria-label="${label}"]`);
  const show = () => act(async () => root.render(<DownloadDialog open onClose={noop} />));

  // A good answer is kept for the whole visit, so the failures in this file have to come first.
  it('shows the Windows one-line installer and falls back to GitHub when files are not known', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    visitWith('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', { writeText });
    reply({ message: 'rate limited' }, 403);
    await show();
    expect([...document.querySelectorAll('code')].map((el) => el.textContent)).toEqual([
      INSTALL_APP_WINGET_COMMAND,
      INSTALL_APP_WINDOWS_COMMAND,
    ]);
    await act(async () => button('Copy')?.click());
    expect(writeText).toHaveBeenCalledWith(INSTALL_APP_WINGET_COMMAND);
    expect(link('Download for Windows')?.href).toBe(
      'https://github.com/002love/bside/releases/latest',
    );
    expect(document.body.textContent).toContain('GitHub isn’t answering');
  });

  it('starts with the system of the visitor and explains what to do with a downloaded file', async () => {
    visitWith('Mozilla/5.0 (X11; Linux x86_64)');
    reply([
      {
        tag_name: 'v1.2.3',
        draft: false,
        prerelease: false,
        assets: [SETUP, MAC_ARM, ARCH].map((name) => ({
          name,
          browser_download_url: RELEASE + name,
        })),
      },
    ]);
    await show();
    expect(document.querySelector('code')?.textContent).toBe(INSTALL_APP_UNIX_COMMAND);
    expect([...document.querySelectorAll('h3')].map((el) => el.textContent)).toEqual([
      'Linux',
      'Windows',
      'Mac',
      'Home server',
    ]);

    // Switching OS tab updates the one-line install command.
    await act(async () => button('Windows')?.click());
    expect([...document.querySelectorAll('code')].map((el) => el.textContent)).toEqual([
      INSTALL_APP_WINGET_COMMAND,
      INSTALL_APP_WINDOWS_COMMAND,
    ]);

    const windows = link('Download for Windows');
    expect(windows?.href).toBe(RELEASE + SETUP);
    await act(async () => windows?.click());
    expect(document.body.textContent).toContain('Windows protected your PC');
    expect(document.body.textContent).toContain('press More info, then Run anyway');

    await act(async () => button('Other systems')?.click());
    expect(link('Download for Windows')).not.toBeNull();
  });

  it('shows macOS curl installer up front and Gatekeeper guidance after direct DMG download', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    visitWith('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', { writeText });
    await show();

    // Recommended one-line installer is visible immediately on macOS.
    expect(document.querySelector('code')?.textContent).toBe(INSTALL_APP_UNIX_COMMAND);
    await act(async () => button('Copy')?.click());
    expect(writeText).toHaveBeenCalledWith(INSTALL_APP_UNIX_COMMAND);
    expect(button('Copied')).toBeDefined();

    // Switching OS resets Copy button state so it doesn't show "Copied" for another OS command.
    await act(async () => button('Windows')?.click());
    expect([...document.querySelectorAll('code')].map((el) => el.textContent)).toEqual([
      INSTALL_APP_WINGET_COMMAND,
      INSTALL_APP_WINDOWS_COMMAND,
    ]);
    expect(button('Copied')).toBeUndefined();
    expect(button('Copy')).toBeDefined();

    // Direct DMG download still shows clear Applications -> Terminal (xattr) -> Open order.
    const mac = link('Download for Mac, Apple M chip');
    expect(mac?.href).toBe(RELEASE + MAC_ARM);
    await act(async () => mac?.click());

    expect(document.body.textContent).toContain(
      'macOS may say bside is damaged because it isn’t notarized yet',
    );
    const steps = [...document.querySelectorAll('ol li')].map((el) => el.textContent ?? '');
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain('Applications');
    expect(steps[1]).toContain('Terminal');
    expect(steps[1]).toContain('xattr -cr /Applications/bside.app');
    expect(steps[2]).toContain('Open bside');

    writeText.mockClear();
    await act(async () => button('Copy')?.click());
    expect(writeText).toHaveBeenCalledWith('xattr -cr /Applications/bside.app');
    expect(button('Copied')).toBeDefined();
  });

  it('gives Arch Linux the command for its own package', async () => {
    visitWith('Mozilla/5.0 (X11; Linux x86_64)');
    await show();
    const arch = link('Download for Linux, Arch');
    expect(arch?.href).toBe(RELEASE + ARCH);
    await act(async () => arch?.click());
    expect(document.querySelector('code')?.textContent).toBe(`sudo pacman -U ./${ARCH}`);
  });

  it('sends people on a phone to their computer', async () => {
    visitWith('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)');
    await show();
    expect(document.body.textContent).toContain('bside runs on a computer');
    expect(link('Download for Windows')).toBeNull();
  });
});
