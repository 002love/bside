#!/bin/sh
# One-line installer for the bside desktop app (macOS & Linux):
#   curl -fsSL https://bside.dentry.rocks/install.sh | sh
#
# Optional environment variables:
#   BSIDE_VERSION       Release tag to install (e.g. v0.53.1). Defaults to latest release.
#   BSIDE_APP_DIR       macOS destination directory. Defaults to "/Applications" (or "$HOME/Applications").
#   BSIDE_INSTALL_DIR   Linux AppImage destination directory. Defaults to "$HOME/.local/bin".
#   BSIDE_LINUX_FORMAT  Force Linux format: deb, rpm, arch, or appimage. Auto-detected by default.
#   BSIDE_NO_OPEN       Set to 1 to skip launching bside after install on macOS.

set -eu

REPO="002love/bside"
APP_NAME="bside"

say() {
    printf '%s\n' "$*"
}

err() {
    printf 'error: %s\n' "$*" >&2
    exit 1
}

need_cmd() {
    if ! command -v "$1" >/dev/null 2>&1; then
        err "required command not found: $1"
    fi
}

detect_os() {
    case "$(uname -s)" in
        Darwin)
            printf 'macos'
            ;;
        Linux)
            printf 'linux'
            ;;
        *)
            err "unsupported operating system: $(uname -s)"
            ;;
    esac
}

detect_arch() {
    raw_arch="$(uname -m)"
    # A shell running under Rosetta 2 on Apple Silicon reports x86_64; prefer the native arm64 build.
    if [ "${os}" = macos ] && { [ "${raw_arch}" = x86_64 ] || [ "${raw_arch}" = amd64 ]; }; then
        if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || printf '0')" = "1" ]; then
            printf 'aarch64'
            return
        fi
    fi

    case "${raw_arch}" in
        x86_64 | amd64)
            printf 'x86_64'
            ;;
        arm64 | aarch64)
            printf 'aarch64'
            ;;
        *)
            err "unsupported CPU architecture: ${raw_arch}"
            ;;
    esac
}

# macOS is built last and joins a release that is already out. Prints the newest release that has
# this DMG for a Mac, or nothing.
newest_with_macos_dmg() {
    releases="$(curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: bside-installer" "https://api.github.com/repos/${REPO}/releases?per_page=10")" \
        || return 0
    printf '%s\n' "${releases}" | tr ',' '\n' \
        | sed -n "s|.*/releases/download/\(v[0-9.]*\)/${APP_NAME}-v[0-9.]*-${arch}-macos\.dmg\".*|\1|p" \
        | head -n 1
}

resolve_version() {
    if [ -n "${BSIDE_VERSION:-}" ]; then
        case "${BSIDE_VERSION}" in
            v*)
                ver="${BSIDE_VERSION}"
                ;;
            *)
                ver="v${BSIDE_VERSION}"
                ;;
        esac
        if ! printf '%s\n' "${ver}" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.]+)?$'; then
            err "invalid BSIDE_VERSION '${BSIDE_VERSION}' (expected a version like v0.53.1)"
        fi
        printf '%s' "${ver}"
        return
    fi

    api_url="https://api.github.com/repos/${REPO}/releases/latest"
    response="$(curl -fsSL -H "Accept: application/vnd.github+json" -H "User-Agent: bside-installer" "${api_url}")" \
        || err "failed to fetch latest release metadata from ${api_url}"

    tag="$(printf '%s\n' "${response}" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
    if [ -z "${tag}" ]; then
        err "could not determine latest release tag from GitHub API response"
    fi

    if [ "${os}" = macos ]; then
        case "${response}" in
            *"/${APP_NAME}-${tag}-${arch}-macos.dmg\""*) ;;
            *)
                older="$(newest_with_macos_dmg)"
                if [ -n "${older}" ]; then
                    say "${APP_NAME} ${tag} is not built for your Mac yet, so you get ${older}." >&2
                    tag="${older}"
                else
                    err "${APP_NAME} ${tag} is not built for ${arch}-macos yet, and no recent macOS DMG was found. Try again in a few minutes or check https://github.com/${REPO}/releases"
                fi
                ;;
        esac
    fi

    printf '%s' "${tag}"
}

compute_sha256() {
    file_path="$1"
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "${file_path}" | awk '{print tolower($1)}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "${file_path}" | awk '{print tolower($1)}'
    else
        err "neither sha256sum nor shasum is available to verify checksums"
    fi
}

