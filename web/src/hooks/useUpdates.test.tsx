// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '@/types/updates';
import { UpdatesProvider, useUpdates, type UseUpdatesResult } from './useUpdates';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OUT: UpdateStatus = {
  current: '0.18.0',
  latest: '0.19.0',
  available: true,
  dismissed: false,
  notes_url: 'https://github.com/002love/bside/releases/tag/v0.19.0',
  checked_at_ms: 1_700_000_000_000,
  check_enabled: true,
  check_locked: false,
  method: 'app',
  command: null,
  install: { phase: 'idle' },
};

let root: Root;
let updates: UseUpdatesResult;
let renderCount: number;
let visibilityState: DocumentVisibilityState;
/** What the server would answer now, or null while it is gone. */
let server: UpdateStatus | null;
let replies: Record<string, () => Response | Promise<Response>>;
let requests: string[];
const reload = vi.fn();

function Probe({ onRender }: { onRender: (value: UseUpdatesResult) => void }) {
  onRender(useUpdates());
  return null;
}

const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const setVisibility = (next: DocumentVisibilityState) =>
  act(async () => {
    visibilityState = next;
    document.dispatchEvent(new Event('visibilitychange'));
  });
const refusal = (status: number, code: string, error: string) => () =>
  Response.json({ code, error }, { status });

