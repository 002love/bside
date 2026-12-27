// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { LinksSettings } from '@/components/settings/LinksSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Jam in Links', () => {
  it.each([
    ['default', null, 'https://shared.example', undefined, 'shared.example'],
    ['custom', 'https://mine.example', 'https://shared.example', undefined, 'mine.example'],
    ['demo', null, null, 'http://127.0.0.1:8000', '127.0.0.1:8000'],
    ['missing', null, null, undefined, null],
  ])('shows the %s relay without a route picker', async (_, relay, shared, demo, address) => {
    const container = document.createElement('div');
    const root = createRoot(container);
    vi.stubGlobal('fetch', async () =>
      Response.json({
        settings: { relay_url: relay, public_base_url: 'https://direct.example' },
        default_relay_url: shared,
        demo_jam_relay_url: demo,
      }),
    );
    try {
      await act(async () => {
        root.render(<LinksSettings party={null} onOpenParty={vi.fn()} onOpenCards={vi.fn()} />);
      });
      const [party, jam, cards] = container.querySelectorAll('section');
      expect(party.querySelector('button')?.textContent).toBe('Choose in Party queue');
      expect(cards.querySelector('button')?.textContent).toBe('Choose in Cards');
      expect(jam.querySelector('h3')?.textContent).toBe('Jam');
      expect(jam.querySelector('button')).toBeNull();
      expect(jam.textContent).toContain(address ? 'Always uses a relay' : 'Relay required');
      expect([...jam.querySelectorAll('li')].map((stop) => stop.textContent)).toEqual([
        'Listeners',
        'Relay' + (address ?? 'No address yet'),
        'Your bside',
      ]);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