verify_checksum() {
    file_path="$1"
    file_name="$2"
    sums_path="$3"

    expected="$(awk -v target="${file_name}" '$2 == target || $2 == ("*" target) {print tolower($1); exit}' "${sums_path}")"
    if [ -z "${expected}" ]; then
        err "checksum for ${file_name} not found in SHA256SUMS.txt"
    fi

    actual="$(compute_sha256 "${file_path}")"
    if [ "${actual}" != "${expected}" ]; then
        err "SHA256 checksum mismatch for ${file_name} (expected ${expected}, got ${actual})"
    fi
}

download_verified() {
    asset_name="$1"
    dest_path="$2"
    base_url="https://github.com/${REPO}/releases/download/${tag}"
    asset_url="${base_url}/${asset_name}"
    sums_url="${base_url}/SHA256SUMS.txt"
    sums_path="${tmp_dir}/SHA256SUMS.txt"

    say "Downloading ${asset_name}..."
    curl -fsSL -o "${dest_path}" "${asset_url}" \
        || err "failed to download ${asset_url}"
    curl -fsSL -o "${sums_path}" "${sums_url}" \
        || err "failed to download ${sums_url}"

    say "Verifying SHA256 checksum..."
    verify_checksum "${dest_path}" "${asset_name}" "${sums_path}"
}

stop_macos_app() {
    app_exec_prefix="$1/Contents/MacOS/"
    if ! command -v pgrep >/dev/null 2>&1 || ! command -v pkill >/dev/null 2>&1; then
        return
    fi
    if pgrep -f "${app_exec_prefix}" >/dev/null 2>&1; then
        say "Closing running ${APP_NAME}..."
        pkill -TERM -f "${app_exec_prefix}" >/dev/null 2>&1 || true
        tries=0
        while pgrep -f "${app_exec_prefix}" >/dev/null 2>&1 && [ "${tries}" -lt 25 ]; do
            sleep 0.2
            tries=$((tries + 1))
        done
    fi
}

install_macos() {
    need_cmd hdiutil
    need_cmd ditto

    dmg_name="${APP_NAME}-${tag}-${arch}-macos.dmg"
    dmg_path="${tmp_dir}/${dmg_name}"
    mount_dir="${tmp_dir}/dmg"
    mkdir -p "${mount_dir}"

    say "Installing ${APP_NAME} desktop app ${tag} (${arch}-macos)..."
    download_verified "${dmg_name}" "${dmg_path}"

    hdiutil attach -nobrowse -noautoopen -readonly -quiet -mountpoint "${mount_dir}" "${dmg_path}" \
        || err "failed to mount ${dmg_name}"
    mounted_dir="${mount_dir}"

    source_app="${mount_dir}/${APP_NAME}.app"
    if [ ! -d "${source_app}" ]; then
        err "expected '${APP_NAME}.app' inside ${dmg_name}"
    fi

    app_dir="${BSIDE_APP_DIR:-/Applications}"
    if [ ! -d "${app_dir}" ]; then
        mkdir -p "${app_dir}" 2>/dev/null || true
    fi
    if [ ! -w "${app_dir}" ]; then
        if [ -n "${BSIDE_APP_DIR:-}" ]; then
            err "destination directory is not writable: ${app_dir}"
        fi
        app_dir="${HOME}/Applications"
        mkdir -p "${app_dir}"
    fi

    target_app="${app_dir}/${APP_NAME}.app"
    staging_app="${app_dir}/.${APP_NAME}-install-$$.app"
    backup_app="${app_dir}/.${APP_NAME}-backup-$$.app"

    say "Copying ${APP_NAME}.app to ${app_dir}..."
    ditto "${source_app}" "${staging_app}"
    # Files downloaded via curl are not quarantined, and clearing xattrs guarantees a clean launch.
    if command -v xattr >/dev/null 2>&1; then
        xattr -cr "${staging_app}" 2>/dev/null || true
    fi

    if [ -e "${target_app}" ]; then
        stop_macos_app "${target_app}"
        rm -rf "${backup_app}"
        # An icon pinned to the Dock remembers the app folder itself, not its path. So the folder
        # stays and only what is in it is replaced.
        if mkdir "${backup_app}" && mv "${target_app}/Contents" "${backup_app}/Contents" 2>/dev/null; then
            if ! mv "${staging_app}/Contents" "${target_app}/Contents"; then
                mv "${backup_app}/Contents" "${target_app}/Contents" || true
                err "failed to replace ${target_app}"
            fi
            rm -rf "${staging_app}"
        else
            # macOS may forbid changing what is in an app. Replacing it as a whole still works.
            rm -rf "${backup_app}"
            mv "${target_app}" "${backup_app}"
            if ! mv "${staging_app}" "${target_app}"; then
                mv "${backup_app}" "${target_app}" || true
                err "failed to replace ${target_app}"
            fi
        fi
        rm -rf "${backup_app}" 2>/dev/null || true
    else
        mv "${staging_app}" "${target_app}"
    fi
    staging_app=""

    hdiutil detach "${mount_dir}" -quiet 2>/dev/null || hdiutil detach "${mount_dir}" -force -quiet 2>/dev/null || true
    mounted_dir=""

    say ""
    say "Installed ${APP_NAME} ${tag} to ${target_app}"
    if [ "${BSIDE_NO_OPEN:-0}" != "1" ] && command -v open >/dev/null 2>&1; then
        say "Opening ${APP_NAME}..."
        open "${target_app}" 2>/dev/null || true
    fi
}

