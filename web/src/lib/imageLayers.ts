/**
 * State for an image that crossfades when its source changes (see `CrossfadeImage`).
 *
 * The image is a stack of layers. The bottom layers are what's on screen; the top
 * layer may still be loading, and stays invisible until it's loaded and decoded.
 * Only then does it fade in over the old picture, and only after that fade has
 * finished are the layers under it dropped. So once something is painted, there's
 * never a frame where the box is empty.
 */

export interface ImageLayer {
  id: number;
  /** Image URL, or `null` for the fallback art (no image, or it failed to load). */
  src: string | null;
  /** Loaded and decoded, so it may be shown. */
  ready: boolean;
  /** Fade in once ready. Cleared when settled so `.animate-cover-in` is not left attached. */
  fade: boolean;
  /** True only for a first layer that was ready on mount; keeps `loading`/`decoding` stable after settle. */
  eager: boolean;
}

export interface LayerState {
  /** The source the caller asked for most recently. */
  target: string | null;
  layers: ImageLayer[];
  nextId: number;
}

export function initLayers(src: string | null, ready: boolean): LayerState {
  const isReady = src === null || ready;
  return {
    target: src,
    layers: [{ id: 0, src, ready: isReady, fade: !isReady, eager: isReady }],
    nextId: 1,
  };
}

/**
 * Switches to `src`. The current picture stays as it is; a new layer is added on
 * top and shown once it's ready (`ready` says it already is, e.g. preloaded).
 * A previous switch that hasn't finished loading is abandoned.
 */
export function showSource(state: LayerState, src: string | null, ready: boolean): LayerState {
  if (src === state.target) return state;

  const settled = state.layers.filter((layer) => layer.ready);
  const top = settled[settled.length - 1];
  if (top && top.src === src) {
    // Back to the picture that's already showing (e.g. A -> B -> A before B loaded).
    return { ...state, target: src, layers: settled };
  }

  return {
    target: src,
    layers: [
      ...settled,
      { id: state.nextId, src, ready: src === null || ready, fade: true, eager: false },
    ],
    nextId: state.nextId + 1,
  };
}

/** The layer's image has loaded and decoded: start showing it. */
export function markReady(state: LayerState, id: number): LayerState {
  const index = state.layers.findIndex((layer) => layer.id === id);
  if (index === -1 || state.layers[index].ready) return state;
  const layers = state.layers.slice();
  layers[index] = { ...layers[index], ready: true };
  return { ...state, layers };
}

/** The layer's image failed to load: show the fallback art in its place. */
export function markFailed(state: LayerState, id: number): LayerState {
  const index = state.layers.findIndex((layer) => layer.id === id);
  if (index === -1 || state.layers[index].src === null) return state;
  const layers = state.layers.slice();
  layers[index] = { id: state.nextId, src: null, ready: true, fade: true, eager: false };
  return { ...state, layers, nextId: state.nextId + 1 };
}

/** The layer has fully faded in: drop layers under it and clear its fade state. */
export function settle(state: LayerState, id: number): LayerState {
  const index = state.layers.findIndex((layer) => layer.id === id);
  if (index === -1) return state;
  const layer = state.layers[index];
  if (!layer.ready || (index === 0 && !layer.fade)) return state;
  const layers = state.layers.slice(index);
  if (layer.fade) layers[0] = { ...layer, fade: false };
  return { ...state, layers };
}

/** The topmost layer that's ready, i.e. the picture currently on screen (or fading in). */
export function frontLayer(state: LayerState): ImageLayer | undefined {
  for (let i = state.layers.length - 1; i >= 0; i -= 1) {
    if (state.layers[i].ready) return state.layers[i];
  }
  return undefined;
}
