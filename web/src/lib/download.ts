const RELEASES_API = 'https://api.github.com/repos/002love/bside/releases?per_page=10';

/** The installers people choose from, by the end of their file names (see release.yml). */
const FILE_ENDINGS = {
  windows: '-x86_64-windows-setup.exe',
  'mac-arm': '-aarch64-macos.dmg',
  'mac-intel': '-x86_64-macos.dmg',
  deb: '-x86_64-linux.deb',
  rpm: '-x86_64-linux.rpm',
  arch: '-x86_64-linux.pkg.tar.zst',
  appimage: '-x86_64-linux.AppImage',
} as const;

export type Installer = keyof typeof FILE_ENDINGS;
export type InstallerFile = { name: string; url: string };
export type InstallerFiles = Partial<Record<Installer, InstallerFile>>;

type Release = {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; browser_download_url: string }[];
};

/**
 * The newest file for every system. macOS can join a release later than the others, so each one
 * comes from the newest release that has it. A prerelease is one that is still being built.
 */
export function newestInstallers(releases: readonly Release[]): InstallerFiles {
  const assets = releases
    .filter((release) => !release.draft && !release.prerelease)
    .sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }))
    .flatMap((release) => release.assets);
  const files: InstallerFiles = {};
  for (const [installer, ending] of Object.entries(FILE_ENDINGS) as [Installer, string][]) {
    const asset = assets.find(({ name }) => name.endsWith(ending));
    if (asset) files[installer] = { name: asset.name, url: asset.browser_download_url };
  }
  return files;
}

let request: Promise<InstallerFiles> | null = null;

/** Asks GitHub, once per visit. After a failure the next call tries again. */
export function fetchInstallers(): Promise<InstallerFiles> {
  request ??= fetch(RELEASES_API)
    .then(async (response) => {
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      return newestInstallers((await response.json()) as Release[]);
    })
    .catch((error: unknown) => {
      request = null;
      throw error;
    });
  return request;
}

export type System = 'windows' | 'mac' | 'linux' | 'phone';

/** What the visitor is on. `null` for anything bside has no installer for. */
export function detectSystem({ userAgent, maxTouchPoints }: Navigator = navigator): System | null {
  if (/android|iphone|ipad|ipod/i.test(userAgent)) return 'phone';
  // An iPad says it is a Mac, but no Mac has a touchscreen.
  if (/macintosh/i.test(userAgent)) return maxTouchPoints > 1 ? 'phone' : 'mac';
  if (/windows/i.test(userAgent)) return 'windows';
  if (/linux/i.test(userAgent)) return 'linux';
  return null;
}

type UserAgentData = {
  getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>;
};

/** Whether this is an Intel Mac. Safari and Firefox don't tell, and then the answer is no. */
export async function isIntelMac(): Promise<boolean> {
  const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  try {
    return (await data?.getHighEntropyValues?.(['architecture']))?.architecture === 'x86';
  } catch {
    return false;
  }
}

const DOWNLOAD_HASH = '#download';

/** A link to the demo that opens with the download window. */
export function downloadLink(): string {
  return `${window.location.origin}/${DOWNLOAD_HASH}`;
}

export function isDownloadLink(): boolean {
  return window.location.hash === DOWNLOAD_HASH;
}
