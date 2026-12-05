# Changelog

Every change is recorded here and in the GitHub release notes. Each release gets its own version; published releases and tags are never replaced.

## 0.1.4 (2026-12-03) - updater network routing
- Fix (Chromium / Security Auto-Updater): route release checks, checksums, and update downloads through the shared session so DNS resolution follows the configured relay and SSH tunnel while preserving Chromium's DNS leak protection.

## 0.1.4 (2026-12-03) - dependency security fixes
- Dependencies: resolved all open Dependabot alerts (`tar` ^8.1.0, `app-builder-lib > minimatch` ^11.0.10, `cross-spawn`); `npm audit` reports 0 vulnerabilities.

## 0.1.3 (2026-12-03) - features, polish, and security auto-updater
- UI (Tray & Taskbar Icon): updated the embedded 16x16 tray/taskbar overlay icon to a bold blue `@` inside a green square (with a red unread dot variant).
- Feature (Chromium / Security Auto-Updater): added `UpdaterManager` (`src/main/updater.ts`), **Update Chromium** button, **Auto-update Chromium & security patches** toggle in Settings, SHA-256 verification against `SHA256SUMS.txt`, and a prompt-to-restart banner for both Installed and Portable builds, plus a weekly Electron bump workflow (`.github/workflows/update-electron.yml`).
- Feature (Offline Bug, Crash & Feedback Reporting): enabled local-only `crashReporter` minidumps, bounded startup log trimming, sanitized diagnostic collector (`src/main/diagnostics.ts`), and **Report Bug / Feedback** modal (Settings & Tray) supporting offline file export, clipboard copy, and crash-dumps folder access.
- Feature (About & Updates): added **About & Shortcuts** tab in Settings (version, `Copyright © 2026 @klaud.uk`, Repository / Release Notes / User Guide links, runtime versions, keyboard shortcuts reference, and non-intrusive GitHub Releases update checker).
- Feature (Multi-account & Per-Service Controls): added optional per-service **Separate session** (`persist:service-<id>`, bound to `ProxyManager` & WebRTC policy), **Keep tab awake** (`preventHibernation`), and **Custom CSS** injection (`insertCSS`).
- Feature (Privacy & Backup): exposed **Block non-proxied WebRTC UDP** toggle in Settings (applied live) and added secret-free **Export Config** / **Import Config** backup dialogs (`sanitizeConfig` + `stripSecrets`).
- Feature (Window & Docs): persisted window width/height on resize; added [docs/USER_GUIDE.md](docs/USER_GUIDE.md) covering usage, shortcuts, and cascading (jump-host) SSH proxies.
- Feature (Do Not Disturb): global DND toggle in the rail and system tray (`privacy.doNotDisturb`, `Ctrl+Shift+D`) that suppresses native Windows toast notifications while keeping rail unread badges active.
- Feature (Keyboard shortcuts & zoom): `Ctrl+1`–`Ctrl+9` tab switching, `Ctrl+Tab`/`Ctrl+Shift+Tab` cycling, `Ctrl+R`/`F5` reload, `Ctrl+Shift+M` mute, and `Ctrl+=`/`Ctrl+-`/`Ctrl+0` per-service zoom (`0.5`–`2.0`, persisted as `zoomFactor`), handled across both the shell and embedded service views.
- Improvement (Hibernation): auto-hibernation sweep now skips services that are actively playing audio (`webContents.isCurrentlyAudible()`).

