// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DjCoverArt } from '@/components/DjCoverArt';
import { LikedCoverArt, LIKED_HEART_PATH } from '@/components/LikedCoverArt';
import { PlaylistCover } from '@/components/PlaylistCover';
import { ThingArt } from '@/components/library/ThingArt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.softwareRenderer;
  await act(async () => root.unmount());
  host.remove();
});

const render = (node: React.ReactNode) => act(async () => root.render(node));

describe('DjCoverArt', () => {
  it('renders dual bside wave rings, toggles speaking distortion, and keeps gradient IDs unique', async () => {
    // Use software-renderer mode so speaking applies its distorted wave path deterministically without waiting on rAF.
    document.documentElement.dataset.softwareRenderer = '1';
    await render(
      <>
        <DjCoverArt />
        <DjCoverArt speaking />
        <DjCoverArt simplified speaking />
      </>,
    );
    const svgs = [...host.querySelectorAll('svg.dj-orb')];
    expect(svgs).toHaveLength(3);
    expect(svgs[0].getAttribute('data-speaking')).toBeNull();
    expect(svgs[1].getAttribute('data-speaking')).toBe('true');
    expect(svgs[2].getAttribute('data-speaking')).toBe('true');

    const idleFront = svgs[0].querySelector('.dj-wave-front')?.getAttribute('d');
    const speakingFront = svgs[1].querySelector('.dj-wave-front')?.getAttribute('d');
    expect(idleFront).toBeTruthy();
    expect(speakingFront).toBeTruthy();
    expect(speakingFront).not.toBe(idleFront);

    // Simplified uses a heavier stroke for crisp legibility at small sizes.
    expect(Number(svgs[2].querySelector('.dj-wave-front')?.getAttribute('stroke-width'))).toBeGreaterThan(
      Number(svgs[1].querySelector('.dj-wave-front')?.getAttribute('stroke-width')),
    );

    const gradientIds = [...host.querySelectorAll('linearGradient, radialGradient')].map(
      (node) => node.id,
    );
    expect(new Set(gradientIds).size).toBe(gradientIds.length);
  });

  it('omits background plate and glow when frameless is true', async () => {
    await render(<DjCoverArt simplified frameless />);
    const svg = host.querySelector('svg.dj-orb')!;
    expect(svg.querySelector('rect')).toBeNull();
    expect(svg.querySelector('circle')).toBeNull();
    expect(svg.querySelectorAll('path')).toHaveLength(2);
  });
});

describe('LikedCoverArt', () => {
  it('renders bside prism gradient and heart with unique IDs', async () => {
    await render(
      <>
        <LikedCoverArt />
        <LikedCoverArt simplified />
      </>,
    );
    const svgs = [...host.querySelectorAll('svg')];
    expect(svgs).toHaveLength(2);
    for (const svg of svgs) {
      const stops = [...svg.querySelectorAll('linearGradient stop')].map((s) =>
        s.getAttribute('stop-color'),
      );
      expect(stops[0]).toBe('#4e32c8');
      expect(stops.at(-1)).toBe('#b8f2e6');
      expect(svg.querySelector('path')?.getAttribute('d')).toBe(LIKED_HEART_PATH);
    }
    const ids = [...host.querySelectorAll('linearGradient')].map((g) => g.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe('ThingArt and PlaylistCover integration', () => {
  it('renders Liked Songs and animated DJ covers through shared cover components', async () => {
    await render(
      <>
        <ThingArt kind="liked" className="h-10 w-10" />
        <ThingArt kind="dj" speaking className="h-10 w-10" />
        <PlaylistCover name="Liked Songs" contextType="liked_songs" size="md" />
        <PlaylistCover name="DJ" contextType="dj" speaking size="md" />
      </>,
    );
    expect(host.querySelectorAll('svg.dj-orb[data-speaking="true"]')).toHaveLength(2);
    expect(host.querySelectorAll(`path[d="${LIKED_HEART_PATH}"]`)).toHaveLength(2);
  });
});
