#!/usr/bin/env bash
# Headers of PipeWire 1.0.5, as on Ubuntu 24.04, for a build on Ubuntu 22.04, which has 0.3.48.
#
# The equalizer reads a field that came with 0.3.50, and the libspa crate needs even newer
# headers. The app still links with the library of the build machine and takes the one of the
# user's system when it runs, so it starts on older systems too, only without the equalizer.
#
# Usage: scripts/pipewire-headers.sh <directory>
# Then build with PKG_CONFIG_PATH=<directory>. On GitHub Actions that is set for the next steps.
set -euo pipefail

VERSION=1.0.5
COMMIT=a2287be601710eea0d073261223ec34b92384c8a

mkdir -p "${1:?usage: pipewire-headers.sh <directory>}"
DIR="$(cd "$1" && pwd)"

curl -fsSL --retry 5 --retry-all-errors \
  "https://github.com/PipeWire/pipewire/archive/${COMMIT}.tar.gz" |
  tar -xz -C "${DIR}" --strip-components=1

# meson would fill this in.
sed -e "s/@PIPEWIRE_VERSION_MAJOR@/1/" \
  -e "s/@PIPEWIRE_VERSION_MINOR@/0/" \
  -e "s/@PIPEWIRE_VERSION_MICRO@/5/" \
  -e 's/@PIPEWIRE_API_VERSION@/"0.3"/' \
  "${DIR}/src/pipewire/version.h.in" > "${DIR}/src/pipewire/version.h"

cat > "${DIR}/libspa-0.2.pc" <<PC
Name: libspa
Description: Simple Plugin API
Version: 0.2
Cflags: -I${DIR}/spa/include -D_REENTRANT
PC
cat > "${DIR}/libpipewire-0.3.pc" <<PC
Name: libpipewire
Description: PipeWire Interface
Version: ${VERSION}
Requires: libspa-0.2
Libs: -lpipewire-0.3
Cflags: -I${DIR}/src -D_REENTRANT
PC

if [[ -n "${GITHUB_ENV:-}" ]]; then
  echo "PKG_CONFIG_PATH=${DIR}" >> "${GITHUB_ENV}"
fi
