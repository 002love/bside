/**
 * How bside gets onto the home screen of this device: the browser offers it (`button`), an iPhone
 * has it behind Share, other browsers in their menu. `shortcut` is a browser that only installs
 * from an https address and otherwise makes a bookmark. `null`: not a phone, or already done.
 */
export type HomeScreenWay = 'button' | 'share' | 'menu' | 'shortcut' | null;

export interface Device {
  /** Opened from the home screen, without the browser around it. */
  isApp: boolean;
  /** Used with a finger: a phone or a tablet. */
  isTouch: boolean;
  isApple: boolean;
  isSecure: boolean;
}

export function homeScreenWay(device: Device, isOffered: boolean): HomeScreenWay {
  if (device.isApp || !device.isTouch) return null;
  if (isOffered) return 'button';
  if (device.isApple) return 'share';
  return device.isSecure ? 'menu' : 'shortcut';
}

export function thisDevice(): Device {
  const { userAgent, maxTouchPoints } = navigator;
  const is = (query: string) => window.matchMedia?.(query).matches ?? false;
  return {
    isApp:
      is('(display-mode: standalone)') ||
      ('standalone' in navigator && navigator.standalone === true),
    isTouch: is('(pointer: coarse)'),
    // An iPad says it is a Mac, but Macs have no touch screen.
    isApple:
      /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1),
    isSecure: window.isSecureContext,
  };
}

/** What Chrome hands out while bside can be installed. It works once. */
interface InstallOffer extends Event {
  prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let offer: InstallOffer | null = null;
const listeners = new Set<() => void>();

function setOffer(next: InstallOffer | null) {
  offer = next;
  listeners.forEach((listener) => listener());
}

/**
 * Chrome makes its offer once, soon after the page has loaded, so this listens from the start. It
 * also keeps Chrome from putting its own banner over the page: the button is in the settings.
 */
export function keepInstallOffer(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    setOffer(event as InstallOffer);
  });
}

export function hasInstallOffer(): boolean {
  return offer !== null;
}

export function onInstallOffer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the question of the browser. Resolves `true` once the person said yes. */
export async function install(): Promise<boolean> {
  const current = offer;
  if (!current) return false;
  try {
    return (await current.prompt()).outcome === 'accepted';
  } catch {
    return false;
  } finally {
    // After a no, Chrome may already have made the next one.
    if (offer === current) setOffer(null);
  }
}
