/** Who can open an address: anyone, devices in the tailnet, on the same network, or only this one. */
export type Reach = 'internet' | 'tailnet' | 'network' | 'computer';

/** For addresses that not everyone can open, and for those that take some work outside of bside. */
export const WHO_CAN_OPEN: Record<Reach, string> = {
  internet: 'Your domain or tunnel has to lead to this bside.',
  tailnet: 'It only opens in your tailnet, unless Funnel is on.',
  network: 'It only opens on your network.',
  computer: 'It only opens on this computer.',
};

/** Endings of names that only a home or company network knows. */
const NETWORK_NAME = /\.(local|lan|home|internal|localdomain|intranet|corp|box|arpa|test)$/;

function reachOfIpv4(ip: string): Reach {
  const [a, b] = ip.split('.').map(Number);
  if (a === 127 || a === 0) return 'computer';
  if (a === 100 && b >= 64 && b < 128) return 'tailnet';
  if (a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)) return 'network';
  if (a === 169 && b === 254) return 'network';
  return 'internet';
}

function reachOfIpv6(ip: string): Reach {
  if (ip === '::1' || ip === '::') return 'computer';
  if (ip.startsWith('fd7a:115c:a1e0:')) return 'tailnet';
  return /^(f[cd]|fe[89ab])/.test(ip) ? 'network' : 'internet';
}

/** What the name in an address says about who can open it. A firewall may still be in the way. */
export function reachOf(address: string): Reach {
  if (!URL.canParse(address)) return 'computer';
  const host = new URL(address).hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) return reachOfIpv6(host.slice(1, -1));
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return reachOfIpv4(host);
  if (host === 'localhost' || host.endsWith('.localhost')) return 'computer';
  if (host.endsWith('.ts.net')) return 'tailnet';
  return !host.includes('.') || NETWORK_NAME.test(host) ? 'network' : 'internet';
}

/** An address as people read it. */
export function bareAddress(address: string): string {
  return address.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

/** What the server accepts as the address of this bside. */
export function isOwnAddress(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const { protocol, username, password, search, hash } = new URL(raw);
  return /^https?:$/.test(protocol) && !username && !password && !search && !hash;
}
