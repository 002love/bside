# Windows Package Manager (winget)

bside is in [`microsoft/winget-pkgs`](https://github.com/microsoft/winget-pkgs/tree/master/manifests/b/bside/bside) as `bside.bside`, with the moniker `bside`:

```powershell
winget install bside
```

The `publish-winget` job in `.github/workflows/release.yml` opens a `winget-pkgs` pull request for every new release. It needs the repository secret `WINGET_TOKEN` and does nothing without it.

`WINGET_TOKEN` is a **classic** GitHub Personal Access Token with the `public_repo` scope (fine-grained tokens cannot open pull requests in `microsoft/winget-pkgs`). Its owner needs a fork of `winget-pkgs`.
