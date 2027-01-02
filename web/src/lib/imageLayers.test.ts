import { describe, expect, it } from 'vitest';
import {
  frontLayer,
  initLayers,
  markFailed,
  markReady,
  settle,
  showSource,
  type LayerState,
} from './imageLayers';

const srcs = (state: LayerState) => state.layers.map((l) => `${l.src ?? 'fallback'}${l.ready ? '' : '?'}`);

describe('image layers', () => {
  it('goes back to the picture on screen without a new layer', () => {
    let state = initLayers('/a.jpg', true);
    state = showSource(state, '/b.jpg', false);
    state = showSource(state, '/a.jpg', false);
    expect(srcs(state)).toEqual(['/a.jpg']);
    expect(state.target).toBe('/a.jpg');
  });

  it('clears fade when settling layer 0 or a stacked layer while keeping eager stable', () => {
    // First layer not yet ready on mount: eager is false, fade starts true and clears on settle.
    let state = initLayers('/a.jpg', false);
    expect(state.layers[0]).toMatchObject({ id: 0, ready: false, fade: true, eager: false });
    expect(settle(state, 0)).toBe(state); // cannot settle while unready

    state = markReady(state, 0);
    const settledFirst = settle(state, 0);
    expect(settledFirst.layers).toEqual([
      { id: 0, src: '/a.jpg', ready: true, fade: false, eager: false },
    ]);
    // Settling again is a no-op returning the same state reference.
    expect(settle(settledFirst, 0)).toBe(settledFirst);

    // Stacked crossfade layer drops the old bottom layer and clears fade without flipping eager.
    let stacked = showSource(settledFirst, '/b.jpg', false);
    stacked = markReady(stacked, stacked.layers[1].id);
    const settledTop = settle(stacked, stacked.layers[1].id);
    expect(settledTop.layers).toEqual([
      { id: 1, src: '/b.jpg', ready: true, fade: false, eager: false },
    ]);

    // Preloaded first layer starts eager and already settled.
    const preloaded = initLayers('/ready.jpg', true);
    expect(preloaded.layers[0]).toMatchObject({ ready: true, fade: false, eager: true });
    expect(settle(preloaded, 0)).toBe(preloaded);
  });

  it('never leaves the box empty once something was shown (random operation sequences)', () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    const sources = ['/a.jpg', '/b.jpg', '/c.jpg', null];

    for (let run = 0; run < 200; run += 1) {
      let state = initLayers('/a.jpg', rand(2) === 0);
      let shown = frontLayer(state) !== undefined;
      for (let step = 0; step < 40; step += 1) {
        const layer = state.layers[rand(state.layers.length)];
        switch (rand(4)) {
          case 0:
            state = showSource(state, sources[rand(sources.length)], rand(3) === 0);
            break;
          case 1:
            state = markReady(state, layer.id);
            break;
          case 2:
            state = markFailed(state, layer.id);
            break;
          default:
            state = settle(state, layer.id);
        }
        shown ||= frontLayer(state) !== undefined;
        if (shown) expect(frontLayer(state), `run ${run} step ${step}`).toBeDefined();
        // At most one layer is waiting to load, and it's the top one.
        const pending = state.layers.filter((l) => !l.ready);
        expect(pending.length).toBeLessThanOrEqual(1);
        if (pending.length) expect(state.layers[state.layers.length - 1]).toBe(pending[0]);
      }
    }
  });
});
