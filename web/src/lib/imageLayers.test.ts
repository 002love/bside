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
const idOf = (state: LayerState, src: string | null) => state.layers.find((l) => l.src === src)!.id;

describe('image layers', () => {
  it('starts with the image shown at once when it is already decoded', () => {
    const state = initLayers('/a.jpg', true);
    expect(state.layers).toEqual([{ id: 0, src: '/a.jpg', ready: true, fade: false }]);
    expect(frontLayer(state)?.src).toBe('/a.jpg');
  });

  it('fades a first image in once it is ready', () => {
    let state = initLayers('/a.jpg', false);
    expect(state.layers[0]).toMatchObject({ ready: false, fade: true });
    expect(frontLayer(state)).toBeUndefined();
    state = markReady(state, 0);
    expect(frontLayer(state)?.src).toBe('/a.jpg');
  });

  it('shows the fallback right away when there is no image', () => {
    expect(initLayers(null, false).layers).toEqual([
      { id: 0, src: null, ready: true, fade: false },
    ]);
  });

  it('keeps the old image until the new one is ready and has faded in', () => {
    let state = initLayers('/a.jpg', true);
    state = showSource(state, '/b.jpg', false);
    expect(srcs(state)).toEqual(['/a.jpg', '/b.jpg?']);
    expect(frontLayer(state)?.src).toBe('/a.jpg');

    // Fading in: both layers on screen, the new one on top.
    state = markReady(state, idOf(state, '/b.jpg'));
    expect(srcs(state)).toEqual(['/a.jpg', '/b.jpg']);
    expect(frontLayer(state)?.src).toBe('/b.jpg');

    state = settle(state, idOf(state, '/b.jpg'));
    expect(srcs(state)).toEqual(['/b.jpg']);
  });

  it('crossfades straight away to an image that is already decoded', () => {
    let state = initLayers('/a.jpg', true);
    state = showSource(state, '/b.jpg', true);
    expect(srcs(state)).toEqual(['/a.jpg', '/b.jpg']);
    expect(state.layers[1].fade).toBe(true);
  });

  it('abandons a switch that is still loading when the source changes again', () => {
    let state = initLayers('/a.jpg', true);
    state = showSource(state, '/b.jpg', false);
    state = showSource(state, '/c.jpg', false);
    expect(srcs(state)).toEqual(['/a.jpg', '/c.jpg?']);
  });

  it('goes back to the picture on screen without a new layer', () => {
    let state = initLayers('/a.jpg', true);
    state = showSource(state, '/b.jpg', false);
    state = showSource(state, '/a.jpg', false);
    expect(srcs(state)).toEqual(['/a.jpg']);
    expect(state.target).toBe('/a.jpg');
  });

  it('ignores a repeated source', () => {
    const state = initLayers('/a.jpg', true);
    expect(showSource(state, '/a.jpg', true)).toBe(state);
  });

  it('replaces an image that fails to load with the fallback', () => {
    let state = initLayers('/a.jpg', true);
    state = showSource(state, '/broken.jpg', false);
    state = markFailed(state, idOf(state, '/broken.jpg'));
    expect(srcs(state)).toEqual(['/a.jpg', 'fallback']);
    expect(state.layers[1].fade).toBe(true);
  });

  it('does not settle a layer that is not ready, or drop anything for the bottom layer', () => {
    let state = initLayers('/a.jpg', true);
    state = showSource(state, '/b.jpg', false);
    expect(settle(state, idOf(state, '/b.jpg'))).toBe(state);
    expect(settle(state, idOf(state, '/a.jpg'))).toBe(state);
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
