# Windows Package Manager (winget)

Once `bside.bside` is published once to `microsoft/winget-pkgs`, every release updates it automatically from `.github/workflows/release.yml`.

## One-time setup

1. Install [wingetcreate](https://github.com/microsoft/winget-create) on Windows:
   ```powershell
   winget install Microsoft.WingetCreate
   ```
2. Generate and submit the initial manifest against the latest NSIS installer:
   ```powershell
   wingetcreate new https://github.com/002love/bside/releases/download/v<VERSION>/bside-v<VERSION>-x86_64-windows-setup.exe
   ```
   Use package identifier `bside.bside`, publisher `bside`, package name `bside`, moniker `bside`, license `MIT`, and per-user NSIS silent switch `/S`.
3. Wait for the first pull request on `microsoft/winget-pkgs` to be merged.
4. Create a **classic** GitHub Personal Access Token with the `public_repo` scope (fine-grained PATs cannot open cross-repo PRs to `microsoft/winget-pkgs`) and save it as the repository secret `WINGET_TOKEN`.

After that, the `publish-winget` job in `.github/workflows/release.yml` opens a `winget-pkgs` PR for every new release automatically, and Windows users can install with:

```powershell
winget install bside
# or:
winget install bside.bside
```
