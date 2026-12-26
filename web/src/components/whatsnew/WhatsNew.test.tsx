// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseNote } from '@/types/updates';
import { WhatsNew, type WhatsNewProps } from './WhatsNew';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RELEASES: ReleaseNote[] = [
  {
    version: '0.38.0',
    name: 'bside v0.38.0',
    published_at: '2026-12-26T01:44:55Z',
    url: 'https://github.com/002love/bside/releases/tag/v0.38.0',
    body: `## Talk to the DJ

![A talk with the DJ](https://github.com/user-attachments/assets/f5db2f80-7f85-46a8-8405-a01d04c1da26)

Spotify's DJ has a page of its own now.

## Fixed

- Liked Songs stay in sync.

## What's Changed
* feat: dj`,
  },
  {
    version: '0.37.0',
    name: 'bside v0.37.0',
    published_at: '2026-12-20T00:00:00Z',
    url: 'https://github.com/002love/bside/releases/tag/v0.37.0',
    body: `## Keep what you like

Save albums and follow artists.`,
  },
  {
    version: '0.29.3',
    name: 'bside v0.29.3',
    published_at: '2026-10-01T00:00:00Z',
    url: 'https://github.com/002love/bside/releases/tag/v0.29.3',
    body: `## Big flashes on the right beat

| | v0.29.2 | Now |
|---|---|---|
| Right on beat | 17% | 84% |

**Good to know:**

- **Calm** has no flashes.`,
  },
  {
    version: '0.28.1',
    name: 'bside v0.28.1',
    published_at: '2026-09-01T00:00:00Z',
    url: 'https://github.com/002love/bside/releases/tag/v0.28.1',
    body: `## What's Changed
* perf: optimize scroll`,
  },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  if (!HTMLElement.prototype.scrollTo) {
    HTMLElement.prototype.scrollTo = () => {};
  }
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

async function render(overrides: Partial<WhatsNewProps> = {}) {
  const props: WhatsNewProps = {
    open: true,
    onOpenChange: vi.fn(),
    version: '0.38.0',
    updatedFrom: '0.37.0',
    currentVersion: '0.38.0',
    releases: RELEASES,
    loading: false,
    failed: false,
    onRetry: vi.fn(),
    ...overrides,
  };
  await act(async () => root.render(<WhatsNew {...props} />));
  return props;
}

describe('WhatsNew', () => {
  it('renders the release title, update subtitle, pictures, and Other versions', async () => {
    await render();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('New in 0.38.0');
    expect(dialog?.textContent).toContain('You had 0.37.0 before.');
    expect(dialog?.textContent).toContain('Talk to the DJ');
    expect(dialog?.textContent).not.toContain("What's Changed");

    const img = dialog?.querySelector('img');
    expect(img?.getAttribute('alt')).toBe('A talk with the DJ');
    expect(dialog?.textContent).toContain('Other versions');
    expect(dialog?.textContent).toContain('All versions on GitHub');
  });

  it('switches to another version in place and renders tables and bold subheadings', async () => {
    await render();
    const buttons = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')];
    const row = buttons.find((b) => b.textContent?.includes('0.29.3'));
    expect(row).toBeDefined();

    await act(async () => row!.click());
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('New in 0.29.3');
    expect(dialog?.textContent).not.toContain('You had 0.37.0 before.');
    expect(dialog?.querySelector('table')?.textContent).toContain('84%');
    expect(dialog?.textContent).toContain('Good to know:');
  });

  it('shows the empty message for a release with only a PR list', async () => {
    await render({ version: '0.28.1', updatedFrom: null });
    expect(document.body.textContent).toContain('Nobody wrote anything down for this one.');
  });

  it('shows the GitHub failure state with Try again and link', async () => {
    const props = await render({ releases: [], failed: true });
    expect(document.body.textContent).toContain(
      'GitHub isn’t answering, so there is nothing to read yet.',
    );
    const retry = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === 'Try again',
    );
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('Read them on GitHub');
  });
});
