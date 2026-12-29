// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryImportSection } from '@/components/settings/HistoryImportSection';
import {
  clearHistoryImportState,
  resetHistoryImportStateForTests,
  type ExtendedImportReport,
} from '@/lib/historyImportApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetHistoryImportStateForTests();
  document.querySelector('meta[name="bside-server"]')?.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.querySelector('meta[name="bside-server"]')?.remove();
  vi.unstubAllGlobals();
});

function selectFiles(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', {
    value: files,
    configurable: true,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('HistoryImportSection', () => {
  it('uploads selected files and renders counts transparently', async () => {
    const report: ExtendedImportReport = {
      files_processed: 2,
      entries_total: 150,
      imported: 120,
      skipped_duplicates: 15,
      skipped_short: 10,
      skipped_non_track: 5,
      skipped_invalid: 0,
      errors: [],
    };
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify(report), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<HistoryImportSection />));

    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['[]'], 'my_spotify_data.zip', { type: 'application/zip' });

    await act(async () => {
      selectFiles(input, [file]);
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/history/import');
    expect(container.textContent).toContain('120 plays added from 2 files.');
    expect(container.textContent).toContain('Already in bside');
    expect(container.textContent).toContain('15');
    expect(container.textContent).toContain('Under 30s');
    expect(container.textContent).toContain('10');
    expect(container.textContent).toContain('Non-music');
    expect(container.textContent).toContain('5');
    expect(container.textContent).toContain('Import more');
  });

  it('preserves active import state across tab unmount/remount and blocks double submission', async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      () => new Promise((resolve) => { resolveFetch = resolve; }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<HistoryImportSection />));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['[]'], 'export.zip', { type: 'application/zip' });

    await act(async () => {
      selectFiles(input, [file]);
    });
    expect(container.textContent).toContain('Importing export.zip…');

    // Simulate switching away to another Settings tab and coming back while still uploading.
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<HistoryImportSection />));

    const btn = container.querySelector<HTMLButtonElement>('button')!;
    expect(btn.disabled).toBe(true);
    expect(container.textContent).toContain('Importing export.zip…');

    const report: ExtendedImportReport = {
      files_processed: 1,
      entries_total: 10,
      imported: 10,
      skipped_duplicates: 0,
      skipped_short: 0,
      skipped_non_track: 0,
      skipped_invalid: 0,
      errors: [],
    };
    await act(async () => {
      resolveFetch(new Response(JSON.stringify(report), { status: 200 }));
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('10 plays added from 1 file.');
  });

  it('discloses remote bside server destination when connected to another host', async () => {
    const meta = document.createElement('meta');
    meta.name = 'bside-server';
    meta.content = 'https://music.example.ts.net';
    document.head.appendChild(meta);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ demo_mode: false }), { status: 200 })),
    );

    await act(async () => {
      root.render(<HistoryImportSection />);
      await Promise.resolve();
    });

    expect(container.textContent).toContain('sent directly to your bside server at music.example.ts.net');
    expect(container.textContent).not.toContain('processed locally on this computer');
  });

  it('hides upload controls in public demo mode', async () => {
    const meta = document.createElement('meta');
    meta.name = 'bside-server';
    meta.content = 'https://demo.bside.example';
    document.head.appendChild(meta);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ demo_mode: true }), { status: 200 })),
    );

    await act(async () => {
      root.render(<HistoryImportSection />);
      await Promise.resolve();
    });

    expect(container.textContent).toBe('');
  });

  it('surfaces server errors clearly without raw browser jargon', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: 'ZIP archive "bad.zip" does not contain any Spotify Extended Streaming History JSON files',
            code: 'invalid_history_file',
          }),
          { status: 400 },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<HistoryImportSection />));

    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['bad'], 'bad.zip', { type: 'application/zip' });

    await act(async () => {
      selectFiles(input, [file]);
      await Promise.resolve();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('does not contain any Spotify Extended Streaming History');
  });

  it('explains idempotent re-import when all plays are already in bside', async () => {
    const report: ExtendedImportReport = {
      files_processed: 1,
      entries_total: 40,
      imported: 0,
      skipped_duplicates: 40,
      skipped_short: 0,
      skipped_non_track: 0,
      skipped_invalid: 0,
      errors: [],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(report), { status: 200 })),
    );

    await act(async () => root.render(<HistoryImportSection />));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['[]'], 'Streaming_History_Audio_2024_0.json', {
      type: 'application/json',
    });

    await act(async () => {
      selectFiles(input, [file]);
      await Promise.resolve();
    });

    expect(container.textContent).toContain(
      'No new plays to add — all 40 matching plays are already in bside.',
    );

    // Sign-out clears the banner cleanly so a subsequent account does not see stale results.
    act(() => clearHistoryImportState());
    expect(container.textContent).not.toContain('No new plays to add');
  });

  it('rejects unsupported file extensions client-side before uploading', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => root.render(<HistoryImportSection />));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const pdf = new File(['%PDF-1.7'], 'receipt.pdf', { type: 'application/pdf' });

    await act(async () => {
      selectFiles(input, [pdf]);
      await Promise.resolve();
    });

    expect(fetchMock).not.toHaveBeenCalled();
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('is not a .json or .zip file');
  });

  it('maps server_unreachable errors separately from timeouts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 'server_unreachable', error: 'offline' }), {
            status: 502,
          }),
      ),
    );

    await act(async () => root.render(<HistoryImportSection />));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['[]'], 'export.json', { type: 'application/json' });

    await act(async () => {
      selectFiles(input, [file]);
      await Promise.resolve();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Could not reach your bside server');
  });
});