has_tty() {
    (exec </dev/tty) 2>/dev/null
}

run_root() {
    if [ "$(id -u)" -eq 0 ]; then
        "$@"
    elif command -v sudo >/dev/null 2>&1; then
        if has_tty; then
            sudo "$@" </dev/tty
        else
            sudo "$@"
        fi
    elif command -v doas >/dev/null 2>&1; then
        if has_tty; then
            doas "$@" </dev/tty
        else
            doas "$@"
        fi
    else
        err "root privileges are required (install sudo or re-run as root)"
    fi
}

read_os_release_field() {
    field="$1"
    [ -r /etc/os-release ] || return 0
    sed -n "s/^${field}=[\"']*\\([^\"']*\\)[\"']*$/\\1/p" /etc/os-release | head -n 1 | tr '[:upper:]' '[:lower:]'
}

check_linux_compat() {
    if [ -e /etc/NIXOS ]; then
        err "NixOS uses a non-standard dynamic linker, so prebuilt Linux packages cannot run directly. Download the AppImage and run it with 'appimage-run', or use Docker: https://github.com/${REPO}/blob/main/docs/docker.md"
    fi

    if command -v ldd >/dev/null 2>&1; then
        ldd_out="$(ldd --version 2>&1 || true)"
        case "${ldd_out}" in
            *musl* | *MUSL*)
                err "the bside Linux desktop app requires glibc 2.35+ (detected musl, e.g. Alpine). Use Docker instead: https://github.com/${REPO}/blob/main/docs/docker.md"
                ;;
        esac

        glibc_ver="$(printf '%s\n' "${ldd_out}" | head -n 1 | sed -n 's/.* \([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')"
        if [ -n "${glibc_ver}" ]; then
            glibc_major="${glibc_ver%%.*}"
            glibc_minor="${glibc_ver#*.}"
            if [ "${glibc_major}" -lt 2 ] || { [ "${glibc_major}" -eq 2 ] && [ "${glibc_minor}" -lt 35 ]; }; then
                err "the bside Linux desktop app requires glibc 2.35+ (detected ${glibc_ver}; Ubuntu 22.04 / Debian 12 or newer). Use Docker instead: https://github.com/${REPO}/blob/main/docs/docker.md"
            fi
        fi
    fi
}

is_immutable_linux() {
    [ -e /run/ostree-booted ] && return 0
    command -v steamos-readonly >/dev/null 2>&1 && return 0
    command -v transactional-update >/dev/null 2>&1 && return 0
    os_id="$(read_os_release_field ID)"
    case "${os_id}" in
        steamos | bazzite | aurora | bluefin | silverblue | kinoite | microos | opensuse-aeon | opensuse-kalpa)
            return 0
            ;;
    esac
    return 1
}

