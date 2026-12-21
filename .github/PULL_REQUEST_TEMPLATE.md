## Summary

<!-- Briefly describe what this PR changes and why. -->

Fixes #

## Changes

-

## Screenshots / recordings

<!-- For UI changes, attach before/after screenshots or a short recording using `bside demo` (never real private friend data). -->

## Checklist

- [ ] Base branch is `dev` (not `main`)
- [ ] Commit messages / PR title follow [Conventional Commits](https://www.conventionalcommits.org/)
- [ ] Frontend checks pass: `(cd web && npm run build && npm run lint && npm test)`
- [ ] Rust checks pass: `cargo test --all-targets` and `cargo clippy --all-targets -- -D warnings`
- [ ] Desktop crate builds (if `src-tauri/` or shared APIs changed): `cargo check --manifest-path src-tauri/Cargo.toml`
- [ ] Updated docs / `README.md` if user-facing behavior changed
