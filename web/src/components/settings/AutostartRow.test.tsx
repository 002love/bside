// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StartStep } from '@/components/onboarding/steps';
import { AboutSettings } from '@/components/settings/AboutSettings';
import { SettingsSaveContext } from '@/components/settings/shared';
import { UpdatesProvider } from '@/hooks/useUpdates';
import type { AutostartStatus } from '@/lib/autostartApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LABEL = 'Start bside with your computer';

let container: HTMLDivElement;
let root: Root;
let status: AutostartStatus;
let refuses: boolean;
let saves: Promise<boolean>[];

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (url !== '/api/autostart') return new Response('{}', { status: 404 });
  if (init?.method === 'PUT') {
    if (refuses) return new Response('{"error":"The system says no"}', { status: 500 });
    status = { ...status, enabled: JSON.parse(String(init.body)).enabled };
  }
  return new Response(JSON.stringify(status));
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const render = async (children: React.ReactNode) => {
  await act(async () => root.render(children));
  await settle();
};
const openSettings = () =>
  render(
    <SettingsSaveContext.Provider value={{ track: (save) => void saves.push(save) }}>
      <UpdatesProvider>
        <AboutSettings />
      </UpdatesProvider>
    </SettingsSaveContext.Provider>,
  );
const toggle = () => {
  const label = [...container.querySelectorAll('label')].find((el) => el.textContent?.includes(LABEL));
  return label ? document.getElementById(label.htmlFor) : null;
};
const isOn = () => toggle()?.getAttribute('aria-checked');

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  status = { available: true, enabled: true };
  refuses = false;
  saves = [];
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

describe('starting with the computer', () => {
  it('can be turned off', async () => {
    await openSettings();
    expect(isOn()).toBe('true');
    await act(async () => toggle()!.click());
    await settle();
    expect(isOn()).toBe('false');
    expect(status.enabled).toBe(false);
    expect(await saves[0]).toBe(true);
  });

  it('goes back when the system refuses', async () => {
    refuses = true;
    await openSettings();
    await act(async () => toggle()!.click());
    await settle();
    expect(isOn()).toBe('true');
    expect(await saves[0]).toBe(false);
  });

  it('follows the menu of the tray icon', async () => {
    await openSettings();
    status = { available: true, enabled: false };
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(isOn()).toBe('false');
  });

  it('is not there in a browser', async () => {
    status = { available: false, enabled: false };
    await openSettings();
    expect(toggle()).toBeNull();
  });

  it('is mentioned on the first run once it is on', async () => {
    await render(<StartStep onDone={() => {}} />);
    expect(container.textContent).toContain('It starts with your computer');
    expect(container.textContent).not.toContain('Keep bside running');
  });
});
