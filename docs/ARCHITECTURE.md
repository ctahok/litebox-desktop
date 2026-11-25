# LiteBox Architecture

This document describes how LiteBox is built: processes, modules, data flow,
configuration schema, IPC surface and security model. It is written so that
another coding agent can understand - or rebuild - the app from it.

## 1. Process model

Electron multi-process app:

- **Main process** (`src/main/`) - owns everything privileged: config, secrets,
  SSH tunnel, proxy relay, tray, session policies, downloads, window management.
- **Shell renderer** (`src/renderer/`) - the React UI (rail, modals, overlays).
  Loads from a local file, `contextIsolation: true`, `nodeIntegration: false`,
  `sandbox: true`. Reaches main only through the `shellPreload` bridge.
- **Service views** - one `WebContentsView` per service, all sharing a single
  persistent session `persist:shared-apps` (so cookies/logins survive restarts
  and services share nothing else with the shell). Each view runs
  `servicePreload`, sandboxed with context isolation.

The views attach over the shell's right-hand viewport (68 px rail on the left).
Whenever any React layer must render above the viewport (a modal, or the
kill-switch overlay), the active view is **detached**; it re-attaches only when
all React layers are closed. The renderer owns this decision in one declarative
effect (`App.tsx`: `overlayOpen = anyModalOpen || failureOverlayOpen`) and sends
`ui:set-overlay-open` to main, which attaches/detaches in `viewManager`.

## 2. Main-process modules

