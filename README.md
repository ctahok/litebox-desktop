# LiteBox

LiteBox is a Windows desktop app that puts WhatsApp Web and Telegram Web (plus any
extra sites you add) in one window, and routes all of their traffic through your own
SSH tunnel. When the tunnel is down, a kill switch blocks every connection instead
of leaking traffic directly.

Built with Electron, React, TypeScript and ssh2.

## Features

- **One rail, many services** - WhatsApp and Telegram are preconfigured; add any
  custom site. Tabs can be reordered by drag & drop, renamed, muted, hibernated
  (frees RAM, keeps login) or removed.
- **SSH tunnel engine** - direct or via a jump host, password or private-key auth
  (with passphrase), TOFU host-key trust with fingerprint prompt, mismatch fail-closed,
  auto-reconnect with kill switch. The tunnel exposes a local SOCKS5 listener on a
  configurable port.
- **Loopback proxy relay** - the app session points at a local relay on
  127.0.0.1; the relay forwards to DIRECT, an upstream proxy (SOCKS5 / SOCKS4 /
  HTTP CONNECT / HTTPS CONNECT, with auth), or the SSH tunnel. Every state change
  destroys in-flight sockets instantly.
- **Kill switch** - when enabled and no tunnel is up, every request gets an
  immediate 503 and its socket is destroyed. Nothing bypasses it.
- **WebRTC leak control** - WebRTC can be restricted or fully blocked from
  Settings; blocked mode serves a local blank page to `stun:`/`turn:` requests.
- **Zero-plaintext secrets** - proxy passwords, SSH passwords, private keys and
  passphrases are encrypted with Windows DPAPI (Electron safeStorage) before they
  touch `config.json`. There is no fallback, no env override, no reversible
  encoding. A config folder copied to another PC or Windows user cannot decrypt
  them: those profiles are marked "re-auth required" and the kill switch locks.
- **Tray, startup and window behavior** - system tray with live tunnel status,
  unread count and proxy toggle; close-to-tray / minimize-to-tray; launch at
  Windows startup (optional); start minimized (optional); single instance.
- **Unread badges and notifications** - page-title unread counters on the rail,
  native Windows toasts for service notifications (click focuses the service),
  Windows taskbar overlay dot when anything is unread.
- **Hardened web integration** - external links open in the default browser,
  downloads land in Downloads with a "Show in folder" toast, right-click menu with
  spellcheck, and a branded kill-switch overlay with recovery buttons instead of
  raw Chromium error pages.

## Install (end user)

Download from the latest GitHub Release:

- `LiteBox-Setup-<version>.exe` - NSIS installer (per-user, optional desktop and
  Start Menu shortcuts, custom install directory).
- `LiteBox-Portable-<version>.exe` - portable build; all data lives in
  `LiteBox-Data` next to the exe, nothing touches `%APPDATA%` or the registry.
- `SHA256SUMS.txt` - checksums for both.

The binaries are unsigned, so Windows SmartScreen will warn on first run
("More info" -> "Run anyway").

## Build from source

Requirements: Node.js 22 LTS, npm, Windows 10/11 for the packaging step
(the app code, typecheck and tests run on Linux and macOS too).

```sh
npm ci
npm run typecheck   # tsc for src/ and tests/
npm test            # vitest: 41 tests, a few seconds
npm run dev         # run unpackaged (electron-vite dev)
npm run dist:win    # NSIS + portable into dist/  (Windows only)
```

`npm test` first runs `scripts/gen-test-ca.mjs` (via the `pretest` hook), which
creates a throwaway TLS CA in `.test-ca/` with node-forge. No OpenSSL or Bash is
needed, so the suite runs identically on Windows, Linux and macOS. Always use
`npm test`, not `npx vitest run` directly (the direct form skips the CA
regeneration and the `NODE_EXTRA_CA_CERTS` trust hook).

## Documentation

- [docs/USER_GUIDE.md](docs/USER_GUIDE.md) - how to use LiteBox, keyboard
  shortcuts, SSH tunnels, and cascading (jump-host) proxies.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) - process model, modules, config
  schema, IPC surface, security model.
- [docs/VERIFICATION.md](docs/VERIFICATION.md) - the full verification matrix:
  what was tested, at which evidence level, what is deferred to Windows, and
  known limitations.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) - dev scripts, mock servers, CDP
  helpers, test CA, CI pipeline.
- [docs/REBUILD.md](docs/REBUILD.md) - how to rebuild LiteBox from scratch from
  these documents alone (intended for another coding agent).
