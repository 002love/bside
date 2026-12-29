import { useSyncExternalStore } from 'react';
import { tellTrouble } from '@/components/library/edit/notice';

declare global {
  interface Window {
    __bsideWindow?: 'main' | 'mini';
    __bsideWayland?: boolean;
    __TAURI_INTERNALS__?: { invoke: (key: string, args?: object) => Promise<void> };
  }
}

export const presets = {
  sleeve: { name: 'Sleeve', width: 400, height: 144 },
  vinyl: { name: 'Vinyl', width: 280, height: 280 },
  compact: { name: 'Compact', width: 340, height: 76 },
  cover: { name: 'Cover', width: 280, height: 280 },
  lyrics: { name: 'Lyrics', width: 360, height: 280 },
};
export type Preset = keyof typeof presets;
export const presetKeys = Object.keys(presets) as Preset[];
export const canOpenMini = () => typeof window !== 'undefined' && window.__bsideWindow === 'main';
export const isMini = () => typeof window !== 'undefined' && window.__bsideWindow === 'mini';

export function openMini() {
  void window.__TAURI_INTERNALS__
    ?.invoke('open_mini')
    .catch(() => tellTrouble('Could not open the mini player.'));
}

export function miniAction(action: 'main' | 'close' | 'drag') {
  void window.__TAURI_INTERNALS__
    ?.invoke('mini_action', { action })
    .catch(() => tellTrouble('Could not change the mini player window.'));
}

interface Choice {
  preset: Preset;
  keepMain: boolean;
  pinned: boolean;
  sizes: Partial<Record<Preset, number>>;
}

const KEY = 'bside:mini';
const defaults: Choice = { preset: 'sleeve', keepMain: false, pinned: true, sizes: {} };
export const scales = [1, 1.25, 1.5, 1.75, 2];

export function readMiniChoice(): Choice {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!saved) return defaults;
    const sizes: Choice['sizes'] = {};
    for (const key of presetKeys) {
      if (scales.includes(saved.sizes?.[key])) sizes[key] = saved.sizes[key];
    }
    return {
      preset: presetKeys.includes(saved.preset) ? saved.preset : 'sleeve',
      keepMain: saved.keepMain === true,
      pinned: saved.pinned !== false,
      sizes,
    };
  } catch {
    return defaults;
  }
}

// The two webviews have the same origin. Changes in Look reach an open player too.
let choice = readMiniChoice();
const listeners = new Set<() => void>();
function notify() {
  listeners.forEach((listener) => listener());
}
function changed(event: StorageEvent) {
  if (event.key === KEY || event.key === null) {
    choice = readMiniChoice();
    notify();
  }
}
function subscribe(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener('storage', changed);
    choice = readMiniChoice();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener('storage', changed);
  };
}
export function useMiniChoice() {
  return useSyncExternalStore(subscribe, () => choice);
}
export function chooseMini(update: Partial<Choice>) {
  choice = { ...choice, ...update };
  try {
    localStorage.setItem(KEY, JSON.stringify(choice));
  } catch {
    // The choice can still be used in this window.
  }
  notify();
}
