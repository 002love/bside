#!/usr/bin/env bash

# Builds the package for Arch Linux out of the plain archive of a release. Needs Docker.
#
#   scripts/arch-package.sh v0.25.0 dist
#
# The name of the package has no version, so that releases/latest/download always finds it.

set -euo pipefail

if [[ ! "${1:-}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ || ! -d "${2:-}" ]]; then
  echo "Usage: arch-package.sh vX.Y.Z <folder with the release files>" >&2
  exit 1
fi
TAG="$1"
DIST="$(cd "$2" && pwd)"
ARCHIVE="bside-${TAG}-x86_64-linux-desktop.tar.gz"
RECIPE="$(dirname "${BASH_SOURCE[0]}")/../packaging/arch/PKGBUILD"

BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "${BUILD_DIR}"' EXIT
# makepkg takes the archive from here and does not download it.
cp "${DIST}/${ARCHIVE}" "${BUILD_DIR}/"
CHECKSUM="$(cd "${DIST}" && openssl dgst -sha256 -r "${ARCHIVE}" | cut -d ' ' -f 1)"
sed -e "s/^pkgver=.*/pkgver=${TAG#v}/" -e "s/^sha256sums=.*/sha256sums=('${CHECKSUM}')/" \
  "${RECIPE}" > "${BUILD_DIR}/PKGBUILD"

# makepkg refuses to run as root. Its dependencies are only needed where bside is installed.
docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
  --volume "${BUILD_DIR}:/build" --workdir /build \
  --env HOME=/build --env PACKAGER="bside <https://github.com/002love/bside>" \
  archlinux:base-devel makepkg --nodeps

cp "${BUILD_DIR}/bside-bin-${TAG#v}-1-x86_64.pkg.tar.zst" "${DIST}/bside-x86_64-linux.pkg.tar.zst"
