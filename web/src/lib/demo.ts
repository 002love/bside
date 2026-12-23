const SEEN_KEY = 'bside:demo-welcome-seen';

/** Whether this browser has already been told what the demo is. */
export function hasSeenDemoWelcome(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === 'true';
  } catch {
    return false;
  }
}

export function rememberDemoWelcome(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, 'true');
  } catch {
    // Private mode or a restricted webview: the welcome screen comes back next time.
  }
}
