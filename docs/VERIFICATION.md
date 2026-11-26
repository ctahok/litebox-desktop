# Verification Matrix

How LiteBox v0.1.0 was verified. Built and tested on a headless Linux box
(Xvfb + xfwm4 + wmctrl, Electron 45.5.0); Windows-only behavior is explicitly
deferred, never counted as passed.

## Evidence levels

- **vitest** - automated test in `npm test` (41 tests, ~2s total, portable to
  Windows/macOS/Linux; the throwaway CA regenerates via node-forge on any OS).
- **live-Linux** - the real app running, driven through Chrome DevTools
  Protocol and the window manager; screenshots where visual.
- **deferred-Windows** - needs a real Windows desktop; must be re-checked on
  the user's PC. Not counted as passed.

## Phase 1 - Scaffold, storage, shell

| Item | Status | Evidence |
| --- | --- | --- |
| Electron+Vite+React+Tailwind builds; typecheck/lint clean | PASS | `npm run typecheck && npm run lint && npm run build` (0 errors; 2 lint warnings, see Known limitations) |
| Portable vs installed path resolver (PORTABLE_EXECUTABLE_DIR / portable.flag / userData) | PASS | vitest configStore suite uses the resolver against tmp dirs; portable.flag + LiteBox-Data verified live-Linux in dev mode |
| Atomic config writes (tmp + rename), corruption backup to `.corrupt`, version fallback | PASS | vitest `tests/configStore.test.ts` (5 tests) |
| Rail shell, theme toggle (light/dark/system), overlay protocol | PASS live-Linux | screenshots in chat history (phase-1 report); overlay protocol re-verified in 6.1 |

## Phase 2 - Web view engine, tabs

| Item | Status | Evidence |
| --- | --- | --- |
| One shared persistent session, clean Chrome UA, presets | PASS live-Linux | UA checked via CDP; cookie-test service in `persist:shared-apps` |
| Cookie persistence across restart | PASS live-Linux | Max-Age cookies survive relaunch; session cookies do not (Chromium norm). Authenticated WhatsApp/Telegram sessions: deferred-Windows (needs real accounts) |
| Drag-to-reorder persisted after restart | PASS live-Linux | reordered via UI, relaunched, order kept |
| Right-click tab menu (rename/mute/hibernate/remove) | PASS live-Linux | phase-2 report screenshots |
| Hibernation (manual + 60s auto-sweep, never active tab) + wake on select | PASS live-Linux | view destroyed/recreated via CDP checks; RAM claim itself is deferred-Windows (Task Manager) |
| Mute silences audio + indicator | PARTIAL | `setAudioMuted` + badge verified; audible silence deferred-Windows |

## Phase 3 - Relay, SSH tunnel, leak protection

| Item | Status | Evidence |
| --- | --- | --- |
| Relay binds 127.0.0.1 only; DIRECT / PROXY_ACTIVE / KILL_SWITCH_LOCKED | PASS | vitest `tests/proxyRelay.test.ts` (10 tests) + live curl through the running app |
| Full request/response through SOCKS5+RFC1929 auth, HTTP CONNECT+Basic, HTTPS CONNECT+Basic (TLS) | PASS | vitest integration tests with inline upstream servers |
| Wrong credentials fail closed (502/407, no bytes leaked) | PASS | vitest (SOCKS5 wrong-auth 502, HTTP wrong-Basic 407, untrusted TLS cert rejected) |
| Hostname strings forwarded without local DNS (ATYP 0x03) | PASS | vitest asserts upstream received `nonexistent-name.invalid` verbatim |
| Kill switch: instant 503 + socket destroy; `closeAllSockets()` kills keep-alive sockets | PASS | vitest incl. in-flight socket destruction |
| Plain-HTTP path must not half-close the upstream after the request head | PASS | fixed during hardening (raw-socket takeover, bidirectional close propagation); covered by the full-response relay tests |
| DPAPI secret store: encrypt/decrypt roundtrip, mismatch -> reauth (never throw), fail closed when OS encryption unavailable | PASS | vitest `tests/ssh-auth.test.ts` DI seam (fixture cipher; default throws with no OS encryption). Real DPAPI storage/mismatch on Windows: deferred-Windows |
| SSH password / inline key / key+passphrase auth; wrong-secret rejection | PASS | vitest against a real in-process ssh2 mock server (8 auth tests) |
| TOFU host key: unknown -> prompt -> trust -> connect; mismatch fail closed | PASS | vitest `tests/sshTunnelManager.test.ts` + live-Linux UI prompt flow (screenshots, phase-4.1 report) |
| Custom-port local SOCKS5 bind; drop -> TUNNEL_DROPPED + sockets destroyed; stopTunnel releases port | PASS | vitest sshTunnelManager suite |
| Jump-host chaining | PASS live-Linux | tunB profile connects via jump host to second mock sshd; relay answers 200 through the chain |
| WebRTC leak modes | PARTIAL | `webRtcMode` applied to the session + stun/turn interception verified by code path; real UDP/DNS leak behavior deferred-Windows |

