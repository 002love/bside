// Let bside's menus handle the event first. Only keep useful webview actions.
window.addEventListener('contextmenu', (event) => {
  const target = event.target;
  if (event.defaultPrevented || !(target instanceof Element)) return;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return;
  if (target instanceof HTMLInputElement &&
      ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(target.type)) return;

  const link = target.closest('a[href]');
  if (link && link.origin !== location.origin) return;

  // A selection elsewhere on the page shouldn't enable the menu over controls.
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(target, true)) {
    for (let i = 0; i < selection.rangeCount; i++) {
      for (const rect of selection.getRangeAt(i).getClientRects()) {
        if (event.clientX >= rect.left && event.clientX <= rect.right &&
            event.clientY >= rect.top && event.clientY <= rect.bottom) return;
      }
    }
  }
  event.preventDefault();
});
