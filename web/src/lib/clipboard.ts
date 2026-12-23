/**
 * Copies text, also where browsers have no clipboard for a page: over plain http, as when bside
 * is opened by its address on the home network. `near` has to be inside an open dialog, which
 * takes the focus back from anything outside.
 */
export async function copyText(text: string, near: HTMLElement = document.body): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;top:0;opacity:0;font-size:16px';
    const focused = document.activeElement;
    near.append(field);
    field.select();
    const copied = document.execCommand?.('copy') ?? false;
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    return copied;
  }
}
