# Installing, updating and uninstalling

Only want to look around? <https://bside.dentry.rocks> runs in your browser, with made-up friends. `bside demo` does the same on your own computer: see [the demo](#the-demo).

## Desktop app

The `bside.dentry.rocks` addresses in the commands below only redirect to the scripts in [`scripts/`](../scripts). If that server cannot be reached, take a script from GitHub directly: put `https://raw.githubusercontent.com/002love/bside/main/scripts/` in front of `install-app.sh` or `install-app.ps1` (desktop app), `install.sh` or `install.ps1` (CLI).

### macOS and Linux

```bash
curl -fsSL https://bside.dentry.rocks/install.sh | sh
```

Downloads the latest desktop release for your system, verifies its SHA-256 checksum, and installs it:
- **macOS**: copies `bside.app` into `/Applications` (or `~/Applications` if `/Applications` is not writable) and opens it. Because it is downloaded with `curl` instead of a browser, macOS does not quarantine the app.
- **Linux** (`x86_64`): detects `apt` (`.deb`), `dnf`/`zypper` (`.rpm`), `pacman` (Arch package), or falls back to `.AppImage` in `~/.local/bin` with a desktop entry. Set `BSIDE_LINUX_FORMAT=deb|rpm|arch|appimage` to override.

Set `BSIDE_VERSION=v0.53.1` to pin a version or `BSIDE_NO_OPEN=1` to skip launching bside after install on macOS.

### Windows

```powershell
winget install bside
```