## 0.1.2 (2026-11-26) - security fixes and relay hardening
- Fix (Electron 45 secret decryption): `safeStorage.decryptStringAsync` returns `{ shouldReEncrypt, result }` rather than a bare string; `cryptoStore.ts` now unwraps `result`, fixing `AUTH_FAILED` when activating or testing saved SSH/proxy credentials (with unit test in `tests/ssh-auth.test.ts`).
- Fix (SSH tunnel & proxy relay): detached the SOCKS5 handshake `data` listener after header parsing (preventing unbounded buffer retention on uploads) and forwarded pipelined bytes (`sshTunnelManager.ts`), added jump-host `error`/`close` handling and reconnect cleanup, preserved pipelined bytes after `200 Connection Established` in `connectViaUpstream` (`proxyRelay.ts`), and tracked plain-HTTP takeover sockets in `closeAllSockets()`.
- Fix (IPC, startup, & UI): wrapped all config-returning IPC handlers in `sanitizeConfig()`, deferred startup profile activation so `loadRenderer` is not blocked by SSH timeouts, cleaned up active tunnel state on `ssh:remove-host`, updated `serviceOrigin` on service URL edits (`viewManager.ts`), fell back to saved credentials when testing edited SSH host drafts, and fixed the Global Proxy switch thumb alignment (`left-0`) in `ProxyManagerModal.tsx`.
- Packaging: reduced Windows installer and portable executable size via `electron-builder.yml` (`compression: maximum`, `electronLanguages: [en-US]`, and excluding already-bundled renderer packages and source maps from `app.asar`).
- Status: full SonarQube scan of the pre-release tree: 0 bugs, 3 open vulnerability findings (S5144 in src/main/proxyRelay.ts, see below). The free plan has no quality gate on the main branch, so no gate pass is claimed.
- Known and unchanged: the report that v0.1.0 Portable shows no window on the user's PC is NOT confirmed fixed. 0.1.1 added diagnostics (LiteBox-Data/litebox-startup.log); 0.1.2 changes nothing about launching.
- Open findings: SonarQube S5144 (server-side request forgery) x3 in the proxy relay. The relay has to connect to the host and port the browser asks for and to the user-configured upstream proxy, so the finding cannot be removed without breaking a proxy. Not suppressed. Mitigations: per-session authentication, loop guard, port validation, loopback-only listener.
- CI smoke test: window detection now parses PowerShell `ConvertTo-Json` output instead of a regex (fixes the SonarQube super-linear-regex finding), with unit tests (`tests/smokeDetect.test.ts`) including a hidden-process negative case.
- CI smoke test: PowerShell and taskkill are called by absolute system path, not resolved through PATH (SonarQube S4036); `String.raw` for the Windows default path (S7780).
- Hardening: the local proxy relay refuses requests that target its own listener (loop guard) and, assessed for SonarQube S5144 SSRF: it listens on 127.0.0.1 only on an ephemeral port, validates ports, and its upstream host comes from the user's own proxy settings. The relay now requires a per-session random credential (Proxy-Authorization, answered by the app's login handler). Requests without it, or with a wrong one, get 407 (tested). This raises the bar for other programs and web pages but is not a guarantee against every local process; a process running as the same user could still try to obtain the credential from the app. Verified in real Chromium: HTTP and HTTPS/CONNECT browsing through the authenticated relay work. Chromium's implicit loopback bypass is removed for the service session (proxy bypass rule `<-loopback>`), so ALL session traffic, including pages on 127.0.0.1/localhost, goes through the relay and obeys the kill switch, as the specification requires (previously loopback targets skipped the relay and the kill switch). Effect: with a remote proxy active, a service on the user's own 127.0.0.1 is requested through the upstream proxy, not locally. Verified in real Chromium (Electron 45 under Xvfb) with SOCKS5+auth, HTTP+auth and HTTPS+auth upstreams: pages load through each; wrong upstream credentials and the kill switch both block loopback targets (ERR_TUNNEL_CONNECTION_FAILED).
- Dev scripts: log values are JSON-escaped, the HTTP proxy mock only tunnels to loopback (SonarQube S5145/S5144).
- Accessibility: Escape key handled on the Add/Edit/Settings dialogs themselves (SonarQube S1082).
- Tests: new repeatable real-Chromium regression `npm run verify:chromium` (scripts/verify-chromium-relay.mjs + chromium-relay-check.cjs; needs a display, `xvfb-run -a` on Linux). It drives Electron through the shipped relay with direct, SOCKS5, HTTP and HTTPS upstreams, plain HTTP and HTTPS pages, wrong upstream credentials and the kill switch. Not wired into GitHub Actions (the available token cannot push workflow files); run manually. Dev dependency added: esbuild.
- Dependency: Dependabot alert 1 (minimatch 9.0.9, ReDoS-style, medium) was a dev-only transitive dependency of @electron/universal (macOS universal builds). Not in the shipped app. Fixed by pinning @electron/universal 3.0.6 through an npm override.
- Tests: the download-path test no longer assumes POSIX paths (failed on the Windows CI runner for 445d88a).
- Added tests that the proxy relay does not forward the session credential in plain or tunneled requests.
- Security (found by the first full SonarQube scan of the app, affects 0.1.0 and 0.1.1): download file names suggested by a website were joined to the Downloads folder without sanitizing (S2083 path traversal). Names are now reduced to a single safe segment and checked to stay inside Downloads, with tests.

## 0.1.1 (2026-11-26) - diagnostic/hardening update
- Reported: v0.1.0 Portable passed SmartScreen but no window appeared on the user's PC. Root cause not confirmed.
- Added `LiteBox-Data/litebox-startup.log`, error dialogs for startup failures and uncaught exceptions, a 6s show-window fallback, and logging of child/render process loss and load failures.
- A second launch still restores/focuses the running instance; the duplicate exits and logs only.
- Added a Windows smoke-launch step (`scripts/smoke-launch.mjs`, run as `postdist:win`) that fails CI if no LiteBox window appears.
- Removed an accidentally committed dev data folder (`LiteBox-Data/`) from the tree and git-ignored it. It remains in private git history; it held no logins or secrets.
- Release: https://github.com/ctahok/litebox-desktop/releases/tag/v0.1.1

## 0.1.0 (2026-11-25)
- First release: Setup and Portable Windows builds, 41 tests, unsigned (SmartScreen warning expected).
