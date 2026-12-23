# Security Policy

## Supported Versions

Only the latest released version of **bside** receives security fixes.

| Version | Supported |
| --- | --- |
| Latest release (`main`) | Yes |
| Older releases | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub Issues or Discussions.

Instead, report them privately using [GitHub Security Advisories](https://github.com/002love/bside/security/advisories/new).

When reporting, please include as much of the following as you can:

- A clear description of the vulnerability and its potential impact
- Steps to reproduce or a proof of concept
- Affected version(s), OS, and installation method (CLI, Desktop app, Docker, or source)
- Any suggested fix or mitigation, if you have one

You can expect an acknowledgement within a few days, and we'll coordinate a fix and disclosure timeline with you.

## Security Model Notes

- **Local credentials**: `cache/credentials.json` contains reusable Spotify session credentials. Treat it like a password and never share it in issues, logs, or pull requests.
- **Dashboard exposure**: `bside ui` can control your Spotify playback and has **no password until you set one**. It binds to `127.0.0.1` by default and enforces `Host` header and cross-origin checks. Exposing `--host 0.0.0.0` to an untrusted network without a password or an authenticating reverse proxy is intentionally unsupported and not considered a vulnerability by itself.
- **Unofficial Spotify APIs**: bside uses `librespot` and Spotify's internal endpoints; upstream changes or account-level restrictions by Spotify are outside the scope of security advisories.