detect_linux_format() {
    if [ -n "${BSIDE_LINUX_FORMAT:-}" ]; then
        case "${BSIDE_LINUX_FORMAT}" in
            deb | rpm | arch | appimage)
                printf '%s' "${BSIDE_LINUX_FORMAT}"
                return
                ;;
            *)
                err "unsupported BSIDE_LINUX_FORMAT: ${BSIDE_LINUX_FORMAT} (expected deb, rpm, arch, or appimage)"
                ;;
        esac
    fi

    if is_immutable_linux; then
        printf 'appimage'
        return
    fi

    # Prefer the distro identity from /etc/os-release so multi-package-manager hosts pick their native format.
    os_ids=" $(read_os_release_field ID) $(read_os_release_field ID_LIKE) "
    case "${os_ids}" in
        *" debian "* | *" ubuntu "* | *" linuxmint "* | *" pop "* | *" elementary "* | *" zorin "* | *" kali "* | *" raspbian "* | *" neon "* | *" devuan "*)
            if command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1; then
                printf 'deb'
                return
            fi
            ;;
        *" fedora "* | *" rhel "* | *" centos "* | *" rocky "* | *" almalinux "* | *" nobara "* | *" opensuse"* | *" suse "* | *" sles "*)
            if command -v dnf >/dev/null 2>&1 || command -v zypper >/dev/null 2>&1; then
                printf 'rpm'
                return
            fi
            ;;
        *" arch "* | *" archlinux "* | *" manjaro "* | *" endeavouros "* | *" cachyos "* | *" garuda "* | *" artix "*)
            if command -v pacman >/dev/null 2>&1; then
                printf 'arch'
                return
            fi
            ;;
    esac

    if command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1; then
        printf 'deb'
    elif command -v dnf >/dev/null 2>&1 || command -v zypper >/dev/null 2>&1; then
        printf 'rpm'
    elif command -v pacman >/dev/null 2>&1; then
        printf 'arch'
    else
        printf 'appimage'
    fi
}

has_fuse2() {
    if command -v ldconfig >/dev/null 2>&1; then
        if ldconfig -p 2>/dev/null | grep -q 'libfuse\.so\.2'; then
            return 0
        fi
    fi
    for p in /usr/lib/libfuse.so.2 /usr/lib64/libfuse.so.2 /usr/lib/x86_64-linux-gnu/libfuse.so.2 /lib/x86_64-linux-gnu/libfuse.so.2; do
        if [ -e "${p}" ]; then
            return 0
        fi
    done
    return 1
}

