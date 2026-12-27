# Contributing to bside

Thanks for your interest in contributing to **bside**! Whether you're reporting a bug, suggesting an idea, improving docs, or opening a pull request, your help is welcome.

Before participating, please read our [Code of Conduct](CODE_OF_CONDUCT.md).

## Where to start

- **Questions, ideas, show & tell**: start a thread in [GitHub Discussions](https://github.com/002love/bside/discussions).
- **Bugs & concrete feature requests**: open an [Issue](https://github.com/002love/bside/issues/new/choose).
- **Security vulnerabilities**: please report them privately via [SECURITY.md](SECURITY.md) rather than opening a public issue.

For larger features or architectural changes, it's best to open a Discussion or Issue first so we can align on the approach before you invest time in implementation.

## Development setup

### Prerequisites

- **Rust** 1.88+ (`rustup`)
- **Node.js** 22+ and `npm`
- **Desktop app (optional)**: [Tauri CLI v2](https://v2.tauri.app/) (`npm install -g @tauri-apps/cli@^2`). On Linux, install `libpipewire-0.3-dev` (0.3.50 or newer; for Ubuntu 22.04 see `scripts/pipewire-headers.sh`), `libclang-dev`, `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `libssl-dev`, and `pkg-config`. Build it with `tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'` inside `src-tauri/`; without that option the build asks for the key that signs updates.

### Running locally

You don't need a Spotify account to work on bside — `bside demo` runs the full backend and dashboard against deterministic synthetic data:

```bash
# Backend with synthetic data (no Spotify account needed)
cargo run -- demo --no-open

# Or against your own Spotify session
cargo run -- ui --no-open
```

In a second terminal, run the frontend dev server with hot reload (Vite proxies `/api` to `http://127.0.0.1:8787`):

```bash
cd web
npm ci
npm run dev
```

Open <http://localhost:5173>.

> [!NOTE]
> The Rust binary embeds `web/dist` at compile time via `rust-embed`. Whenever you build a release binary (`cargo build --release`) or test the embedded UI without Vite, build the frontend first with `(cd web && npm run build)`.

### UI conventions

If you're working on the web dashboard, please read [DESIGN.md](DESIGN.md) for layout, styling, and interaction guidelines.

### README pictures

They are taken from `bside demo`, so they never contain real listening data. Build the web UI and the binary, then run `cd scripts/media && npm install && npm run capture` (needs Chrome or Chromium and `ffmpeg`). It also writes a full-quality `scripts/media/out/demo.mp4`. The demo's music catalog (`src/demo/catalog.json`) is rebuilt from Deezer's public API with `node scripts/media/catalog.mjs`.

## Running checks

CI runs the following checks on every pull request — please make sure they pass locally before opening a PR:

```bash
# Frontend: type-check, bundle, lint, and unit tests
(cd web && npm run build && npm run lint && npm test)

# Rust: tests and clippy (warnings are denied)
cargo test --all-targets
cargo clippy --all-targets -- -D warnings

# Desktop crate (if you touched src-tauri/ or shared library APIs)
cargo check --manifest-path src-tauri/Cargo.toml
```

## Branching & pull requests

1. **Branch from `dev`** and **target `dev`** with your pull request.
   - `main` is the release branch; merging `dev` into `main` triggers an automated release (binaries, desktop installers and the `ghcr.io/002love/bside` image). It goes out for Windows and Linux first, and the macOS files join it once they are built. If their build fails, run the failed jobs again within a week.
2. **Use [Conventional Commits](https://www.conventionalcommits.org/)** for commit messages and PR titles, as releases calculate version bumps from them:
   - `feat:` / `feat(scope):` — new feature (minor version bump)
   - `fix:` / `fix(scope):` — bug fix (patch version bump)
   - `docs:`, `refactor:`, `perf:`, `test:`, `chore:` — non-breaking improvements
   - `feat!:` or `BREAKING CHANGE:` in the footer — breaking change (major version bump)
3. **Keep PRs focused.** One logical change per PR makes review faster and easier.
4. **Include screenshots or short recordings** for UI changes.
5. **Never commit real credentials or listening data** (`credentials.json`, `history.db`, or screenshots with private friend data — use `bside demo` for screenshots).

## Project layout

- `src/` — Rust CLI, Spotify/librespot integration, SQLite storage, axum HTTP/SSE API, and `demo` generator
- `web/` — React + TypeScript + Vite + Tailwind CSS dashboard
- `src-tauri/` — Tauri v2 desktop wrapper
- `docs/` — Guides and the pictures in the README
- `scripts/` — Install scripts and media capture helpers
