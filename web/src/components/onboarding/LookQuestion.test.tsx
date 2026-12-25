// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/headless', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/headless')>()),
  usePlayerState: () => ({ track: null, isPlaying: false }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
/** bside opened again: nothing is kept but what is in the storage. */
let App: (props: { canAsk: boolean }) => React.ReactNode;

async function start(canAsk = true) {
  vi.resetModules();
  const { LookQuestion } = await import('@/components/onboarding/LookQuestion');
  const { useLookQuestion } = await import('@/hooks/useLookQuestion');
  App = function App({ canAsk }) {
    const { isAsking, close } = useLookQuestion(canAsk);
    return <LookQuestion open={isAsking} profile={null} friends={[]} onClose={close} />;
  };
  if (root) await act(async () => root.unmount());
  document.body.innerHTML = '';
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await show(canAsk);
}

const show = (canAsk: boolean) => act(async () => root.render(<App canAsk={canAsk} />));
const question = () => document.querySelector('[role="dialog"][aria-label="Choose a look"]');
const saved = () => window.localStorage.getItem('bside:look');

async function click(find: () => HTMLElement | undefined) {
  await act(async () => find()!.click());
}
const pickRecord = () =>
  click(() => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')][1]);
const goOn = () =>
  click(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Continue'));

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('the question for people who had bside before there were two looks', () => {
  it('comes once, also when nothing is changed', async () => {
    await start();
    expect(question()).not.toBeNull();
    expect(saved()).toBeNull();
    await goOn();
    expect(saved()).toBe('panels');

    await start();
    expect(question()).toBeNull();
  });

  it('stays after a look was picked, until somebody goes on', async () => {
    await start();
    await pickRecord();
    expect(saved()).toBe('record');
    // Something else opened meanwhile.
    await show(false);
    expect(question()).not.toBeNull();
    await goOn();
    expect(saved()).toBe('record');

    await start();
    expect(question()).toBeNull();
  });

  it('keeps what is there with Escape', async () => {
    await start();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(saved()).toBe('panels');
  });

  it('waits while something else is going on', async () => {
    await start(false);
    expect(question()).toBeNull();
    await show(true);
    expect(question()).not.toBeNull();
  });

  it('does not come after the choice was made in the settings', async () => {
    window.localStorage.setItem('bside:look', 'record');
    await start();
    expect(question()).toBeNull();
  });

  it('does not undo what another tab chose meanwhile', async () => {
    await start();
    window.localStorage.setItem('bside:look', 'record');
    await act(async () =>
      window.dispatchEvent(new StorageEvent('storage', { key: 'bside:look', newValue: 'record' })),
    );
    await goOn();
    expect(saved()).toBe('record');
  });

  it('does not ask each time where nothing can be saved', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await start();
    expect(question()).toBeNull();
    vi.restoreAllMocks();
  });
});