Installs the app from the Windows Package Manager (`bside.bside`) for your user. Then open it from the Start menu. A new release reaches winget after Microsoft has checked it, so it can be a little behind; the app [updates itself](#updating).

Without winget, or to get the newest release right away, run this in PowerShell:

```powershell
irm https://bside.dentry.rocks/install.ps1 | iex
```

It downloads the latest Windows installer, verifies its SHA-256 checksum, clears Mark-of-the-Web, installs bside silently for your user, and launches it. Set `$env:BSIDE_VERSION` to pin a version or `$env:BSIDE_NO_OPEN = '1'` to skip launching it. Note: if Windows 11 **Smart App Control** is enabled, it can still block unsigned `.exe` installers until code signing is enabled ([Code signing policy](code-signing.md)).

### Direct installer downloads

Installers are attached to every [GitHub Release](https://github.com/002love/bside/releases): `.dmg` for macOS (Apple Silicon and Intel), `.msi` and `-setup.exe` for Windows, and `.deb`, `.rpm`, `.pkg.tar.zst` (Arch), `.AppImage` and `-linux-desktop.tar.gz` for Linux x86_64.

- **Windows**: the files are not signed yet, so Windows warns about browser downloads. If the browser holds the download back, choose **Keep**. If a blue window says *"Windows protected your PC"*, press **More info**, then **Run anyway**. Why that is so, and how to check a file: [Code signing policy](code-signing.md).
- **macOS**: if you download the `.dmg` in a browser instead of using the `curl` installer above, drag `bside.app` into `/Applications`. Releases are ad-hoc signed rather than Apple-notarized, so Gatekeeper quarantines browser-downloaded `.dmg` files and reports *"bside is damaged and can't be opened"*. Clear the quarantine attribute once after copying:
  ```bash
  xattr -cr /Applications/bside.app
  ```
- **Arch Linux**: the `curl` installer above installs `bside-x86_64-linux.pkg.tar.zst` via `pacman`, or you can do it by hand:
  ```bash
  curl -LO https://github.com/002love/bside/releases/latest/download/bside-x86_64-linux.pkg.tar.zst
  sudo pacman -U bside-x86_64-linux.pkg.tar.zst
  ```
  It is called `bside-bin` and is not in the AUR yet, so `yay -Syu` does not update it. The app [does that itself](#updating).
- **Other Linux systems**: use the `.AppImage`. Like the other files for Linux, it runs on Ubuntu 22.04, Debian 12 and newer, and it needs the PipeWire client library (`libpipewire-0.3`), which most desktops already have. Without FUSE 2, start it with `--appimage-extract-and-run`. The `-linux-desktop.tar.gz` archive has only the program. It draws with the WebKitGTK of your system and needs `webkit2gtk-4.1` and OpenSSL 3, the PipeWire client library, plus `libayatana-appindicator` for the tray icon.
- **Linux and the graphics card**: the app draws with the graphics card, except with NVIDIA's own driver, where that can crash the window. There the processor draws everything and the player is slow. If yours works with the card, start bside with `WEBKIT_DISABLE_DMABUF_RENDERER=0`. If the window stays empty or crashes with another card, `WEBKIT_DISABLE_DMABUF_RENDERER=1` keeps the card out of it. The window follows the refresh rate of the screen it is on, and on Wayland it stops drawing while nobody can see it.
- **Fullscreen on Linux**: in the `.AppImage`, and wherever WebKitGTK is older than 2.52, the fullscreen player fills the window and not the screen, because real fullscreen crashes WebKitGTK 2.50. Make the window itself fullscreen to get the rest.

## CLI

### macOS and Linux

```bash
curl -fsSL https://bside.dentry.rocks/cli.sh | sh
```

Downloads the latest CLI release for your platform (x86_64 or arm64), verifies its SHA-256 checksum, and installs `bside` to `~/.local/bin`. Set `BSIDE_VERSION=v0.53.1` to pin a version or `BSIDE_INSTALL_DIR` to change the destination.

On Linux it needs glibc 2.35 and OpenSSL 3, so Ubuntu 22.04, Debian 12, Raspberry Pi OS 12 or newer. On anything older, or on Alpine, use [Docker](docker.md).

### Windows (PowerShell)

```powershell
irm https://bside.dentry.rocks/cli.ps1 | iex
```

Installs `bside.exe` to `%LOCALAPPDATA%\bside\bin` and adds it to your user `PATH`. The same environment variables apply.

## Docker image

`ghcr.io/002love/bside` is published for `linux/amd64` and `linux/arm64`. See [Docker](docker.md).

## Build from source

Requires Rust 1.88+ and Node.js 22.

```bash
git clone https://github.com/002love/bside.git
cd bside
(cd web && npm ci && npm run build)   # the dashboard is embedded into the binary at compile time
cargo build --release                  # binary at target/release/bside
```

## First start

You need a Spotify Premium account.

```bash
# 1. Sign in once in your browser (credentials are cached locally)
bside login

# 2. See who is sharing activity right now
bside friends

# 3. Log continuously in the background (starts automatically when you log in)
bside service install

# 4. Open the dashboard at http://127.0.0.1:8787 (the service is already logging)
bside ui --no-log
```

You can also run `bside ui` and click **Continue with Spotify** on the start screen. It runs the same OAuth flow.

**Headless server or VPS**: `bside login --no-browser` prints the authorization URL instead of opening a browser. The OAuth callback goes to `127.0.0.1:8898` on the machine running bside, so open the URL on your own computer while an SSH tunnel is up: `ssh -L 8898:127.0.0.1:8898 you@server`. The same works for the dashboard (`-L 8787:127.0.0.1:8787`). On Linux, run `loginctl enable-linger $USER` so the systemd user service keeps running after you log out.

## The demo

No Spotify account needed. `bside demo` serves the full dashboard on <http://127.0.0.1:8787> with a made-up friend circle listening to real albums, a simulated live feed, a working player and Listen Along. Cover art and artist photos are downloaded on first run and cached; offline, the demo falls back to generated artwork.

```bash
bside demo

# or without installing anything
docker run --rm -p 8787:8787 ghcr.io/002love/bside demo --host 0.0.0.0 --no-open
```

Pass `--seed <N>` to get a different dataset. The same seed always produces the same data.

## Updating

bside looks for a new version when it starts, then every 6 hours and more often while you have it open, and tells you in the dashboard. If you missed a few versions, it goes straight to the newest one. It installs nothing until you ask for it. A Mac can hear about a new version a little later than other computers, because the macOS files are built last.

- **Desktop app**: press **Update** in the app. It downloads the new version, replaces itself and starts again. If you installed the `.deb`, the `.rpm` or the Arch package, it asks for your password. Where the desktop has no window for that, bside shows the command to run in a terminal instead. The plain `-linux-desktop.tar.gz` archive cannot do this, so download the new one and replace the old files. Versions up to 0.19.0 cannot do it either: [install](#desktop-app) the newest release over them once.
- **CLI**: run `bside update`. It downloads the newest release, checks its SHA-256 checksum, replaces the program and restarts the background service if that is running. `bside update --check` only tells you whether there is a new version. Versions up to 0.19.0 do not have this command, so run the [CLI installer](#cli) again.
- **Docker**: run `docker compose pull && docker compose up -d`.

A dashboard that is open in another terminal keeps running the old version until you restart it. How to turn the automatic check off is under [Data & privacy](privacy.md).

## Uninstalling

1. If you set up the background service, remove it first: `bside service uninstall`.
2. Remove the program:
   - **Windows app**: Settings → Apps → Installed apps → bside → **Uninstall**.
   - **macOS app**: turn off **Launch at Login** in the menu of the bside icon in the menu bar, press **Quit bside** there and move it from Applications to the Trash.
   - **Linux app**: turn off **Launch at Login** in the menu of the tray icon and press **Quit bside** there. Without a tray icon, turn off **Settings → bside → Start bside with your computer** and end `bside-desktop`. Then run `sudo apt remove bside`, `sudo dnf remove bside`, `sudo zypper remove bside` or `sudo pacman -R bside-bin`, or delete the AppImage (plus `~/.local/share/applications/bside.desktop`) or the unpacked archive.
   - **CLI**: delete `~/.local/bin/bside`. On Windows delete `%LOCALAPPDATA%\bside\bin` and take it out of your user `PATH`.
   - **Docker**: `docker compose down`.
3. Your history and your sign-in stay on the computer, in case you come back. To delete them too, delete the [data directory](privacy.md#where-your-data-is). With Docker, `docker compose down -v` deletes them.
