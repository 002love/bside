// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { UseUpdatesResult } from '@/hooks/useUpdates';
import type { UpdateStatus } from '@/types/updates';
import { UpdateNotice } from './UpdateNotice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const updates = vi.hoisted(() => ({
  status: null as UpdateStatus | null,
  quietNotesVersion: null as string | null,
  install: vi.fn(async () => {}),
  dismiss: vi.fn(async () => true),
  markNotesSeen: vi.fn(async () => true),
}));
vi.mock('@/hooks/useUpdates', () => ({
  useUpdates: () => updates as unknown as UseUpdatesResult,
}));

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

let container: HTMLDivElement;
let root: Root;
const onOpenAbout = vi.fn();
const onOpenNotes = vi.fn();

beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
  onOpenAbout.mockReset();
  onOpenNotes.mockReset();
  updates.quietNotesVersion = null;
  updates.install.mockClear();
  updates.dismiss.mockClear();
  updates.markNotesSeen.mockClear();
});

afterEach(() => act(() => root.unmount()));

async function show(patch: Partial<UpdateStatus> | null) {
  updates.status = patch && { ...OUT, ...patch };
  await act(async () =>
    root.render(
      <UpdateNotice layout="sidebar" onOpenAbout={onOpenAbout} onOpenNotes={onOpenNotes} />,
    ),
  );
}

const controls = () => [...container.querySelectorAll<HTMLElement>('button, a')];
const labels = () => controls().map((el) => el.textContent || el.getAttribute('aria-label'));
const announced = () =>
  [...container.querySelectorAll('[role="status"]')].map((el) => el.textContent).join('');

const HIDE = 'Hide until the next version';

describe('UpdateNotice', () => {
  it('stays empty without a new version, and once that one was hidden', async () => {
    for (const patch of [null, { available: false }, { dismissed: true }]) {
      await show(patch);
      expect(container.textContent).toBe('');
      expect(controls()).toEqual([]);
    }
  });

  it('lets the desktop app replace itself', async () => {
    await show({});
    expect(announced()).toBe('bside 0.19.0 is out');
    expect(labels()).toEqual(['Update', HIDE]);
    controls()[0].click();
    expect(updates.install).toHaveBeenCalledTimes(1);
    controls()[1].click();
    expect(updates.dismiss).toHaveBeenCalledTimes(1);
  });

  it('opens the page with the command where one has to be run', async () => {
    await show({ method: 'command', command: 'bside update' });
    expect(labels()).toEqual(['See how', HIDE]);
    controls()[0].click();
    expect(onOpenAbout).toHaveBeenCalledTimes(1);
    expect(updates.install).not.toHaveBeenCalled();
  });

  it('leads to the release where it has to be downloaded', async () => {
    await show({ method: 'download' });
    expect(labels()).toEqual(['Download', HIDE]);
    expect(controls()[0].getAttribute('href')).toBe(OUT.notes_url);
  });

  it('shows how far an install is, without reading out every percent', async () => {
    await show({ install: { phase: 'downloading', progress: 0.43 } });
    expect(container.textContent).toBe('Updating to 0.19.043%');
    expect(announced()).toBe('Updating to 0.19.0');
    expect(controls()).toEqual([]);

    await show({ install: { phase: 'installing' } });
    expect(container.textContent).toBe('Restarting');
    expect(controls()).toEqual([]);
  });

  it('is one icon with its name in the strip', async () => {
    updates.status = OUT;
    await act(async () =>
      root.render(
        <TooltipProvider>
          <UpdateNotice layout="strip" onOpenAbout={onOpenAbout} />
        </TooltipProvider>,
      ),
    );
    expect(labels()).toEqual(['bside 0.19.0 is out']);
    controls()[0].click();
    expect(onOpenAbout).toHaveBeenCalledTimes(1);
    expect(updates.install).not.toHaveBeenCalled();

    updates.status = { ...OUT, dismissed: true };
    await act(async () =>
      root.render(
        <TooltipProvider>
          <UpdateNotice layout="strip" onOpenAbout={onOpenAbout} />
        </TooltipProvider>,
      ),
    );
    expect(controls()).toEqual([]);
  });

  it('says what went wrong and offers another try', async () => {
    await show({ install: { phase: 'failed', error: 'The new version could not be downloaded.' } });
    expect(announced()).toBe('Update failedThe new version could not be downloaded.');
    expect(labels()).toEqual(['Try again', HIDE]);
    controls()[0].click();
    expect(updates.install).toHaveBeenCalledTimes(1);
  });

  it('shows the quiet New in line after an update and opens the notes directly', async () => {
    updates.quietNotesVersion = '0.38.0';
    await show({ current: '0.38.0', latest: '0.38.0', available: false });
    expect(announced()).toBe('bside was updated to 0.38.0');
    expect(labels()).toEqual(['New in 0.38.0', 'Hide']);
    controls()[0].click();
    expect(onOpenNotes).toHaveBeenCalledWith('0.38.0');
    expect(onOpenAbout).not.toHaveBeenCalled();
    controls()[1].click();
    expect(updates.markNotesSeen).toHaveBeenCalledTimes(1);
  });

  it('lets a newer version win over the post-update line', async () => {
    updates.quietNotesVersion = '0.18.0';
    await show({});
    expect(labels()).toEqual(['Update', HIDE]);
  });

  it('shows a Newspaper icon in the strip and row for post-update notes', async () => {
    updates.status = { ...OUT, current: '0.38.0', latest: '0.38.0', available: false };
    updates.quietNotesVersion = '0.38.0';
    await act(async () =>
      root.render(
        <TooltipProvider>
          <UpdateNotice layout="row" onOpenAbout={onOpenAbout} onOpenNotes={onOpenNotes} />
        </TooltipProvider>,
      ),
    );
    expect(labels()).toEqual(['New in 0.38.0']);
    controls()[0].click();
    expect(onOpenNotes).toHaveBeenCalledWith('0.38.0');
  });
});
