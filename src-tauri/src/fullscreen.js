// Runs in every page of the window on macOS, before the page does. See fullscreen.rs.
(() => {
  /** What the page has in fullscreen. */
  let element = null;

  // macOS takes a fullscreen window back at every Escape that is left over. The page decides what
  // Escape does: it may only close a menu over the player. So this one has to be asked last.
  const keep = (event) => {
    window.removeEventListener('keydown', keep);
    if (element && event.key === 'Escape' && !event.isComposing) event.preventDefault();
  };

  const show = (next) => {
    if (element === next) return;
    element = next;
    if (element === null) window.removeEventListener('keydown', keep);
    document.dispatchEvent(new Event('fullscreenchange'));
  };
  // If it does not work out, the player is as large as the window, which is fine as well.
  const ask = (on) =>
    Promise.resolve(window.__TAURI_INTERNALS__?.invoke('page_fullscreen', { on })).catch((err) =>
      console.warn('The window did not change to or from fullscreen:', err),
    );

  const define = (target, name, descriptor) =>
    Object.defineProperty(target, name, { configurable: true, ...descriptor });
  define(Document.prototype, 'fullscreenEnabled', { get: () => true });
  define(Document.prototype, 'fullscreenElement', { get: () => element });
  define(Element.prototype, 'requestFullscreen', {
    value: async function requestFullscreen() {
      show(this);
      await ask(true);
    },
  });
  define(Document.prototype, 'exitFullscreen', {
    value: async function exitFullscreen() {
      show(null);
      await ask(false);
    },
  });
  // The window is on its way out of fullscreen, with the green button or a gesture for example.
  define(window, '__bsideLeftFullscreen', { value: () => show(null) });

  window.addEventListener(
    'keydown',
    (event) => {
      if (element === null || event.key !== 'Escape' || event.isComposing) return;
      window.removeEventListener('keydown', keep);
      window.addEventListener('keydown', keep);
    },
    true,
  );
})();