install_linux() {
    if [ "${arch}" != "x86_64" ]; then
        err "the Linux desktop app is currently built for x86_64 only (found ${arch}). For the CLI or a server, use scripts/install.sh or Docker."
    fi

    check_linux_compat

    format="$(detect_linux_format)"
    say "Installing ${APP_NAME} desktop app ${tag} (linux, ${format})..."

    case "${format}" in
        deb)
            pkg_name="${APP_NAME}-${tag}-x86_64-linux.deb"
            pkg_path="${tmp_dir}/${pkg_name}"
            download_verified "${pkg_name}" "${pkg_path}"
            # Allow the unprivileged _apt user to read the package without a sandbox warning.
            chmod 0755 "${tmp_dir}"
            chmod 0644 "${pkg_path}"
            if ! run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "${pkg_path}"; then
                say "Refreshing apt package lists and retrying..."
                run_root env DEBIAN_FRONTEND=noninteractive apt-get update
                run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "${pkg_path}"
            fi
            ;;
        rpm)
            pkg_name="${APP_NAME}-${tag}-x86_64-linux.rpm"
            pkg_path="${tmp_dir}/${pkg_name}"
            download_verified "${pkg_name}" "${pkg_path}"
            if command -v dnf >/dev/null 2>&1; then
                run_root dnf install -y --nogpgcheck "${pkg_path}"
            elif command -v zypper >/dev/null 2>&1; then
                run_root zypper --non-interactive install --allow-unsigned-rpm "${pkg_path}"
            else
                err "neither dnf nor zypper found to install ${pkg_name}"
            fi
            ;;
        arch)
            pkg_name="${APP_NAME}-x86_64-linux.pkg.tar.zst"
            pkg_path="${tmp_dir}/${pkg_name}"
            download_verified "${pkg_name}" "${pkg_path}"
            if ! run_root pacman -U --noconfirm "${pkg_path}"; then
                err "pacman install failed. If your package databases are out of date or a conflicting package is installed, run 'sudo pacman -Syu' and try again."
            fi
            ;;
        appimage)
            pkg_name="${APP_NAME}-${tag}-x86_64-linux.AppImage"
            pkg_path="${tmp_dir}/${pkg_name}"
            download_verified "${pkg_name}" "${pkg_path}"

            install_dir="${BSIDE_INSTALL_DIR:-${HOME}/.local/bin}"
            mkdir -p "${install_dir}"
            target_bin="${install_dir}/bside-desktop.AppImage"
            staging_bin="${install_dir}/.bside-desktop-install-$$.AppImage"
            cp "${pkg_path}" "${staging_bin}"
            chmod +x "${staging_bin}"
            mv -f "${staging_bin}" "${target_bin}"
            staging_bin=""

            xdg_data="${XDG_DATA_HOME:-${HOME}/.local/share}"
            desktop_dir="${xdg_data}/applications"
            mkdir -p "${desktop_dir}"

            icon_line=""
            extract_dir="${tmp_dir}/icon"
            mkdir -p "${extract_dir}"
            if (cd "${extract_dir}" && "${target_bin}" --appimage-extract "usr/share/icons/hicolor/*/apps/*.png" >/dev/null 2>&1); then
                found_icon="$(find "${extract_dir}/squashfs-root" -name '*.png' 2>/dev/null | head -n 1 || true)"
                if [ -n "${found_icon}" ] && [ -f "${found_icon}" ]; then
                    icon_dir="${xdg_data}/icons/hicolor/256x256/apps"
                    mkdir -p "${icon_dir}"
                    cp "${found_icon}" "${icon_dir}/bside.png"
                    icon_line="Icon=bside"
                fi
            fi

            escaped_bin="$(printf '%s' "${target_bin}" | sed 's/\\/\\\\/g; s/"/\\"/g')"
            if has_fuse2; then
                exec_line="Exec=\"${escaped_bin}\" %u"
            else
                exec_line="Exec=env APPIMAGE_EXTRACT_AND_RUN=1 \"${escaped_bin}\" %u"
            fi

            {
                printf '%s\n' '[Desktop Entry]'
                printf '%s\n' 'Name=bside'
                printf '%s\n' 'Comment=A Spotify player built around your friends'
                printf '%s\n' "${exec_line}"
                if [ -n "${icon_line}" ]; then
                    printf '%s\n' "${icon_line}"
                fi
                printf '%s\n' 'Terminal=false'
                printf '%s\n' 'Type=Application'
                printf '%s\n' 'Categories=AudioVideo;Audio;Music;'
                printf '%s\n' 'MimeType=x-scheme-handler/bside;'
                printf '%s\n' 'StartupWMClass=bside-desktop'
            } > "${desktop_dir}/bside.desktop"

            if command -v update-desktop-database >/dev/null 2>&1; then
                update-desktop-database "${desktop_dir}" >/dev/null 2>&1 || true
            fi
            if command -v xdg-mime >/dev/null 2>&1; then
                xdg-mime default bside.desktop x-scheme-handler/bside >/dev/null 2>&1 || true
            fi

            say ""
            say "Installed ${APP_NAME} ${tag} to ${target_bin}"
            if ! has_fuse2; then
                say "Note: FUSE 2 was not detected, so the desktop entry launches bside with APPIMAGE_EXTRACT_AND_RUN=1."
            fi
            case ":${PATH}:" in
                *":${install_dir}:"*) ;;
                *)
                    say "Note: ${install_dir} is not in your PATH (the app is still available in your application menu)."
                    ;;
            esac
            say "Launch it from your application menu or run:"
            if has_fuse2; then
                say "  \"${target_bin}\""
            else
                say "  APPIMAGE_EXTRACT_AND_RUN=1 \"${target_bin}\""
            fi
            say "If bside was already running in the tray, quit it there and open it again."
            return
            ;;
    esac

    say ""
    say "Installed ${APP_NAME} ${tag}. Open bside from your application menu or run 'bside-desktop'."
    say "If bside was already running in the tray, quit it there and open it again."
}

main() {
    need_cmd curl
    need_cmd awk
    need_cmd sed
    need_cmd grep
    need_cmd mktemp

    os="$(detect_os)"
    arch="$(detect_arch)"
    tag="$(resolve_version)"

    tmp_dir="$(mktemp -d)"
    mounted_dir=""
    staging_app=""
    staging_bin=""

    cleanup() {
        if [ -n "${mounted_dir}" ]; then
            hdiutil detach "${mounted_dir}" -quiet 2>/dev/null || hdiutil detach "${mounted_dir}" -force -quiet 2>/dev/null || true
        fi
        if [ -n "${staging_app}" ] && [ -e "${staging_app}" ]; then
            rm -rf "${staging_app}"
        fi
        if [ -n "${staging_bin}" ] && [ -e "${staging_bin}" ]; then
            rm -f "${staging_bin}"
        fi
        rm -rf "${tmp_dir}"
    }
    trap cleanup EXIT INT TERM

    case "${os}" in
        macos)
            install_macos
            ;;
        linux)
            install_linux
            ;;
    esac
}

main "$@"
