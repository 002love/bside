export const REPO_URL = 'https://github.com/002love/bside';
export const SITE_URL = 'https://bside.dentry.rocks';
export const INSTALL_URL = `${REPO_URL}#install`;
/** The public demo, with the window that has a file for every system. */
export const DOWNLOAD_URL = `${SITE_URL}/#download`;
/** The page with all files of the newest release. */
export const LATEST_RELEASE_URL = `${REPO_URL}/releases/latest`;
/**
 * One-line desktop app installers (macOS/Linux shell and Windows PowerShell). The public demo
 * redirects these to the scripts in `scripts/` on GitHub.
 */
export const INSTALL_APP_SH_URL = `${SITE_URL}/install.sh`;
export const INSTALL_APP_PS1_URL = `${SITE_URL}/install.ps1`;
export const INSTALL_APP_UNIX_COMMAND = `curl -fsSL ${INSTALL_APP_SH_URL} | sh`;
export const INSTALL_APP_WINDOWS_COMMAND = `irm ${INSTALL_APP_PS1_URL} | iex`;
/** bside.bside in microsoft/winget-pkgs, found by its moniker. */
export const INSTALL_APP_WINGET_COMMAND = 'winget install bside';
