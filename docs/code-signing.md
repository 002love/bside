# Code signing policy

A signature tells Windows who made a program. **The Windows files of bside are not signed yet**, so Windows warns when you download or open them in a browser (and Windows 11 **Smart App Control**, if turned on, blocks unsigned installers even from PowerShell): it doesn't know who made the file, and few people have opened it so far. That is not a virus alert. How to get past it is in the [install guide](install.md#desktop-app).

We want to change that with a program for open source projects: free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org). bside has not been accepted there yet. This page says so once it has.

## What gets signed

Only files that are built from the source code in this repository, by [GitHub Actions](../.github/workflows/release.yml): `bside.exe`, the desktop app and its two installers. Nothing that was built on somebody's own computer, and no programs of others.

## Who is responsible

- **Committers and reviewers**: [002love](https://github.com/002love). Changes by anybody else come as a pull request and are reviewed before they are merged.
- **Approvers**: [002love](https://github.com/002love). Every release is approved by hand before it is signed.

## Privacy

bside has no telemetry. It contacts other servers for the features you use, and it asks GitHub for the newest version when it starts, every 6 hours after that and more often while you have it open, which you can turn off. [Data and privacy](privacy.md) lists every server and what it gets to see.

## Check a file yourself

Every [release](https://github.com/002love/bside/releases) has a `SHA256SUMS.txt`. The line with the name of your file has to show the same value as this command:

```powershell
Get-FileHash .\bside-v0.22.1-x86_64-windows-setup.exe
```

On macOS it is `shasum -a 256 <file>`, on Linux `sha256sum <file>`. The install scripts and `bside update` check this by themselves.

## Something looks wrong?

If a file claims to be bside and its checksum doesn't match, or a signed file does something it shouldn't, please [report it privately](https://github.com/002love/bside/security/advisories/new).
