/** A website could lay a button of ours under something else that people click. */
export function isFramed(): boolean {
  return window.top !== window.self;
}
