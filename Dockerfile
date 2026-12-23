# syntax=docker/dockerfile:1
#
# bside container image: the single `bside` binary with the web dashboard embedded.
#
#   docker build -t bside .
#   docker run --rm -p 127.0.0.1:8787:8787 -v bside-data:/data bside
#
# Data (SQLite history + Spotify credential cache) lives under /data/bside/.
# Any subcommand works: `docker run --rm -it -v bside-data:/data bside <subcommand>`.
# See docs/docker.md for Spotify login inside a container.
#
# Requires BuildKit (Docker 23+ with the buildx plugin, or Docker Desktop).

ARG RUST_VERSION=1
ARG NODE_VERSION=22
ARG DEBIAN_RELEASE=trixie

# ---------------------------------------------------------------------------
# 1. Web UI (static assets, architecture-independent -> always runs natively)
# ---------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------------------------------------------------------------------------
# 2. Rust build
# ---------------------------------------------------------------------------
FROM rust:${RUST_VERSION}-${DEBIAN_RELEASE} AS rust-base
WORKDIR /src

# Mask bside's own version in the manifests used for the dependency layer, so a
# release version bump does not invalidate the (slow) dependency pre-build.
FROM rust-base AS manifests
COPY Cargo.toml Cargo.lock ./
COPY src-tauri/Cargo.toml ./src-tauri/Cargo.toml
RUN sed -i '0,/^version = /s/^version = .*/version = "0.0.0"/' Cargo.toml \
 && sed -i '0,/^version = /s/^version = .*/version = "0.0.0"/' src-tauri/Cargo.toml \
 && sed -i '/^name = "bside"$/{n;s/^version = .*/version = "0.0.0"/}' Cargo.lock \
 && sed -i '/^name = "bside-desktop"$/{n;s/^version = .*/version = "0.0.0"/}' Cargo.lock

# Compile all dependencies against a stub crate. This layer is reused until the
# dependency set changes (also across CI runs via the GHA layer cache).
FROM rust-base AS deps
COPY --from=manifests /src/Cargo.toml /src/Cargo.lock ./
COPY --from=manifests /src/src-tauri/Cargo.toml ./src-tauri/Cargo.toml
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    mkdir -p src src-tauri/src \
 && echo 'fn main() {}' > src/main.rs \
 && touch src/lib.rs \
 && echo 'fn main() {}' > src-tauri/src/main.rs \
 && cargo build --package bside --release --locked \
 && rm -rf src

FROM deps AS build
COPY Cargo.toml Cargo.lock ./
COPY src-tauri/Cargo.toml ./src-tauri/Cargo.toml
COPY src ./src
COPY --from=web /web/dist ./web/dist
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    touch src/main.rs src/lib.rs \
 && cargo build --package bside --release --locked \
 && install -D -m 0755 target/release/bside /out/bside \
 && /out/bside --version

# ---------------------------------------------------------------------------
# 3. Runtime
# ---------------------------------------------------------------------------
# Dynamic deps of the binary: glibc, libgcc_s, libssl3/libcrypto3 (native-tls).
# `ca-certificates` pulls in libssl3 via openssl. `tini` runs as PID 1 so that
# Ctrl-C / `docker stop` work for every subcommand (PID 1 ignores signals it
# has no handler for, e.g. during `bside login`). `tzdata` lets TZ=Area/City
# work: stats and heatmaps are bucketed in local time (default UTC).
FROM debian:${DEBIAN_RELEASE}-slim AS runtime-base

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates tini tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 bside \
 && useradd --system --uid 10001 --gid bside --home-dir /data --no-create-home \
      --shell /usr/sbin/nologin bside \
 && install -d -o bside -g bside -m 0755 /data

COPY LICENSE /usr/share/doc/bside/LICENSE

LABEL org.opencontainers.image.title="bside" \
      org.opencontainers.image.description="Self-hosted Spotify listening & friend-circle analytics CLI and web dashboard" \
      org.opencontainers.image.source="https://github.com/002love/bside" \
      org.opencontainers.image.url="https://github.com/002love/bside" \
      org.opencontainers.image.documentation="https://github.com/002love/bside/blob/main/docs/docker.md" \
      org.opencontainers.image.licenses="MIT"

# bside resolves its default data dir via $XDG_DATA_HOME/bside, so the defaults
# become /data/bside/history.db and /data/bside/cache/. This is deliberately not
# done with --db/--cache-dir in ENTRYPOINT: clap rejects a global flag given twice
# at the same level, so `docker run IMAGE --db X ui` would fail.
ENV XDG_DATA_HOME=/data \
    HOME=/data

# The dashboard and `bside update` then name the command that updates the image.
ENV BSIDE_DISTRIBUTION=docker

USER bside:bside
WORKDIR /data
VOLUME ["/data"]
EXPOSE 8787

# `watch` only listens for SIGINT (Ctrl-C) to close open sessions cleanly; `ui`
# handles both SIGINT and SIGTERM. SIGINT makes `docker stop` graceful for both.
STOPSIGNAL SIGINT

# No HEALTHCHECK here: it would apply to every subcommand (login, watch, export, ...).
# docker-compose.yml defines one for the dashboard service.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/bside"]
CMD ["ui", "--host", "0.0.0.0", "--no-open"]

# Fast release target: packages a prebuilt Linux binary (passed via
# `--build-context prebuilt=...`) without recompiling Web UI or Rust.
FROM runtime-base AS runtime-prebuilt
COPY --from=prebuilt --chmod=0755 bside /usr/local/bin/bside
RUN /usr/local/bin/bside --version

# Default target (`docker build .`): packages the binary built from source above.
FROM runtime-base AS runtime
COPY --from=build /out/bside /usr/local/bin/bside