## Phase 4 - Manager UI + tester

| Item | Status | Evidence |
| --- | --- | --- |
| Proxy profile manager (standard + ssh-tunnel), SSH host manager with jump host, forms | PASS live-Linux | screenshots lb-41-* (real form screenshots after review fix) |
| Host-key prompt modal with fingerprint, trust -> persisted | PASS live-Linux | TOFU prompt shown, trusted, reconnect silent |
| Status pill states (DIRECT / PROXY ACTIVE / KILL SWITCH) | PASS live-Linux | pill-state screenshots after review fix (clipped-pill fix verified) |
| Live latency + exit-IP tester | PASS live-Linux | tester run against mock chain (exit IP = mock's reported address); real ipify measurement deferred-Windows |
| Live auth-profile activation end-to-end | PARTIAL deferred-Windows | activation with real encrypted blobs needs DPAPI; Linux box has no keyring (safeStorage throws by design). Integration path covered by fixture-cipher tests |

## Phase 5 - Desktop integration

| Item | Status | Evidence |
| --- | --- | --- |
| Tray icon + menu (status line, unread line, proxy toggle, Show/Hide, Quit) | PASS live-Linux | tray under X11; embedded data-URL icons. Native look on Windows deferred |
| Single instance (second instance exits pre-listen, first restored) | PASS live-Linux | real bug found+fixed (pre-ready quit guard); verified via relay-log lines |
| Close-to-tray, minimize-to-tray (hide-on-minimize), --start-minimized | PASS live-Linux | wmctrl evidence; Electron 45 `minimize` has no preventable event (hide-on-minimize instead) |
| Launch on startup | PARTIAL deferred-Windows | `setLoginItemSettings` wired + toggle verified via config; registry write itself deferred-Windows; refused in portable mode |
| Unread badges from page titles, 99+ cap, tray dot | PASS live-Linux | CDP title change `(5) CookieTest` -> badge `5` in DOM (screenshot lb-52), cleared on revert |
| Native notifications forwarded from service pages | PASS live-Linux (receipt) | shim class in page world confirmed via CDP; main-process receipt proven by libnotify attempt. Toast display + click-to-focus + taskbar overlay icon: deferred-Windows |

## Phase 6 - Hardening

| Item | Status | Evidence |
| --- | --- | --- |
| External links: http(s) -> default browser, others denied | PASS live-Linux | CDP `window.open` tests; log lines for open + blocked scheme. Actual browser launch deferred-Windows |
| Downloads -> Downloads folder + "Show in folder" toast | PASS live-Linux | file written, toast in DOM. Explorer opening deferred-Windows |
| Right-click context menu (cut/copy/paste, copy link, save image, spellcheck) | PASS | plain-page popup live-verified (screenshot lb-61-contextmenu); all branches covered by vitest `tests/webIntegration.test.ts` (5 template tests) |
| Kill-switch overlay with reason + Open Proxy Manager + Retry; render-process-gone | PASS live-Linux | screenshot lb-61-killswitch; Retry reloads and clears via recovered event |
| Permission scoping: service permissions only for the service's own origin | PASS | vitest (13 tests): iframe/cross-origin denied, allowlist enforced, custom-site origins |
| Privileged IPC scoping: notification IPC only from the service's own frames | PASS | code + vitest frame-scoping tests |
| safeStorage async migration (Electron 45 deprecations) | PASS live-Linux | boot restored tunnel through async decrypt; relay 200 |
| `npm test` < 15s, 100% pass, Windows-portable | PASS | 41 tests in ~2s on Linux; no Bash/OpenSSL prerequisites (node-forge CA) |

## Phase 7 - Packaging + CI

| Item | Status | Evidence |
| --- | --- | --- |
| electron-builder.yml (NSIS + portable, spec artifact names/options) | PASS (config) | `electron-builder --win --dir` produced `dist/win-unpacked/LiteBox.exe` with embedded icon on Linux |
| Multi-resolution icon.ico / icon.png | PASS | 7 sizes (16-256), visually inspected |
| GitHub Actions workflow (check -> build -> release, permissions, SHA256SUMS) | PASS | Real windows-latest run green: check (typecheck + 41/41 vitest), build (NSIS + portable), release. Run: https://github.com/ctahok/litebox-desktop/actions/runs/45608325070 |
| `npm run dist:win` producing both .exe + checksums | PASS | CI-built on windows-latest, published on release v0.1.0: https://github.com/ctahok/litebox-desktop/releases/tag/v0.1.0 - LiteBox-Setup-0.1.0.exe (123,974,509 B) + LiteBox-Portable-0.1.0.exe (112,757,430 B) + SHA256SUMS.txt. Hashes re-verified after download (2026-11-25): setup `3a89ccc069d05c03a17b7c20df8fa8b83b85452ec24cc62aa0f47aa685982021`, portable `a47cf5e90509659e4e51ed831078a1ec6b9a90e161b4423748057503eb94edbb` - both match SHA256SUMS.txt. Unsigned by design (no certificate); SmartScreen warning on first run is expected. |

## Known limitations (kept visible)

- **2 lint warnings** (`react-hooks/exhaustive-deps` in `ProxyManagerModal.tsx:82`):
  the form-init effect intentionally runs once per profile id; harmless, not
  blocking v0.1.
- **Native module note**: ssh2's optional `cpu-features` cannot cross-compile;
  `npmRebuild: false` is set and CI installs Windows-native modules. If a future
  dependency needs a real rebuild, revisit.
- **Unsigned binaries**: SmartScreen warning on first run until a code-signing
  certificate is configured (`CSC_IDENTITY_AUTO_DISCOVERY=false` in CI).
- **Test entry point**: always `npm test` (pretest regenerates the CA and sets
  NODE_EXTRA_CA_CERTS); bare `npx vitest run` fails the TLS test once the CA
  expires (7-day validity by design).

## Deferred-to-Windows checklist (for the user's PC)

1. Real DPAPI storage + cross-machine mismatch -> reauth flow.
2. Live auth-profile activation with encrypted blobs (Linux dev box has no keyring).
3. OS trust-store HTTPS upstream via Electron main (Node env trust hooks are ignored by Electron 45 main process by design).
4. Real WebRTC UDP + DNS leak test.
5. Native frame theming + System-theme OS signal.
6. Real WhatsApp/Telegram authenticated sessions (QR login, persistence, unread, toasts, toast click-to-focus, taskbar overlay icon).
7. Tray icon/menu rendering, native toast display, context-menu native look.
8. Login-item registry write; Task Manager RAM drop from hibernation.
9. External links opening the real default browser; Explorer "Show in folder".
10. Both CI artifacts installed and smoke-tested on the user's PC (installer + portable). Built and hash-verified in CI 2026-11-25; on-device install/launch remains the user's final check.

## v0.1.1 diagnostic/hardening update (2026-11-26)

Reported: v0.1.0 Portable passed SmartScreen but no window appeared on the user's PC. Root cause is NOT confirmed.

- A fresh build of the same source launched on a clean Windows runner (GitHub Actions) and showed a LiteBox window. The original v0.1.0 release asset was only hash-checked against SHA256SUMS.txt; it was never executed on Windows.
- v0.1.1 adds: `LiteBox-Data/litebox-startup.log`, error dialogs for startup failures, a 6s show-window fallback, and a Windows smoke-launch step (`scripts/smoke-launch.mjs`, run by `npm run dist:win`) that fails CI if no window appears.
- Second launches still restore/focus the running instance; the duplicate exits and logs only.
- A generated dev data folder (`LiteBox-Data/`, default config and Chromium caches, no logins or secrets) was committed by mistake in v0.1.0. It is removed from the tree and git-ignored; it remains in the private repo history.
- If launch still fails: check Task Manager and the tray for a hidden LiteBox, wait 60s after first launch (portable exe self-extracts), then read `LiteBox-Data/litebox-startup.log` beside the exe.

### v0.1.1 release evidence (2026-11-26)

Tag v0.1.1 (commit ee41cf9), CI run https://github.com/ctahok/litebox-desktop/actions/runs/45779664236: check, build (typecheck, 41 tests, packaging, Windows smoke launch: window detected, startup log shows `window ready-to-show`) and release all green. The first tag attempt (run 45778245304) failed at packaging because the smoke step swallowed `--publish never`; nothing was published; fixed by running the smoke as `postdist:win`. Release: https://github.com/ctahok/litebox-desktop/releases/tag/v0.1.1. Hashes re-verified after download: portable `83fd7c2e0abfc5ff742ef08167d5f4c918fb0eceb4cf2a511987132574d7698c`, setup `4203cbaac04c7a8e5241b68602202c13280cc2d72196e6839dec91b4d32e6cee`, both match SHA256SUMS.txt. The smoke launch ran on a clean CI runner; launch on the user's own PC is still unverified.

## v0.1.2 security and relay hardening (prepared 2026-11-26, not yet published)

- Findings source: first full SonarQube scan of the app (scanner-run, because automatic analysis could not cover the tree). Baseline on 522de13: 12 vulnerabilities, 3 bugs, security rating E. After the 0.1.2 changes (scan of 438133b): 0 bugs, 3 vulnerabilities (S5144 in `src/main/proxyRelay.ts`, inherent to a proxy, not suppressed). The main branch has no quality gate on the free plan, so no gate pass is claimed.
- Windows CI on the PR head 84e49a5, run https://github.com/ctahok/litebox-desktop/actions/runs/45810126211: check (typecheck, 55 tests) and build (packaging plus Windows smoke launch, `window ready-to-show` in the startup log) green. Release job skipped (not a tag).
- Real-Chromium routing check: `npm run verify:chromium` (needs a display; `xvfb-run -a` on Linux). Verified direct, SOCKS5+auth, HTTP+auth and HTTPS+auth upstreams for plain HTTP and HTTPS pages, wrong upstream credentials blocked, kill switch blocks loopback and other pages, and no `Proxy-Authorization` header reaches the target. Not run on the GitHub runner (the available token cannot push workflow files). SSH tunnel mode reaches the relay as a local SOCKS5 upstream; the SSH tunnel itself is covered by the ssh tests, not by a Chromium run.
- Still unverified: the original report that v0.1.0 Portable showed no window on the user's PC. The smoke launch passes on a clean CI runner. Launch on the user's PC is unconfirmed; ask for `LiteBox-Data\litebox-startup.log` if it still fails.
- Local Windows verification (2026-11-26, `Antigravity` branch): `npm run typecheck`, `npm run lint` (0 errors, 2 pre-existing warnings), `npm test` (6 files, 59/59 tests passing), and `npm run build` all pass. `dist/win-unpacked/LiteBox.exe` launches cleanly (`window ready-to-show` in `litebox-startup.log`) and authenticates saved SSH hosts after the `cryptoStore.ts` fix. Note: on corporate-managed Windows PCs with Defender ASR rule `01443614-CD74-433A-B99E-2ECDC07BFC25`, unsigned executables installed under `%LOCALAPPDATA%\Programs\LiteBox\` are blocked (`Access is denied`, Event ID `1121`) unless code-signed or allowlisted by IT.
