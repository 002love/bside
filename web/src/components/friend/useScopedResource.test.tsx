// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearResourceCache } from '@/lib/resourceCache';
import {
  useScopedResource,
  type ResourceView,
  type ScopedResourceOptions,
} from './useScopedResource';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Payload {
  who: string;
}

const isPayload = (value: unknown): value is Payload =>
  typeof (value as Payload | null)?.who === 'string';

/** Requests in order; the test decides when and how each one ends. Aborting is ignored on
 *  purpose, so a late answer reaches the hook the way it would after a lost race. */
let requests: { url: string; signal: AbortSignal; answer: (body: unknown, ok?: boolean) => void }[];
let root: Root;
let view: ResourceView<Payload> & { retry: () => void };

function Probe(props: Omit<ScopedResourceOptions<Payload>, 'isValid'>) {
  const current = useScopedResource({ ...props, isValid: isPayload });
  useEffect(() => {
    view = current;
  });
  return null;
}

const render = (owner: string, extra: { days?: number; refreshTick?: number; enabled?: boolean } = {}) =>
  act(async () => {
    const { days = 30, refreshTick = 0, enabled } = extra;
    root.render(
      <Probe
        owner={owner}
        url={`/api/x?users=${owner}&days=${days}`}
        days={days}
        refreshTick={refreshTick}
        enabled={enabled}
      />,
    );
  });

const answer = (index: number, body: unknown, ok = true) =>
  act(async () => requests[index].answer(body, ok));

beforeEach(() => {
  requests = [];
  clearResourceCache();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string, init: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          requests.push({
            url,
            signal: init.signal,
            answer: (body, ok = true) =>
              resolve({ ok, status: ok ? 200 : 500, json: async () => body }),
          });
        }),
    ),
  );
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('useScopedResource', () => {
  it('never shows one person under another, whatever order answers arrive in', async () => {
    await render('anna');
    await answer(0, { who: 'anna' });
    expect(view.data).toEqual({ who: 'anna' });

    await render('bob');
    expect(view).toMatchObject({ data: null, loading: true });
    expect(requests[0].signal.aborted).toBe(true);

    await render('cleo');
    await answer(2, { who: 'cleo' });
    await answer(1, { who: 'bob' });
    expect(view.data).toEqual({ who: 'cleo' });
  });

  it('ignores a late failure of the previous person', async () => {
    await render('anna');
    await render('bob');
    await answer(1, { who: 'bob' });
    await answer(0, null, false);
    expect(view).toMatchObject({ data: { who: 'bob' }, failed: false });
  });

  it('keeps data through a background refresh, also when that fails', async () => {
    await render('anna');
    await answer(0, { who: 'anna' });

    await render('anna', { refreshTick: 1 });
    expect(view).toMatchObject({ data: { who: 'anna' }, loading: false, stale: false });
    await answer(1, null, false);
    expect(view).toMatchObject({ data: { who: 'anna' }, failed: false });
  });

  it('marks the old period as stale, and shows an error if the new one fails', async () => {
    await render('anna', { days: 7 });
    await answer(0, { who: 'week' });

    await render('anna', { days: 30 });
    expect(view).toMatchObject({ data: { who: 'week' }, dataDays: 7, stale: true });
    await answer(1, null, false);
    // Last week's numbers must not stand in for the month that was asked for.
    expect(view).toMatchObject({ data: null, failed: true, loading: false });
  });

  it('can be retried, and treats a malformed answer as a failure', async () => {
    await render('anna');
    await answer(0, { error: 'nope' });
    expect(view.failed).toBe(true);

    await act(async () => view.retry());
    expect(view).toMatchObject({ failed: false, loading: true });
    await answer(1, { who: 'anna' });
    expect(view.data).toEqual({ who: 'anna' });
  });

  it('waits until it is enabled and keeps its data when paused', async () => {
    await render('anna', { enabled: false });
    expect(requests).toHaveLength(0);
    await render('anna');
    await answer(0, { who: 'anna' });
    await render('anna', { enabled: false });
    expect(view.data).toEqual({ who: 'anna' });
  });

  it('shows what was loaded before right away when a page opens again, then refreshes it', async () => {
    await render('anna');
    await answer(0, { who: 'anna' });
    await act(async () => root.unmount());

    root = createRoot(document.createElement('div'));
    await render('anna');
    expect(view).toMatchObject({ data: { who: 'anna' }, loading: false, stale: false });
    await answer(1, { who: 'anna, later' });
    expect(view.data).toEqual({ who: 'anna, later' });
  });

  it('goes back to a person seen before without a loading state', async () => {
    await render('anna');
    await answer(0, { who: 'anna' });
    await render('bob');
    await answer(1, { who: 'bob' });

    await render('anna');
    expect(view).toMatchObject({ data: { who: 'anna' }, loading: false });
    await answer(2, null, false);
    expect(view).toMatchObject({ data: { who: 'anna' }, failed: false });
  });
});
