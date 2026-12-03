# LiteBox User Guide

LiteBox combines WhatsApp Web, Telegram Web, and any custom web apps into one desktop window and routes all their traffic through your own SSH tunnel or upstream proxy with a fail-closed kill switch.

---

## 1. Installation & Portable Mode

- **Installer (`LiteBox-Setup-<version>.exe`)**: Installs per-user under `%LOCALAPPDATA%\Programs\LiteBox` and stores data in `%APPDATA%\LiteBox`. Supports **Launch LiteBox on Windows startup** in Settings.
- **Portable (`LiteBox-Portable-<version>.exe`)**: Keeps all configuration, caches, and encrypted credentials in `LiteBox-Data\` next to the executable. Nothing is written to `%APPDATA%` or the Windows Registry.
- **SmartScreen / Defender note**: Releases are currently unsigned. On first run, Windows SmartScreen may show *"More info -> Run anyway"*. On corporate-managed PCs with Defender Attack Surface Reduction (ASR) rules, an unsigned binary in `%LOCALAPPDATA%` may require IT allowlisting or running from a trusted folder.

---

## 2. Managing Services (Tabs)

- **Add a service**: Click **`+`** on the left rail to pick a preset (WhatsApp Web, Telegram Web K, Telegram Web A) or enter any `http://` / `https://` URL. Check **Separate session (multi-account)** if you want to sign in to a second account on the same service (e.g., two WhatsApp or Telegram accounts) without sharing cookies.
- **Reorder**: Drag and drop icons on the left rail.
- **Right-click menu**: Reload tab, Hibernate now / Wake tab, Mute / Unmute audio, Clear site cache, Edit name/URL (also lets you toggle **Separate session**, **Keep tab awake**, or add **Custom CSS**), or Remove service.
- **Tab Hibernation**: Inactive tabs are automatically hibernated after the timeout configured in **Settings** (default: 30 minutes) to free RAM while keeping your login session intact. Tabs actively playing audio (such as voice/video calls) or marked **Keep tab awake** are never auto-hibernated.
- **Settings, Backups, Updates & Bug Reports**: Open **Settings** (gear icon) to configure theme, hibernation, window/startup behavior, **Block non-proxied WebRTC UDP**, secret-free **Export Config / Import Config** backups, or open **About & Shortcuts** to **Update Chromium** (with optional auto-update + restart prompt) or **Report Bug / Feedback** offline (saves a sanitized diagnostic report with startup logs and crash dump metadata).
- **Do Not Disturb (DND)**: Click the **Bell** icon at the bottom of the rail (or press `Ctrl+Shift+D`, or toggle it from the system tray) to silence native Windows toast notifications while keeping unread counters on the rail.

---

## 3. Keyboard Shortcuts

Shortcuts work whether focus is in the LiteBox rail or inside a service page:

| Shortcut | Action |
| --- | --- |
| `Ctrl+1` .. `Ctrl+9` | Switch to service tab 1–9 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Cycle to next / previous service |
| `Ctrl+R` or `F5` | Reload active service |
| `Ctrl+Shift+D` | Toggle Do Not Disturb |
| `Ctrl+Shift+M` | Mute / unmute active service |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / reset (saved per service) |

---

## 4. Proxies, SSH Tunnels & Kill Switch

Open **Proxy Manager** from the network icon at the bottom of the rail (or right-click the status pill at the top of the rail).

### Status Pill Colors
- **Gray (`DIRECT`)**: Global Proxy is OFF; traffic goes directly to the internet.
- **Green (`PROXY` / `TUNNEL`)**: Traffic is routed through the active profile.
- **Amber (`SSH…`)**: SSH tunnel is connecting or reconnecting (kill switch is locked while connecting).
- **Pulsing Red (`LOCKED`)**: Kill switch is engaged — all connections are blocked with `503` and in-flight sockets are destroyed so no traffic can leak.

### Standard Proxies
Supports **SOCKS5**, **SOCKS4a**, **HTTP**, and **HTTPS** proxies with optional username/password authentication. Hostnames are always sent unresolved to the upstream (`Remote DNS: ON`).

### Single-Hop SSH Tunnel
1. Go to **Proxy Manager -> SSH Hosts -> + Add SSH Host**.
2. Enter your server's **Host**, **SSH Port** (default `22`), **Username**, and **Auth Method** (`Password` or `Private Key` — either pasted inline or referenced from a local file, with optional passphrase).
3. Click **Test Connection** to verify reachability and exit IP. On first connection, LiteBox prompts you to verify and trust the server's **SHA-256 host key fingerprint** (TOFU).
4. Switch to **Proxy Profiles -> + Add Proxy Profile**, choose **SSH Tunnel (Local SOCKS5)**, select your SSH host, pick a **Local SOCKS5 Port** (default `10808`), and click **Activate**.

---

## 5. Cascading Proxies (Jump Hosts / Multi-Hop SSH)

LiteBox supports **ProxyJump-style cascading SSH tunnels**, where your connection hops through one or more intermediate bastion/jump hosts before reaching the final exit server:

```
LiteBox (127.0.0.1:10808)
   └─► Bastion / Jump Host A (SSH)
         └─► Exit / Target Host B (SSH via forwardOut)
               └─► Internet (WhatsApp / Telegram)
```

### How to Configure a Cascading SSH Tunnel
1. **Add the Jump Host first**:
   - In **SSH Hosts**, create **Host A (Bastion)** with its host, port, username, and credentials.
   - Click **Test Connection** and trust its host key fingerprint.
2. **Add the Exit Host**:
   - Create **Host B (Exit)** with its own host, port, username, and credentials.
   - In the **Jump Host (optional)** dropdown, select **Host A (Bastion)**.
   - Click **Test Connection** — LiteBox connects to Host A, opens an in-tunnel `direct-tcpip` (`forwardOut`) channel to Host B, verifies Host B's fingerprint, and reports Host B's exit IP.
3. *(Optional)* **Multi-hop chains**: You can chain **Host C -> Jump Host B -> Jump Host A** in configuration; LiteBox automatically detects and rejects circular jump chains.
4. **Create & Activate the Profile**:
   - In **Proxy Profiles**, create an **SSH Tunnel** profile pointing to **Host B (Exit)** and click **Activate**.

### Sharing the Local SOCKS5 Port with Other Apps
When an SSH Tunnel profile is active, LiteBox exposes a local SOCKS5 listener on `127.0.0.1:<localSocksPort>` (default `10808`). You can click the **Copy** icon next to the address in Proxy Manager to point other local tools at the same tunnel. *(Note: the local SOCKS5 port accepts unauthenticated connections from localhost processes so other tools can use it, while LiteBox's internal HTTP relay requires per-session auth.)*

---

## 6. Secret Storage & Moving Portable Folders

All proxy passwords, SSH passwords, inline private keys, and key passphrases are encrypted with **Windows DPAPI** (`Electron safeStorage`) before being written to `config.json`.

- Plaintext secrets are never written to disk or sent to the UI.
- Because DPAPI keys are tied to your **Windows user account and machine**, copying `LiteBox-Data\` to another PC or Windows user will not decrypt those secrets. Affected profiles are marked **`RE-AUTH REQUIRED`** and the kill switch locks until you re-enter the credentials.
