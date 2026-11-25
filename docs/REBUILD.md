# Rebuilding LiteBox from these documents

This guide is written for another coding agent (or human) who has this
repository's Markdown docs and wants to rebuild the app from scratch. Read
`README.md` for scope, `ARCHITECTURE.md` for the design contract,
`VERIFICATION.md` for the acceptance bar, and `DEVELOPMENT.md` for tooling.
The original product specification (`LiteBox_Specification.md`, 7 phases /
13 sub-phases) is the requirements source; this file is the build order.

## 0. Constraints that shape every decision

1. **Zero plaintext secrets.** Secrets are encrypted with the OS store
   (Electron safeStorage / DPAPI on Windows, async API) before they touch
   disk. No fallback encoding, no env bypass, no renderer write path. When
   encryption is unavailable, refuse to store.
2. **Fail closed.** Kill switch locked = instant 503 + socket destruction on
   every request. Wrong upstream credentials = 502/407 with zero byte
   leakage. Host-key mismatch = hard reject. DPAPI mismatch = mark
   `requiresReauth` + lock kill switch, never crash.
3. **No local DNS for proxied traffic.** Hostnames travel as strings to the
   upstream (SOCKS5 ATYP 0x03 / SOCKS4a / CONNECT host:port / SSH
   direct-tcpip).
4. **Least privilege between processes.** Service views get a minimal preload;
   the shell's privileged IPC is never exposed to them; permissions and view
   IPC are origin-scoped to the configured service.
5. **Tests must run on a fresh checkout on Windows** without Bash or OpenSSL
   (node-forge generates the test CA).

## 1. Scaffold

- Electron + electron-vite + React + TypeScript + Tailwind. Strict tsconfig;
  separate `tsconfig.test.json` so `npm run typecheck` also compiles tests.
- `src/main`, `src/preload`, `src/renderer`, `src/shared/types.ts`
  (all shared types + the single `IpcChannels` registry + `LiteBoxApi`).
- Path resolver first (installed `%APPDATA%` vs portable `./LiteBox-Data`
  beside the exe via `PORTABLE_EXECUTABLE_DIR` or `portable.flag`), then the
  atomic config store (tmp+rename, `.corrupt` recovery, version check,
  defaults merge, `stripSecrets` on renderer patches, `sanitizeConfig` on
  reads).
- Shell UI: 68 px rail, theme (system/light/dark via `nativeTheme` + class
  strategy), modal overlay protocol (native view detaches while any React
  layer is open - one declarative owner, not scattered calls).

## 2. Web service engine

- One shared `session.fromPartition('persist:shared-apps')`; one
  `WebContentsView` per service; clean Chrome-like UA.
- Tab controls: drag-reorder (persisted), right-click menu, mute, manual +
  timed hibernation (destroy view, keep session cookies; never the active
  tab; wake on select).

## 3. Networking core

Build and test in this order, each against real in-process mock servers:

1. `ProxyRelay` (loopback HTTP-proxy protocol: CONNECT + plain-HTTP
   absolute-URI). States DIRECT / PROXY_ACTIVE / KILL_SWITCH_LOCKED; socket
   Set + `closeAllSockets()` on every transition. Plain-HTTP path: take over
   the raw socket after the request head and propagate close both ways (see
   VERIFICATION.md, Phase 3).
2. `cryptoStore` (safeStorage async, DI seam `initSecretCipher` for tests).
3. `SshTunnelManager` (ssh2): auth matrix (password / key / key+passphrase),
   optional jump host via `forwardOut`, TOFU host-key events, local SOCKS5
   server with hostname passthrough, drop -> destroy sockets + event,
   stop -> release the port.
4. `proxyManager` unifies relay + upstream + tunnel from config profiles,
   decrypts on activation, maps failures to reauth/lock. WebRTC mode applied
   to the session.

## 4. UI

Proxy/SSH manager modal (profiles, hosts, jump host, TOFU prompt with
fingerprint), status pill (DIRECT / PROXY ACTIVE / KILL SWITCH with tunnel
endpoint), live tester (latency + exit IP), settings modal (window/startup,
hibernation, WebRTC mode).

## 5. Desktop integration

Tray (embedded data-URL icons, live status/unread lines, proxy toggle),
single instance (guard before `whenReady`), close/minimize-to-tray
(hide-on-minimize; Electron 45 `minimize` is not preventable),
`--start-minimized`, `setLoginItemSettings` (refused in portable mode),
unread badges from `(N)` page-title prefixes (cap 999, 99+ display),
service-page Notification shim -> native toast -> click focuses the service,
Windows taskbar overlay dot.

## 6. Hardening (with regression tests)

- `setWindowOpenHandler`: http(s) -> `shell.openExternal`, deny all else.
- `will-download` -> Downloads folder, unique names, toast + Show in folder.
- Context menu: pure template builder (cut/copy/paste, copy link, save image,
  spellcheck suggestions) + installer.
- `did-fail-load` / `render-process-gone` -> branded overlay (reason, Open
  Proxy Manager, Retry); proxy/tunnel error codes map to KILL_SWITCH_LOCKED
  wording; recovery clears on next navigation.
- Origin-scoped permissions + view IPC (ARCHITECTURE.md section 3).
- Suites: configStore, proxyRelay, sshTunnelManager, webIntegration (+ ssh
  auth fixtures). `npm test` must pass 100% in seconds on Windows/Linux/macOS.

## 7. Packaging + CI

- `electron-builder.yml`: `com.litebox.desktop`, NSIS (oneClick:false,
  perMachine:false, allowToChangeInstallationDirectory, shortcuts) + portable,
  spec artifact names, `npmRebuild:false` (ssh2's optional cpu-features cannot
  cross-compile; CI installs platform-native modules).
- Multi-resolution icon (16-256 .ico + .png).
- Workflow: check -> build (SHA256SUMS via PowerShell, artifact upload) ->
  release on `v*` tags only (`contents:write` scoped to the release job).
- Tag `v0.1.0`, push, verify the Release carries both installers + checksums.

## Acceptance bar

Every item in `VERIFICATION.md` marked PASS must pass; deferred-Windows items
must be re-verified on a real Windows PC before being claimed. Do not count a
check as passed at a higher evidence level than it was performed.