| Module | Responsibility |
| --- | --- |
| `index.ts` | Composition root: window creation, all `ipcMain` handlers, tray wiring, notification routing, startup flags (`--start-minimized`), single-instance lock, quit semantics. |
| `paths.ts` | Portable vs installed storage resolution. Portable mode: `PORTABLE_EXECUTABLE_DIR` env (electron-builder portable) or a `portable.flag` marker beside the exe / in cwd during dev; data goes to `./LiteBox-Data` via `app.setPath('userData', ...)`. Otherwise `app.getPath('userData')`. |
| `configStore.ts` | `ConfigStore`: atomic writes (tmp file + rename), corruption recovery (renames the broken file to `.corrupt`, boots defaults), schema-version check, `mergeWithDefaults`. `updateConfig` is the renderer path and passes through `stripSecrets` (drops `encryptedPasswordB64`, `encryptedPrivateKeyB64`, `encryptedPassphraseB64` anywhere in the patch); `updateTrusted` is the main-only path that may carry secret blobs. `sanitizeConfig` strips blobs from the renderer snapshot and replaces them with `has*` flags. |
| `cryptoStore.ts` | Secret encryption. Default cipher is Electron `safeStorage` (DPAPI on Windows) via the **async** API (`encryptStringAsync` / `decryptStringAsync`). `encryptSecret` throws when OS encryption is unavailable (fail closed; zero plaintext can ever be persisted). `decryptSecret` never throws: an undecryptable blob returns `{ ok:false, reason:'DPAPI_MISMATCH' }` so callers mark the profile `requiresReauth` and lock the kill switch. `initSecretCipher` is a test-only DI seam; application code never calls it. |
| `proxyRelay.ts` | Loopback HTTP-proxy relay (`ProxyRelay`). Listens on 127.0.0.1, random port. States: `DIRECT`, `PROXY_ACTIVE`, `KILL_SWITCH_LOCKED`. Handles CONNECT (raw tunnel) and plain-HTTP absolute-URI proxying (raw-socket takeover after the request head; half-close propagation both ways - many servers tear down on FIN and would eat responses). Every state transition calls `closeAllSockets()`: every tracked socket is destroyed instantly (the kill-switch guarantee). Kill switch: CONNECT gets a bare 503, plain HTTP gets a small branded HTML 503 page. |
| `proxyManager.ts` | Orchestrates relay + upstream + SSH tunnel from config profiles. Builds `RelayUpstream` objects, decrypts secrets on activation, maps decrypt failures to `requiresReauth` + kill switch, runs connectivity tests (`proxyTester.ts`, `httpProbe.ts`), emits `ProxyState` to the renderer and tray. |
| `sshTunnelManager.ts` | ssh2 client engine. Password, inline private key, and key+passphrase auth. Optional jump host (connects through `forwardOut`). Local SOCKS5 server on a configurable port: ATYP 0x03 domain requests forward the **hostname string** through `direct-tcpip` so DNS resolves remotely, never locally (leak rule). Host-key verification is TOFU: unknown fingerprint emits `hostKeyUnknown` and fails; stored mismatch emits `hostKeyMismatch` and fails closed. Server death destroys channels/sockets and emits state `TUNNEL_DROPPED`; auto-reconnect is optional and always re-locks the kill switch while down. Fingerprints are computed by hashing the raw host key to OpenSSH `SHA256:<base64>` form (ssh2's `hostHash` hex output is not used). |
| `viewManager.ts` | Owns the service views: creation (with `servicePreload`), attach/detach over the viewport, bounds sync, 60-second idle auto-hibernate sweep (never the active tab), unread counting from page titles (`(3) WhatsApp` -> 3, capped 999), permission handler, download handler, external-link guard, context menu, load-failure detection. |
| `webIntegration.ts` | Phase-6 web hardening as pure, unit-tested policy functions plus their installers: `buildContextMenuTemplate`, `shouldAllowServicePermission`, `isServiceFrame`, `serviceOriginOf`, `installWindowOpenGuard`, `installContextMenu`, `installLoadFailureGuard`, `installDownloadHandler`. |
| `trayManager.ts` | Tray icon (embedded 16x16 data-URL PNGs, normal + unread-dot variants), menu with live status line, unread line, proxy toggle, Show/Hide, Quit. `TrayManager.unreadIcon()` also feeds the Windows taskbar overlay icon. |

## 3. Preloads and IPC

- `shellPreload.ts` exposes `window.liteboxApi` (typed in `src/shared/types.ts`
  as `LiteBoxApi`). Every channel name lives in `IpcChannels` in the same file -
  34 channels covering config get/update, service CRUD/reorder/select, proxy
  state/enable/activate/upsert/remove/test, SSH host upsert/remove/trust-key,
  retry, show-in-folder, and the `event:*` pushes (config changed, unread,
  proxy state, host-key prompt, service activated, load failed/recovered,
  download done).
- `servicePreload.ts` is deliberately minimal: a contextBridge function
  `__liteboxNotify` plus a `webFrame.executeJavaScript` patch that replaces the
  page-world `Notification` class with a shim forwarding `title/body/tag` over
  `litebox:service-notification`. Permission prompts are pre-answered "granted"
  by the shim; the real gate is the main-process permission handler.

### Privileged-IPC scoping rules (enforced, regression-tested)

1. `litebox:service-notification` is accepted only when `event.sender` is a
   known service view **and** `event.senderFrame.url`'s origin equals that
   service's configured origin (`isServiceFrame`). A third-party iframe inside
   a service page cannot spoof toasts.
2. The session permission handler grants `notifications`, `media`,
   `clipboard-read`, `clipboard-sanitized-write` only when the requesting
   frame's origin equals the owning service's configured origin
   (`shouldAllowServicePermission`); every other permission name is denied,
   even same-origin; non-http(s) and unknown webContents are denied.
3. The shell's config/service/proxy/SSH IPC exists only on the shell preload;
   service views never receive it.
4. `config:update` cannot write secret blobs (`stripSecrets`); secrets change
   only through the dedicated upsert handlers in main.

## 4. Configuration schema (`config.json`)

```jsonc
{
  "version": 1,
  "theme": "system" | "light" | "dark",
  "window": {
    "closeToTray": true,
    "minimizeToTray": false,
    "startMinimized": false,
    "launchOnStartup": false
  },
  "hibernation": { "enabled": true, "timeoutMinutes": 15 },
  "services": [
    {
      "id": "uuid", "name": "WhatsApp", "preset": "whatsapp|telegram|custom",
      "url": "https://...", "order": 0, "muted": false, "hibernated": false
    }
  ],
  "proxy": {
    "enabled": false,
    "activeProfileId": "uuid|null",
    "webRtcMode": "default|restricted|blocked",
    "profiles": [
      {
        "id": "uuid", "name": "...", "type": "standard|ssh-tunnel",
        // standard: protocol socks5|socks4|http|https, host, port,
        //           username?, encryptedPasswordB64?, requiresReauth?
        // ssh-tunnel: sshHostId, localSocksPort, autoReconnect
      }
    ],
    "sshHosts": [
      {
        "id": "uuid", "name": "...", "host": "...", "port": 22,
        "username": "...", "jumpHostId": "uuid|null",
        "knownHostFingerprint": "SHA256:...|null",
        "encryptedPasswordB64?": "...", "encryptedPrivateKeyB64?": "...",
        "encryptedPassphraseB64?": "...", "requiresReauth?": true
      }
    ]
  }
}
```

Only base64 DPAPI blobs ever appear in secret fields. The renderer never sees
them (`sanitizeConfig` replaces them with `hasPassword`/`hasPrivateKey`/
`hasPassphrase` flags).

## 5. Traffic flow

```
service view (session persist:shared-apps)
   -> session proxy = http://127.0.0.1:<relayPort>
   -> ProxyRelay
      -> DIRECT                     (kill switch off, no profile)
      -> upstream proxy             (SOCKS5/SOCKS4/HTTP/HTTPS, optional auth)
      -> SSH tunnel local SOCKS5    (ssh-tunnel profile; DNS resolved remotely)
   -> KILL_SWITCH_LOCKED: instant 503 + socket destroy, both protocols
```

DNS-leak rule: hostnames travel as strings all the way to the upstream/SSH
server (`ATYP 0x03`); nothing resolves locally except the upstream's own
address. WebRTC: `webRtcMode` rewrites the session's WebRTC IP handling policy
in main; `blocked` additionally intercepts `stun:`/`turn:` requests.

## 6. Window, tray and lifecycle

- Single instance: `app.requestSingleInstanceLock()` **before** `whenReady`;
  a second instance quits before any listener binds (an early `app.quit()` does
  not cancel `whenReady`, hence the explicit guard).
- Close/minimize-to-tray hide the window (Electron 45 has no preventable
  `minimize` event, so minimize-to-tray hides on the `minimize` event itself).
- `--start-minimized` boots hidden. `launchOnStartup` uses
  `app.setLoginItemSettings` and is refused in portable mode.
- Every send to the shell window is guarded with `isDestroyed()` on both the
  window and its webContents (accessing a destroyed webContents throws).

## 7. Security model summary

- Zero plaintext secrets (DPAPI only, fail closed, no fallbacks, renderer
  patches cannot inject blobs).
- Kill switch destroys sockets on every proxy state transition; upstream auth
  failures are 502 with no byte leakage; host-key mismatch fails closed.
- Views are sandboxed, context-isolated, nodeIntegration off; permission and
  privileged-IPC scoping as in section 3.
- External links: only `http(s)` may leave via `shell.openExternal`;
  `javascript:`, `file:` and everything else is denied.
- The app never relaxes TLS validation. The throwaway test CA in `.test-ca/`
  is a test-harness trust store only, regenerated by `npm run pretest`.
