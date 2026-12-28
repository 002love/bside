// The desktop webviews don't all provide middle-button scrolling. Keep the gesture in the
// window so it also works when connected to another bside, without changing browser controls.
(() => {
  const scrollable = (el, overflow) =>
    overflow === 'auto' ||
    overflow === 'scroll' ||
    (el === document.scrollingElement && overflow === 'visible');

  // Pixels per second. Leave a small area around the press where a shaky hand stays still.
  function speed(distance) {
    const beyond = Math.max(0, Math.abs(distance) - 8);
    return Math.sign(distance) * Math.min(3000, beyond * 8 + beyond * beyond * 0.04);
  }

  function start(press) {
    if (press.button !== 1 || press.defaultPrevented) return;
    const target = press.target;
    // Keep opening links and pasting the primary selection on Linux.
    if (!(target instanceof Element)) return;
    if (target.closest('a[href], input, textarea, select, [contenteditable], [role="slider"]')) return;

    // A horizontal shelf can sit inside a vertical page. Keep both targets for the whole drag,
    // even when a virtual list removes the row under the mouse.
    let x, y;
    for (let el = target; el && (!x || !y); el = el.parentElement) {
      const style = getComputedStyle(el);
      if (!x && scrollable(el, style.overflowX) && el.scrollWidth > el.clientWidth) x = el;
      if (!y && scrollable(el, style.overflowY) && el.scrollHeight > el.clientHeight) y = el;
    }
    if (!x && !y) return;
    press.preventDefault(); // WebView2 would also start its own autoscroll.

    const marker = document.createElement('div');
    marker.setAttribute('aria-hidden', 'true');
    marker.style.cssText = `
      position: fixed; inset: 0; z-index: 2147483647;
      cursor: ${x && y ? 'move' : x ? 'ew-resize' : 'ns-resize'};
      background: radial-gradient(circle at ${press.clientX}px ${press.clientY}px,
        white 2px, #18181bdd 3px 11px, #ffffffaa 12px, transparent 13px);
    `;
    (document.fullscreenElement || document.body).append(marker);

    const listeners = new AbortController();
    const { signal } = listeners;
    const options = { capture: true, signal };
    let frame;
    let last = performance.now();
    let vx = 0;
    let vy = 0;
    let dx = 0;
    let dy = 0;

    function stop() {
      listeners.abort();
      cancelAnimationFrame(frame);
      marker.remove();
    }

    function scroll(now) {
      if ((x && !x.isConnected) || (y && !y.isConnected)) return stop();
      const elapsed = Math.min(50, Math.max(0, now - last)) / 1000;
      last = now;
      // WebKit can round scroll offsets to whole pixels. Carry the fraction to the next frame.
      dx += vx * elapsed;
      dy += vy * elapsed;
      if (x && Math.abs(dx) >= 1) x.scrollLeft += Math.trunc(dx);
      if (y && Math.abs(dy) >= 1) y.scrollTop += Math.trunc(dy);
      dx %= 1;
      dy %= 1;
      frame = requestAnimationFrame(scroll);
    }

    function move(event) {
      // WKWebView can report the middle drag in button alone.
      if (!(event.buttons & 4) && event.button !== 1) return stop();
      vx = speed(event.clientX - press.clientX);
      vy = speed(event.clientY - press.clientY);
    }

    function escape(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    }

    window.addEventListener('mousemove', move, options);
    window.addEventListener('mouseup', stop, options);
    window.addEventListener('pointercancel', stop, options);
    window.addEventListener('keydown', escape, options);
    window.addEventListener('blur', stop, { signal });
    window.addEventListener('pagehide', stop, options);
    document.addEventListener('visibilitychange', stop, options);
    document.addEventListener('mouseleave', stop, { signal });
    frame = requestAnimationFrame(scroll);
  }

  window.addEventListener('mousedown', start, true);
})();