async function open() {
  await act(async () =>
    root.render(
      <UpdatesProvider>
        <Probe
          onRender={(value) => {
            renderCount += 1;
            updates = value;
          }}
        />
      </UpdatesProvider>,
    ),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  renderCount = 0;
  visibilityState = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibilityState,
  });
  server = OUT;
  replies = {};
  requests = [];
  reload.mockReset();
  vi.stubGlobal('location', { reload });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (!server) throw new TypeError('Failed to fetch');
    return replies[url]?.() ?? Response.json(server);
  });
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe('useUpdates', () => {
  it('sees the first look of a new server in the first minutes, then asks rarely', async () => {
    server = { ...OUT, latest: null, available: false, checked_at_ms: null };
    await open();
    expect(updates.status?.available).toBe(false);

    server = OUT;
    await wait(30_000);
    expect(updates.status?.latest).toBe('0.19.0');

    await wait(90_000);
    requests = [];
    await wait(29 * 60_000);
    expect(requests).toEqual([]);
    await wait(60_000);
    expect(requests).toEqual(['GET /api/update']);
  });

  it('looks when someone comes back to the window after the focus cooldown', async () => {
    server = { ...OUT, available: false, latest: '0.18.0' };
    await open();
    // Advance past the two early looks so the next scheduled poll is 30 minutes away.
    await wait(120_000);
    requests = [];
    server = OUT;

    // Alt-tabbing within 60 seconds does not trigger an immediate refetch.
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(requests).toEqual([]);
    expect(updates.status?.available).toBe(false);

    await wait(59_000);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(requests).toEqual([]);

    // Once 60 seconds have elapsed, focusing refreshes cleanly.
    await wait(1_000);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(requests).toEqual(['GET /api/update']);
    expect(updates.status?.available).toBe(true);
  });

  it('keeps context identity stable when a poll returns an identical status', async () => {
    await open();
    const initialContext = updates;
    const initialStatus = updates.status;
    const rendersAfterMount = renderCount;

    await wait(30_000);
    expect(requests).toEqual(['GET /api/update', 'GET /api/update']);
    expect(renderCount).toBe(rendersAfterMount);
    expect(updates).toBe(initialContext);
    expect(updates.status).toBe(initialStatus);
  });

  it('pauses polling while hidden and resumes cleanly when visible again', async () => {
    server = { ...OUT, available: false, latest: '0.18.0' };
    await open();
    requests = [];

    await setVisibility('hidden');
    await wait(60 * 60_000);
    expect(requests).toEqual([]);

    // Returning after the scheduled interval elapsed fetches once and does not double-fetch on focus.
    server = OUT;
    await setVisibility('visible');
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(requests).toEqual(['GET /api/update']);
    expect(updates.status?.available).toBe(true);
  });

  it('waits out the remaining interval when returning before the poll is due', async () => {
    await open();
    requests = [];

    await wait(10_000);
    await setVisibility('hidden');
    await wait(10_000);
    await setVisibility('visible');
    expect(requests).toEqual([]);

    await wait(9_999);
    expect(requests).toEqual([]);
    await wait(1);
    expect(requests).toEqual(['GET /api/update']);
  });

  it('follows an install through the restart and loads the page of the new version', async () => {
    await open();
    await act(async () => {
      server = { ...OUT, install: { phase: 'downloading', progress: null } };
      const started = updates.install();
      expect(requests.at(-1)).toBe('POST /api/update/install');
      await started;
    });
    expect(updates.status?.install.phase).toBe('downloading');

    server = { ...OUT, install: { phase: 'downloading', progress: 0.5 } };
    await wait(500);
    expect(updates.status?.install).toEqual({ phase: 'downloading', progress: 0.5 });

    server = { ...OUT, install: { phase: 'installing' } };
    await wait(500);
    server = null;
    await wait(5_000);
    expect(updates.status?.install).toEqual({ phase: 'installing' });
    expect(reload).not.toHaveBeenCalled();

    server = { ...OUT, current: '0.19.0', available: false };
    await wait(500);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('takes a server that goes away right after the download for a restart', async () => {
    server = { ...OUT, install: { phase: 'downloading', progress: 0.98 } };
    await open();
    server = null;
    await wait(500);
    expect(updates.status?.install).toEqual({ phase: 'installing' });
  });

  it('keeps what it knows when the server is gone and nothing is being installed', async () => {
    await open();
    server = null;
    await wait(30_000);
    expect(updates.status).toEqual(OUT);
  });

  it('shows why an install failed, and tries again', async () => {
    const failed = { phase: 'failed', error: 'The new version could not be downloaded.' } as const;
    server = { ...OUT, install: { phase: 'downloading', progress: 0.1 } };
    await open();
    server = { ...OUT, install: failed };
    await wait(500);
    expect(updates.status?.install).toEqual(failed);

    // Nothing happens on its own after that.
    requests = [];
    await wait(5_000);
    expect(requests).toEqual([]);

    server = { ...OUT, install: { phase: 'downloading', progress: null } };
    await act(async () => updates.install());
    expect(updates.status?.install.phase).toBe('downloading');
  });

  it('says so when the install cannot start', async () => {
    await open();
    server = null;
    await act(async () => updates.install());
    expect(updates.status?.install).toEqual({
      phase: 'failed',
      error: 'bside is not responding.',
    });
  });

  it('drops the notice when there is nothing to install any more', async () => {
    await open();
    server = { ...OUT, available: false, latest: '0.18.0' };
    replies['/api/update/install'] = refusal(409, 'nothing_new', 'bside is up to date');
    await act(async () => updates.install());
    expect(updates.status).toEqual(server);
  });

  it('hides a version at once, and shows it again when that was not saved', async () => {
    await open();
    let answer!: (response: Response) => void;
    replies['/api/update/settings'] = () => new Promise((resolve) => (answer = resolve));

    let saved!: Promise<boolean>;
    await act(async () => {
      saved = updates.dismiss();
    });
    expect(updates.status?.dismissed).toBe(true);

    await act(async () => {
      answer(refusal(500, 'internal', 'The disk is full')());
      expect(await saved).toBe(false);
    });
    expect(updates.status?.dismissed).toBe(false);
  });

  it('does not bring a hidden notice back with an answer from before', async () => {
    await open();
    let answer!: (response: Response) => void;
    replies['/api/update'] = () => new Promise((resolve) => (answer = resolve));
    await act(async () => {
      const looking = updates.refresh();
      server = { ...OUT, dismissed: true };
      expect(await updates.dismiss()).toBe(true);
      answer(Response.json(OUT));
      await looking;
    });
    expect(updates.status?.dismissed).toBe(true);
  });

  it('tells what came of looking now', async () => {
    server = { ...OUT, available: false, latest: '0.18.0' };
    await open();
    replies['/api/update/check'] = refusal(502, 'check_failed', 'Could not reach GitHub');
    await act(async () => expect(await updates.check()).toBe('Could not reach GitHub'));
    expect(updates.status?.latest).toBe('0.18.0');

    replies = {};
    server = OUT;
    await act(async () => expect(await updates.check()).toBeNull());
    expect(updates.status?.latest).toBe('0.19.0');
  });
});
