// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { LinksSettings } from '@/components/settings/LinksSettings';
import type { UseJamResult } from '@/hooks/useJam';
import type { JamState } from '@/types/jam';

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
      expect(cards.querySelector('button')?.textContent).toBe('Choose in Share');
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

  it('switches persisted Jam mode and reflects Spotify Jam in the link map', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const setPreferredProtocol = vi.fn(() => Promise.resolve(true));
    const jam = {
      state: {
        role: 'none',
        preferred_protocol: 'spotify',
        can_start: true,
        can_start_bside: false,
        can_start_spotify: true,
      } as JamState,
      setPreferredProtocol,
    } as unknown as UseJamResult;
    vi.stubGlobal('fetch', async () =>
      Response.json({
        settings: { relay_url: null, public_base_url: null },
        default_relay_url: null,
      }),
    );
    try {
      await act(async () => {
        root.render(
          <LinksSettings party={null} jam={jam} onOpenParty={vi.fn()} onOpenCards={vi.fn()} />,
        );
      });
      const [, jamLane] = container.querySelectorAll('section');
      expect(jamLane.textContent).toContain('Uses Spotify Jam');
      expect([...jamLane.querySelectorAll('li')].map((stop) => stop.textContent)).toEqual([
        'Listeners',
        'SpotifySpotify Jam',
        'Your bside',
      ]);
      const buttons = [...container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')];
      const bsideBtn = buttons.find((el) => el.textContent?.trim() === 'bside Jam')!;
      const spotifyBtn = buttons.find((el) => el.textContent?.trim() === 'Spotify Jam')!;
      expect(bsideBtn.disabled).toBe(true);
      expect(spotifyBtn.getAttribute('aria-checked')).toBe('true');
      expect(container.textContent).toContain('bside Jam needs a relay configured below.');
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
