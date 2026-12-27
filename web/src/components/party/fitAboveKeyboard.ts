/** A phone keyboard can shrink the visible area without changing the layout viewport. */
export function fitAboveKeyboard(panel: HTMLDivElement | null) {
  const viewport = window.visualViewport;
  if (!panel || !viewport) return;
  const update = () => {
    if (viewport.scale !== 1) return;
    // In landscape the pinned header could take up the entire visible area.
    panel.toggleAttribute('data-compact', viewport.height < 300);
    const page = document.documentElement.clientHeight;
    panel.toggleAttribute('data-keyboard', viewport.height < page - 120);
    panel.style.setProperty('--guest-top', `${viewport.offsetTop}px`);
    panel.style.setProperty('--guest-height', `${viewport.height}px`);
  };
  update();
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
  };
}
