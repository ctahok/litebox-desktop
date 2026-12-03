import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, nativeTheme, Notification, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ConfigTransferResult,
  type FeedbackInput,
  type ProxyTestDiagnostics,
  type ProxyTestRequest,
  IpcChannels,
  type AppConfig,
  type DeepPartial,
  type NewServiceInput,
  type ProxyProfileDraft,
  type RuntimeInfo,
  type ServicePatch,
  type ServicePreset,
  type ServiceTab,
  type SshHostConfig,
  type SshHostDraft,
  type StandardProxyProfile,
  type SshTunnelProfile,
  type ThemeMode,
  type UpdateCheckResult,
  type VersionInfo,
} from '../shared/types';
import { getPathInfo, resolvePaths } from './paths';
import { isServiceFrame } from './webIntegration';
import { getConfigStore, sanitizeConfig, stripSecrets } from './configStore';
import { collectDiagnostics, formatDiagnosticReport, trimStartupLog } from './diagnostics';
import { encryptSecret } from './cryptoStore';
import { ProxyManager } from './proxyManager';
import { TrayManager } from './trayManager';
import { UpdaterManager } from './updater';
import { ViewManager } from './viewManager';

/**
 * LiteBox main process entry.
 *
 * Storage mode (portable vs. installed) is resolved synchronously before
 * app.whenReady(); the config store then boots inside the resolved
 * userData directory. The ViewManager owns every embedded WebContentsView.
 */

// Must run before app.whenReady(): decides where userData points.
const pathInfo = resolvePaths();
// Local crash minidumps only (no automatic upload).
crashReporter.start({ submitURL: '', uploadToServer: false });
trimStartupLog(join(pathInfo.dataPath, 'litebox-startup.log'));

/** Set when Quit is chosen from the tray/menu: close/minimize stop trapping. */
let isQuitting = false;
/** Tray reference, created in whenReady; null when the OS has no tray. */
let trayManager: TrayManager | null = null;

// Sub-Phase 5.1: one running instance. A second launch restores the
// existing window (from tray if hidden) and the duplicate quits.
/** Startup diagnostics: a plain log beside the app data so "nothing opens" is never silent. */
function startupLog(message: string): void {
  try {
    mkdirSync(pathInfo.dataPath, { recursive: true });
    appendFileSync(join(pathInfo.dataPath, 'litebox-startup.log'), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Logging must never break startup.
  }
  console.log(`[litebox] ${message}`);
}

function fatal(title: string, detail: string): void {
  startupLog(`FATAL ${title}: ${detail}`);
  try {
    dialog.showErrorBox(title, `${detail}\n\nDetails: ${join(pathInfo.dataPath, 'litebox-startup.log')}`);
  } catch {
    // ignore
  }
}

process.on('uncaughtException', (error) => fatal('LiteBox hit an error', String(error?.stack ?? error)));
process.on('unhandledRejection', (reason) => startupLog(`unhandledRejection: ${String(reason)}`));

startupLog(`start v${app.getVersion()} portable=${pathInfo.isPortable} electron=${process.versions.electron}`);
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  // The running instance restores and focuses its window via 'second-instance'.
  startupLog('another instance holds the lock; asking it to show itself, then exiting');
  app.quit();
}
app.on('child-process-gone', (_e, details) => startupLog(`child-process-gone type=${details.type} reason=${details.reason}`));
app.on('render-process-gone', (_e, _wc, details) => startupLog(`render-process-gone reason=${details.reason}`));

// Zero local DNS leaks (guardrail 3): Chromium never resolves target
// hostnames locally; everything goes through the loopback relay, which
// passes hostname strings to upstreams for remote resolution.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1');
app.commandLine.appendSwitch('disable-features', 'AsyncDns');

const SERVICE_PRESETS: readonly ServicePreset[] = ['whatsapp', 'telegram', 'telegram-a', 'custom'];

function createMainWindow(): BrowserWindow {
  const store = getConfigStore();
  const { width, height } = store.getConfig().window;

  const mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0f1115',
    title: 'LiteBox',
    webPreferences: {
      preload: join(__dirname, '../preload/shellPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  // Safety net: if ready-to-show never fires, show the window anyway.
  const showFallback = setTimeout(() => {
    if (!mainWindow.isDestroyed() && !mainWindow.isVisible() && !process.argv.includes('--start-minimized')) {
      startupLog('ready-to-show did not fire in 6s; showing window anyway');
      mainWindow.show();
    }
  }, 6000);
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => startupLog(`renderer did-fail-load ${code} ${desc}`));
  mainWindow.on('ready-to-show', () => {
    clearTimeout(showFallback);
    startupLog('window ready-to-show');
    // --start-minimized (launch-on-login): stay hidden in the tray.
    if (!process.argv.includes('--start-minimized')) {
      mainWindow.show();
    }
  });

  mainWindow.on('close', (event) => {
    const closeToTray = getConfigStore().getConfig().window.closeToTray;
    if (!isQuitting && closeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  // Electron 45's 'minimize' carries no preventable event: hide right
  // after the minimize, which lands the window in the tray.
  mainWindow.on('minimize', () => {
    if (getConfigStore().getConfig().window.minimizeToTray) {
      mainWindow.hide();
    }
  });

  let resizeTimer: NodeJS.Timeout | null = null;
  mainWindow.on('resize', () => {
    if (mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isMinimized()) {
      return;
    }
    if (resizeTimer) {
      clearTimeout(resizeTimer);
    }
    resizeTimer = setTimeout(() => {
      if (mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isMinimized()) {
        return;
      }
      const [nextWidth, nextHeight] = mainWindow.getSize();
      getConfigStore().updateConfig({ window: { width: nextWidth, height: nextHeight } });
    }, 400);
  });

  return mainWindow;
}

/**
 * Loads the renderer. Must run only AFTER registerIpcHandlers: the
 * renderer's mount calls config:get / proxy:get-state immediately, and a
 * load that wins the race against handler registration leaves the window
 * with empty state (observed: service rail rendered empty).
 */
function loadRenderer(mainWindow: BrowserWindow): void {
  if (process.env['ELECTRON_RENDERER_URL']) {
    // host-resolver-rules only exempts the literal loopback IP.
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'].replace('://localhost', '://127.0.0.1'));
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function isNewerSemver(latest: string, current: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) {
      return (a[i] ?? 0) > (b[i] ?? 0);
    }
  }
  return false;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function notifyConfigChanged(mainWindow: BrowserWindow): void {
  if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send(
    IpcChannels.eventConfigChanged,
    sanitizeConfig(getConfigStore().getConfig()),
  );
}

/* ------------------------- proxy profile upserts ------------------------- */

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

async function upsertSshHost(draft: SshHostDraft): Promise<AppConfig> {
  const store = getConfigStore();
  const config = store.getConfig();
  const name = String(draft?.name ?? '').trim();
  const hostname = String(draft?.host ?? '').trim();
  const username = String(draft?.username ?? '').trim();
  const port = Number(draft?.port);
  if (!name || name.length > 60) {
    throw new Error('A name (1-60 chars) is required.');
  }
  if (!hostname) {
    throw new Error('A host is required.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SSH port must be 1-65535.');
  }
  if (!username) {
    throw new Error('A username is required.');
  }
  if (draft.authType !== 'password' && draft.authType !== 'privateKey') {
    throw new Error('Auth method must be password or privateKey.');
  }
  const existing = draft.id
    ? config.proxy.sshHosts.find((h) => h.id === draft.id)
    : undefined;
  const jumpHostId =
    draft.jumpHostId === undefined ? (existing?.jumpHostId ?? null) : draft.jumpHostId;
  if (jumpHostId && jumpHostId === (existing?.id ?? draft.id)) {
    throw new Error('A host cannot be its own jump host.');
  }
  if (jumpHostId && !config.proxy.sshHosts.some((h) => h.id === jumpHostId)) {
    throw new Error('Jump host not found.');
  }

  let encryptedPasswordB64 = existing?.encryptedPasswordB64 ?? null;
  let requiresReauth = existing?.requiresReauth ?? false;
  if (draft.clearPassword) {
    encryptedPasswordB64 = null;
    requiresReauth = false;
  } else if (typeof draft.password === 'string' && draft.password.length > 0) {
    encryptedPasswordB64 = await encryptSecret(draft.password);
    requiresReauth = false;
  }

  const keySource =
    draft.keySource ?? existing?.keySource ?? (draft.authType === 'privateKey' ? 'inline' : null);
  let encryptedPrivateKeyB64 = existing?.encryptedPrivateKeyB64 ?? null;
  let privateKeyPath = existing?.privateKeyPath ?? null;
  if (keySource === 'file') {
    encryptedPrivateKeyB64 = null;
    privateKeyPath = draft.privateKeyPath ?? privateKeyPath;
  } else if (keySource === 'inline') {
    privateKeyPath = null;
    if (typeof draft.privateKey === 'string' && draft.privateKey.length > 0) {
      encryptedPrivateKeyB64 = await encryptSecret(draft.privateKey);
      requiresReauth = false;
    }
  }

  let encryptedPassphraseB64 = existing?.encryptedPassphraseB64 ?? null;
  if (draft.clearPassphrase) {
    encryptedPassphraseB64 = null;
  } else if (typeof draft.passphrase === 'string' && draft.passphrase.length > 0) {
    encryptedPassphraseB64 = await encryptSecret(draft.passphrase);
  }

  const host: SshHostConfig = {
    id: existing?.id ?? randomUUID(),
    name,
    host: hostname,
    port,
    username,
    authType: draft.authType,
    encryptedPasswordB64,
    keySource,
    encryptedPrivateKeyB64,
    privateKeyPath,
    encryptedPassphraseB64,
    jumpHostId,
    knownHostFingerprint: draft.resetKnownHost
      ? null
      : (existing?.knownHostFingerprint ?? null),
    keepaliveIntervalSec: clamp(
      Number(draft.keepaliveIntervalSec ?? existing?.keepaliveIntervalSec ?? 15),
      5,
      300,
    ),
    requiresReauth,
  };
  const sshHosts = existing
    ? config.proxy.sshHosts.map((h) => (h.id === host.id ? host : h))
    : [...config.proxy.sshHosts, host];
  store.updateTrusted({ proxy: { sshHosts } });
  return sanitizeConfig(store.getConfig());
}

async function upsertProxyProfile(draft: ProxyProfileDraft): Promise<AppConfig> {
  const store = getConfigStore();
  const config = store.getConfig();
  const name = String(draft?.name ?? '').trim();
  if (!name || name.length > 60) {
    throw new Error('A name (1-60 chars) is required.');
  }
  const existing = draft.id
    ? config.proxy.profiles.find((p) => p.id === draft.id)
    : undefined;

  if (draft.type === 'standard') {
    const hostname = String(draft.host ?? '').trim();
    const port = Number(draft.port);
    if (!hostname) {
      throw new Error('A host is required.');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Port must be 1-65535.');
    }
    if (!['socks5', 'socks4', 'http', 'https'].includes(draft.protocol)) {
      throw new Error('Invalid protocol.');
    }
    const previous = existing?.type === 'standard' ? existing : undefined;
    let encryptedPasswordB64 = previous?.encryptedPasswordB64 ?? null;
    let requiresReauth = previous?.requiresReauth ?? false;
    if (draft.clearPassword) {
      encryptedPasswordB64 = null;
      requiresReauth = false;
    } else if (typeof draft.password === 'string' && draft.password.length > 0) {
      encryptedPasswordB64 = await encryptSecret(draft.password);
      requiresReauth = false;
    }
    const profile: StandardProxyProfile = {
      id: existing?.id ?? randomUUID(),
      name,
      type: 'standard',
      protocol: draft.protocol,
      host: hostname,
      port,
      username: draft.username?.trim() || null,
      encryptedPasswordB64,
      requiresReauth,
    };
    const profiles = existing
      ? config.proxy.profiles.map((p) => (p.id === profile.id ? profile : p))
      : [...config.proxy.profiles, profile];
    store.updateTrusted({ proxy: { profiles } });
    return sanitizeConfig(store.getConfig());
  }

  const localSocksPort = Number(draft.localSocksPort);
  if (!Number.isInteger(localSocksPort) || localSocksPort < 1024 || localSocksPort > 65535) {
    throw new Error('Local SOCKS5 port must be 1024-65535.');
  }
  if (!config.proxy.sshHosts.some((h) => h.id === draft.sshHostId)) {
    throw new Error('Choose an SSH host.');
  }
  const tunnelProfile: SshTunnelProfile = {
    id: existing?.id ?? randomUUID(),
    name,
    type: 'ssh_tunnel',
    sshHostId: draft.sshHostId,
    localSocksHost: '127.0.0.1',
    localSocksPort,
    autoReconnect: draft.autoReconnect !== false,
  };
  const profiles = existing
    ? config.proxy.profiles.map((p) => (p.id === tunnelProfile.id ? tunnelProfile : p))
    : [...config.proxy.profiles, tunnelProfile];
  store.updateTrusted({ proxy: { profiles } });
  return sanitizeConfig(store.getConfig());
}

function persistServicePatch(serviceId: string, patch: Partial<ServiceTab>): void {
  const store = getConfigStore();
  store.updateConfig({
    services: store
      .getConfig()
      .services.map((s) => (s.id === serviceId ? { ...s, ...patch } : s)),
  });
}

function registerIpcHandlers(
  mainWindow: BrowserWindow,
  viewManager: ViewManager,
  proxyManager: ProxyManager,
  updater: UpdaterManager,
): void {
  // Shared tab operations: used by both the native context menu and IPC,
  // so IPC-level tests exercise the exact menu code path.
  const applyMute = (serviceId: string, muted: boolean): void => {
    viewManager.setMuted(serviceId, muted);
    persistServicePatch(serviceId, { muted });
    notifyConfigChanged(mainWindow);
  };

  const applyHibernation = (serviceId: string, hibernate: boolean): boolean => {
    if (hibernate) {
      if (!viewManager.hibernateService(serviceId)) {
        return false;
      }
      persistServicePatch(serviceId, { hibernated: true });
    } else {
      persistServicePatch(serviceId, { hibernated: false });
    }
    notifyConfigChanged(mainWindow);
    return true;
  };

  ipcMain.handle(IpcChannels.appGetVersions, (): VersionInfo => {
    return {
      app: app.getVersion(),
      electron: process.versions.electron ?? 'unknown',
      chromium: process.versions.chrome ?? 'unknown',
      node: process.versions.node ?? 'unknown',
    };
  });

  ipcMain.handle(IpcChannels.appGetRuntimeInfo, (): RuntimeInfo => {
    const info = getPathInfo();
    return { isPortable: info.isPortable, dataPath: info.dataPath };
  });

  ipcMain.handle(IpcChannels.appCheckForUpdates, async (): Promise<UpdateCheckResult> => {
    const currentVersion = app.getVersion();
    try {
      const response = await viewManager.getSession().fetch(
        'https://api.github.com/repos/ctahok/litebox-desktop/releases/latest',
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `LiteBox/${currentVersion}`,
          },
          signal: AbortSignal.timeout(6000),
        },
      );
      if (!response.ok) {
        return { ok: false, currentVersion, error: `HTTP ${response.status}` };
      }
      const data = (await response.json()) as { tag_name?: string; html_url?: string };
      const latestVersion = String(data.tag_name ?? '').replace(/^v/i, '');
      const releaseUrl =
        typeof data.html_url === 'string' && isValidHttpUrl(data.html_url)
          ? data.html_url
          : 'https://github.com/ctahok/litebox-desktop/releases';
      if (!latestVersion) {
        return { ok: false, currentVersion, error: 'No release tag found.' };
      }
      return {
        ok: true,
        currentVersion,
        latestVersion,
        updateAvailable: isNewerSemver(latestVersion, currentVersion),
        releaseUrl,
      };
    } catch (err) {
      return {
        ok: false,
        currentVersion,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle(IpcChannels.updaterGetState, () => updater.getState());
  ipcMain.handle(IpcChannels.updaterCheckAndDownload, () => updater.checkAndDownload());
  ipcMain.handle(IpcChannels.updaterApplyRestart, () => {
    isQuitting = true;
    updater.applyAndRestart();
  });

  ipcMain.handle(IpcChannels.diagnosticsCollect, () =>
    collectDiagnostics(proxyManager.getState().status),
  );

  ipcMain.handle(IpcChannels.diagnosticsCopyReport, (_event, input: FeedbackInput): void => {
    const bundle = collectDiagnostics(proxyManager.getState().status);
    clipboard.writeText(formatDiagnosticReport(bundle, input));
  });

  ipcMain.handle(
    IpcChannels.diagnosticsSaveReport,
    async (
      _event,
      input: FeedbackInput,
    ): Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; error?: string }> => {
      const bundle = collectDiagnostics(proxyManager.getState().status);
      const stamp = new Date().toISOString().replaceAll(':', '-').slice(0, 19);
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Save LiteBox Diagnostic Report',
        defaultPath: `litebox-report-${stamp}.md`,
        filters: [
          { name: 'Markdown / Text', extensions: ['md', 'txt'] },
        ],
      });
      if (res.canceled || !res.filePath) {
        return { ok: false, cancelled: true };
      }
      try {
        writeFileSync(res.filePath, formatDiagnosticReport(bundle, input), 'utf8');
        return { ok: true, filePath: res.filePath };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle(IpcChannels.diagnosticsOpenCrashFolder, async (): Promise<void> => {
    const dir = app.getPath('crashDumps');
    mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  });

  ipcMain.handle(IpcChannels.configGet, (): AppConfig => {
    return sanitizeConfig(getConfigStore().getConfig());
  });

  ipcMain.handle(IpcChannels.configUpdate, (_event, patch: DeepPartial<AppConfig>): AppConfig => {
    // Launch-on-startup carries an OS side effect (Sub-Phase 5.1). In
    // portable mode it is refused outright: no Windows Registry writes.
    const requestedLaunch = patch?.window?.launchOnStartup;
    if (requestedLaunch !== undefined) {
      if (pathInfo.isPortable) {
        const stripped = { ...patch, window: { ...patch.window, launchOnStartup: undefined } };
        return sanitizeConfig(getConfigStore().updateConfig(stripped));
      }
      app.setLoginItemSettings({
        openAtLogin: requestedLaunch === true,
        args: ['--start-minimized'],
      });
    }
    const updated = sanitizeConfig(getConfigStore().updateConfig(patch));
    if (patch?.privacy?.doNotDisturb !== undefined) {
      trayManager?.setDnd(Boolean(updated.privacy.doNotDisturb));
    }
    if (patch?.privacy?.blockWebRtcNonProxiedUdp !== undefined) {
      proxyManager.applyWebRtcPolicy();
    }
    return updated;
  });

  ipcMain.handle(IpcChannels.configExport, async (): Promise<ConfigTransferResult> => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export LiteBox Configuration (Secrets Excluded)',
      defaultPath: 'litebox-backup.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) {
      return { ok: false, cancelled: true };
    }
    try {
      const sanitized = sanitizeConfig(getConfigStore().getConfig());
      writeFileSync(result.filePath, JSON.stringify(sanitized, null, 2), 'utf8');
      return { ok: true, filePath: result.filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(IpcChannels.configImport, async (): Promise<ConfigTransferResult> => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import LiteBox Configuration',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, cancelled: true };
    }
    try {
      const raw = readFileSync(result.filePaths[0], 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || parsed['version'] !== 1) {
        return { ok: false, error: 'Invalid or unsupported LiteBox backup file.' };
      }
      const cleanPatch = stripSecrets(parsed) as DeepPartial<AppConfig>;
      if (cleanPatch.proxy?.profiles) {
        cleanPatch.proxy.profiles = cleanPatch.proxy.profiles.map((p) =>
          p && p.type === 'standard' && p.username ? { ...p, requiresReauth: true } : p,
        );
      }
      if (cleanPatch.proxy?.sshHosts) {
        cleanPatch.proxy.sshHosts = cleanPatch.proxy.sshHosts.map((h) =>
          h ? { ...h, requiresReauth: true } : h,
        );
      }
      if (pathInfo.isPortable && cleanPatch.window) {
        cleanPatch.window.launchOnStartup = false;
      }
      const updated = sanitizeConfig(getConfigStore().updateConfig(cleanPatch));
      proxyManager.applyWebRtcPolicy();
      trayManager?.setDnd(Boolean(updated.privacy.doNotDisturb));
      notifyConfigChanged(mainWindow);
      return { ok: true, filePath: result.filePaths[0], config: updated };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.on(IpcChannels.themeSet, (_event, theme: ThemeMode) => {
    if (theme !== 'system' && theme !== 'light' && theme !== 'dark') {
      return;
    }
    nativeTheme.themeSource = theme;
    getConfigStore().updateConfig({ theme });
    console.log(`[litebox] theme=${theme}`);
  });

  // Overlay protocol: while a React modal is open the active
  // WebContentsView is detached so native content never occludes the DOM.
  ipcMain.on(IpcChannels.uiSetOverlayOpen, (_event, open: boolean) => {
    viewManager.setOverlayOpen(open === true);
    console.log(`[litebox] overlay=${open === true ? 'open' : 'closed'}`);
  });

  ipcMain.on(IpcChannels.servicesSelect, (_event, serviceId: string) => {
    const store = getConfigStore();
    const service = store.getConfig().services.find((s) => s.id === serviceId);
    if (service) {
      viewManager.showService(service);
      // Selecting a hibernated tab wakes it (view recreated on demand,
      // session cookies preserved by the persistent partition).
      if (service.hibernated) {
        persistServicePatch(serviceId, { hibernated: false });
        notifyConfigChanged(mainWindow);
      }
    }
  });

  ipcMain.handle(IpcChannels.serviceRetry, (_event, serviceId: string): void => {
    const service = getConfigStore().getConfig().services.find((s) => s.id === serviceId);
    if (service) {
      viewManager.retry(service);
    }
  });

  ipcMain.handle(IpcChannels.showInFolder, (_event, savePath: string): void => {
    if (typeof savePath === 'string' && savePath.length > 0) {
      shell.showItemInFolder(savePath);
    }
  });

  ipcMain.handle(IpcChannels.openExternal, (_event, url: string): void => {
    if (typeof url === 'string' && isValidHttpUrl(url)) {
      void shell.openExternal(url);
    }
  });

  ipcMain.handle(IpcChannels.servicesAdd, (_event, input: NewServiceInput): AppConfig => {
    const name = String(input?.name ?? '').trim();
    const url = String(input?.url ?? '').trim();
    const preset = SERVICE_PRESETS.includes(input?.preset) ? input.preset : 'custom';
    if (!name || name.length > 60) {
      throw new Error('A display name (1-60 chars) is required.');
    }
    if (!isValidHttpUrl(url)) {
      throw new Error('Only http:// and https:// URLs are allowed.');
    }
    const store = getConfigStore();
    const config = store.getConfig();
    const order = config.services.reduce((max, s) => Math.max(max, s.order), -1) + 1;
    const service: ServiceTab = {
      id: randomUUID(),
      name,
      preset,
      url,
      muted: false,
      hibernated: false,
      order,
      isolatedSession: input?.isolatedSession === true,
    };
    store.updateConfig({ services: [...config.services, service] });
    return sanitizeConfig(store.getConfig());
  });

  ipcMain.handle(
    IpcChannels.servicesUpdate,
    (_event, serviceId: string, patch: ServicePatch): AppConfig => {
      const store = getConfigStore();
      const config = store.getConfig();
      const service = config.services.find((s) => s.id === serviceId);
      if (!service) {
        throw new Error('Service not found.');
      }
      const next: ServiceTab = { ...service };
      if (patch.name !== undefined) {
        const name = patch.name.trim();
        if (!name || name.length > 60) {
          throw new Error('A display name (1-60 chars) is required.');
        }
        next.name = name;
      }
      if (patch.url !== undefined) {
        const url = patch.url.trim();
        if (!isValidHttpUrl(url)) {
          throw new Error('Only http:// and https:// URLs are allowed.');
        }
        if (url !== service.url) {
          next.url = url;
          viewManager.loadServiceUrl(serviceId, url);
        }
      }
      if (patch.muted !== undefined) {
        next.muted = patch.muted === true;
        viewManager.setMuted(serviceId, next.muted);
      }
      if (patch.hibernated !== undefined) {
        if (patch.hibernated === true && !service.hibernated) {
          viewManager.hibernateService(serviceId);
        }
        next.hibernated = patch.hibernated === true;
      }
      if (patch.preventHibernation !== undefined) {
        next.preventHibernation = patch.preventHibernation === true;
      }
      if (patch.customCss !== undefined) {
        next.customCss = patch.customCss;
        viewManager.applyCustomCss(serviceId, next.customCss);
      }
      const sessionChanged =
        patch.isolatedSession !== undefined && Boolean(patch.isolatedSession) !== Boolean(service.isolatedSession);
      if (patch.isolatedSession !== undefined) {
        next.isolatedSession = patch.isolatedSession === true;
      }
      store.updateConfig({
        services: config.services.map((s) => (s.id === serviceId ? next : s)),
      });
      if (sessionChanged) {
        viewManager.recreateIfLoaded(next);
      }
      return sanitizeConfig(store.getConfig());
    },
  );

  ipcMain.handle(IpcChannels.servicesRemove, (_event, serviceId: string): AppConfig => {
    const store = getConfigStore();
    const config = store.getConfig();
    viewManager.removeService(serviceId);
    store.updateConfig({ services: config.services.filter((s) => s.id !== serviceId) });
    return sanitizeConfig(store.getConfig());
  });

  ipcMain.handle(IpcChannels.servicesReorder, (_event, orderedIds: string[]): AppConfig => {
    const store = getConfigStore();
    const config = store.getConfig();
    const byId = new Map(config.services.map((s) => [s.id, s]));
    const reordered: ServiceTab[] = [];
    orderedIds.forEach((id, index) => {
      const service = byId.get(id);
      if (service) {
        reordered.push({ ...service, order: index });
        byId.delete(id);
      }
    });
    // Any service missing from the list keeps its place at the end.
    for (const service of byId.values()) {
      reordered.push({ ...service, order: reordered.length });
    }
    store.updateConfig({ services: reordered });
    return sanitizeConfig(store.getConfig());
  });

  ipcMain.handle(IpcChannels.proxyGetState, () => proxyManager.getState());

  ipcMain.handle(IpcChannels.proxySetEnabled, (_event, enabled: boolean) =>
    proxyManager.setEnabled(enabled === true),
  );

  ipcMain.handle(IpcChannels.proxyActivateProfile, (_event, profileId: string) =>
    proxyManager.activateProfile(profileId),
  );

  ipcMain.handle(
    IpcChannels.proxyUpsertProfile,
    async (_event, draft: ProxyProfileDraft): Promise<AppConfig> => upsertProxyProfile(draft),
  );

  ipcMain.handle(
    IpcChannels.proxyRemoveProfile,
    async (_event, profileId: string): Promise<AppConfig> => proxyManager.removeProfile(profileId),
  );

  ipcMain.handle(IpcChannels.sshHostUpsert, async (_event, draft: SshHostDraft): Promise<AppConfig> =>
    upsertSshHost(draft),
  );

  ipcMain.handle(IpcChannels.sshHostRemove, async (_event, sshHostId: string): Promise<AppConfig> => {
    const store = getConfigStore();
    const config = store.getConfig();
    const activeId = proxyManager.getState().activeProfileId;
    const activeProfile = config.proxy.profiles.find((p) => p.id === activeId);
    const removesActive =
      activeProfile?.type === 'ssh_tunnel' && activeProfile.sshHostId === sshHostId;
    if (removesActive) {
      await proxyManager.setEnabled(false);
    }
    const fresh = store.getConfig();
    // Cascade: drop tunnel profiles pointing at the removed host and clear
    // any jump references to it.
    store.updateTrusted({
      proxy: {
        activeProfileId: removesActive ? null : fresh.proxy.activeProfileId,
        sshHosts: fresh.proxy.sshHosts
          .filter((h) => h.id !== sshHostId)
          .map((h) => (h.jumpHostId === sshHostId ? { ...h, jumpHostId: null } : h)),
        profiles: fresh.proxy.profiles.filter(
          (p) => !(p.type === 'ssh_tunnel' && p.sshHostId === sshHostId),
        ),
      },
    });
    return sanitizeConfig(store.getConfig());
  });

  ipcMain.handle(
    IpcChannels.sshTrustHostKey,
    (_event, sshHostId: string, fingerprint: string): AppConfig => {
      const store = getConfigStore();
      const host = store.getConfig().proxy.sshHosts.find((h) => h.id === sshHostId);
      if (!host) {
        throw new Error('SSH host not found.');
      }
      if (!/^SHA256:[A-Za-z0-9+/=]+$/.test(fingerprint)) {
        throw new Error('Invalid fingerprint format.');
      }
      store.updateTrusted({
        proxy: {
          sshHosts: store
            .getConfig()
            .proxy.sshHosts.map((h) => (h.id === sshHostId ? { ...h, knownHostFingerprint: fingerprint } : h)),
        },
      });
      return sanitizeConfig(store.getConfig());
    },
  );

  ipcMain.handle(
    IpcChannels.proxyTest,
    async (_event, request: ProxyTestRequest): Promise<ProxyTestDiagnostics> => {
      switch (request.kind) {
        case 'profile':
          return proxyManager.testProxyProfile(request.profileId);
        case 'standardDraft':
          return proxyManager.testStandardDraft(request.draft);
        case 'sshHost':
          return proxyManager.testSshHost(request.sshHostId);
        case 'sshHostDraft':
          return proxyManager.testSshHostDraft(request.draft);
        default:
          return { ok: false, errorCode: 'TUNNEL_ERROR', error: 'Unknown test request.' };
      }
    },
  );

  ipcMain.on(IpcChannels.servicesContextMenu, (_event, serviceId: string) => {
    const store = getConfigStore();
    const service = store.getConfig().services.find((s) => s.id === serviceId);
    if (!service) {
      return;
    }
    const menu = Menu.buildFromTemplate([
      {
        label: 'Reload tab',
        click: () => viewManager.reloadService(serviceId),
      },
      {
        label: service.hibernated ? 'Wake tab' : 'Hibernate now',
        click: () => {
          if (service.hibernated) {
            applyHibernation(serviceId, false);
            const fresh = getConfigStore()
              .getConfig()
              .services.find((s) => s.id === serviceId);
            if (fresh) {
              viewManager.showService(fresh);
            }
          } else {
            applyHibernation(serviceId, true);
          }
        },
      },
      {
        label: service.muted ? 'Unmute audio' : 'Mute audio',
        click: () => {
          applyMute(serviceId, !service.muted);
        },
      },
      { type: 'separator' },
      {
        label: 'Clear site cache for this service',
        click: () => {
          void (async () => {
            const targetSession = viewManager.getSessionForService(service);
            const origin = new URL(service.url).origin;
            await targetSession.clearStorageData({
              origin,
              storages: ['cachestorage', 'serviceworkers'],
            });
            await targetSession.clearCache();
            viewManager.reloadService(serviceId);
          })();
        },
      },
      {
        label: 'Edit name / URL',
        click: () => {
          if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send(IpcChannels.eventEditService, serviceId);
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Remove service',
        click: () => {
          void (async () => {
            const answer = await dialog.showMessageBox(mainWindow, {
              type: 'warning',
              buttons: ['Remove', 'Cancel'],
              defaultId: 1,
              cancelId: 1,
              title: 'Remove service',
              message: `Remove ${service.name}?`,
              detail: 'The tab is closed and removed from the rail. Site data is kept.',
            });
            if (answer.response === 0) {
              viewManager.removeService(serviceId);
              store.updateConfig({
                services: store.getConfig().services.filter((s) => s.id !== serviceId),
              });
              notifyConfigChanged(mainWindow);
            }
          })();
        },
      },
    ]);
    menu.popup({ window: mainWindow });
  });
}

// app.quit() before 'ready' does NOT cancel whenReady: guard the boot.
if (hasSingleInstanceLock) void app.whenReady().then(async () => {
  try {
    await boot();
  } catch (error) {
    fatal('LiteBox failed to start', String((error as Error)?.stack ?? error));
    app.quit();
  }
});

async function boot(): Promise<void> {
  const store = getConfigStore();
  nativeTheme.themeSource = store.getConfig().theme;
  console.log(
    `[litebox] portable=${pathInfo.isPortable} data=${pathInfo.dataPath} services=${store.getConfig().services.length} theme=${store.getConfig().theme}`,
  );

  const mainWindow = createMainWindow();
  const viewManager = new ViewManager(mainWindow);
  const proxyManager = new ProxyManager(viewManager.getSession());
  viewManager.onSessionCreated = (sess) => {
    void proxyManager.bindSession(sess);
  };
  await proxyManager.init();
  proxyManager.on('state', (state) => {
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.eventProxyState, state);
    }
  });
  proxyManager.on('hostKeyPrompt', (payload) => {
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.eventHostKeyPrompt, payload);
    }
  });
  const updater = new UpdaterManager(viewManager.getSession());
  updater.on('state', (state) => {
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.eventUpdaterState, state);
    }
  });
  registerIpcHandlers(mainWindow, viewManager, proxyManager, updater);
  updater.startAutoCheckSchedule();

  // Sub-Phase 5.2: unread badges (sidebar + tray tooltip/icon + Windows
  // taskbar overlay) and native notifications that focus the right tab.
  ipcMain.handle('litebox:get-unread-counts', () => viewManager.getUnreadCounts());
  viewManager.onUnreadChanged = (update) => {
    trayManager?.setUnreadTotal(update.total);
    if (process.platform === 'win32' && !mainWindow.isDestroyed()) {
      // Taskbar overlay icon: aggregate unread. Icon asset is the same
      // embedded image used by the tray.
      mainWindow.setOverlayIcon(
        update.total > 0 ? TrayManager.unreadIcon() : null,
        update.total > 0 ? `${update.total} unread messages` : '',
      );
    }
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.eventUnreadChanged, update);
    }
  };
    viewManager.onLoadFailure = (failure) => {
      console.log(`[litebox] load failed: ${failure.serviceId} code=${failure.errorCode}`);
      if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(IpcChannels.eventServiceLoadFailed, failure);
      }
    };
    viewManager.onLoadRecovered = (serviceId) => {
      if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(IpcChannels.eventServiceLoadRecovered, serviceId);
      }
    };
    viewManager.onDownloadDone = (result) => {
      if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(IpcChannels.eventDownloadDone, result);
      }
    };

  ipcMain.on(IpcChannels.serviceNotification, (event, payload) => {
    const serviceId = viewManager.serviceIdForContents(event.sender);
    // Privileged view IPC is scoped to the service's own frames; a
    // third-party iframe inside a service page cannot spoof toasts.
    const frameOrigin = viewManager.serviceOriginForContents(event.sender);
    if (
      !serviceId ||
      !frameOrigin ||
      !isServiceFrame(frameOrigin, event.senderFrame?.url ?? '')
    ) {
      return;
    }
    const title = String(payload?.title ?? '').slice(0, 200);
    const body = String(payload?.body ?? '').slice(0, 500);
    if (getConfigStore().getConfig().privacy.doNotDisturb || !title || !Notification.isSupported()) {
      return;
    }
    const toast = new Notification({ title, body, silent: false });
    toast.on('click', () => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.restore();
        mainWindow.focus();
        const service = serviceId
          ? getConfigStore().getConfig().services.find((svc) => svc.id === serviceId)
          : undefined;
        if (service) {
          viewManager.showService(service);
          if (!mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send(IpcChannels.eventServiceActivated, service.id);
          }
        }
      }
    });
    toast.show();
  });

  const toggleDnd = (): void => {
    const next = !getConfigStore().getConfig().privacy.doNotDisturb;
    getConfigStore().updateConfig({ privacy: { doNotDisturb: next } });
    trayManager?.setDnd(next);
    notifyConfigChanged(mainWindow);
  };

  const activateServiceById = (service: ServiceTab): void => {
    viewManager.showService(service);
    if (service.hibernated) {
      persistServicePatch(service.id, { hibernated: false });
      notifyConfigChanged(mainWindow);
    }
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.eventServiceActivated, service.id);
    }
  };

  const handleAppInput = (input: Electron.Input, preventDefault: () => void): void => {
    if (input.type !== 'keyDown' || input.alt) {
      return;
    }
    const mod = input.control || input.meta;
    const key = input.key.toLowerCase();
    if (!mod && input.key === 'F5') {
      const activeId = viewManager.getActiveServiceId();
      if (activeId) {
        preventDefault();
        viewManager.reloadService(activeId);
      }
      return;
    }
    if (!mod) {
      return;
    }
    if (!input.shift && /^[1-9]$/.test(key)) {
      const ordered = [...getConfigStore().getConfig().services].sort((a, b) => a.order - b.order);
      const target = ordered[Number(key) - 1];
      if (target) {
        preventDefault();
        activateServiceById(target);
      }
      return;
    }
    if (key === 'tab') {
      const ordered = [...getConfigStore().getConfig().services].sort((a, b) => a.order - b.order);
      if (ordered.length > 1) {
        preventDefault();
        const activeId = viewManager.getActiveServiceId();
        const idx = ordered.findIndex((s) => s.id === activeId);
        const step = input.shift ? -1 : 1;
        const nextIdx = idx === -1 ? 0 : (idx + step + ordered.length) % ordered.length;
        activateServiceById(ordered[nextIdx]);
      }
      return;
    }
    if (!input.shift && key === 'r') {
      const activeId = viewManager.getActiveServiceId();
      if (activeId) {
        preventDefault();
        viewManager.reloadService(activeId);
      }
      return;
    }
    if (input.shift && key === 'd') {
      preventDefault();
      toggleDnd();
      return;
    }
    if (input.shift && key === 'm') {
      const activeId = viewManager.getActiveServiceId();
      const active = activeId
        ? getConfigStore().getConfig().services.find((s) => s.id === activeId)
        : undefined;
      if (active) {
        preventDefault();
        const muted = !active.muted;
        viewManager.setMuted(active.id, muted);
        persistServicePatch(active.id, { muted });
        notifyConfigChanged(mainWindow);
      }
      return;
    }
    if (key === '=' || key === '+' || key === '-' || key === '0') {
      const activeId = viewManager.getActiveServiceId();
      if (activeId) {
        preventDefault();
        const nextZoom =
          key === '0'
            ? 1
            : viewManager.getZoomFactor(activeId) + (key === '-' ? -0.1 : 0.1);
        const applied = viewManager.setZoomFactor(activeId, nextZoom);
        persistServicePatch(activeId, { zoomFactor: applied });
      }
    }
  };

  viewManager.onInputEvent = handleAppInput;
  mainWindow.webContents.on('before-input-event', (event, input) => {
    handleAppInput(input, () => event.preventDefault());
  });

  loadRenderer(mainWindow);

  app.on('second-instance', () => {
    if (mainWindow.isMinimized() || !mainWindow.isVisible()) {
      mainWindow.show();
    }
    mainWindow.restore();
    mainWindow.focus();
  });

  // System tray (Sub-Phase 5.1). Linux sessions without a StatusNotifier
  // host simply get no tray; the app works identically without it.
  try {
    trayManager = new TrayManager(mainWindow, {
      showWindow: () => {
        mainWindow.show();
        mainWindow.focus();
      },
      hideWindow: () => mainWindow.hide(),
      toggleProxy: () => {
        const enabled = !getConfigStore().getConfig().proxy.enabled;
        void proxyManager.setEnabled(enabled).then((state) => {
          if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.eventProxyState, state);
    }
        });
      },
      toggleDnd,
      openFeedback: () => {
        if (!mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.restore();
          mainWindow.focus();
          if (!mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send(IpcChannels.eventOpenFeedback);
          }
        }
      },
      quit: () => {
        isQuitting = true;
        updater.stop();
        void proxyManager.shutdown().then(() => app.quit());
      },
    });
    trayManager.init();
    trayManager.setDnd(Boolean(store.getConfig().privacy.doNotDisturb));
  } catch (error) {
    console.log('[litebox] tray unavailable:', error instanceof Error ? error.message : error);
    trayManager = null;
  }

  const trayStatusFromState = (state: { status: string; label: string; enabled: boolean }): void => {
    trayManager?.setStatus(
      state.status === 'KILL_SWITCH_LOCKED'
        ? 'Kill Switch LOCKED - all traffic blocked'
        : state.enabled
          ? state.label.toLowerCase().startsWith('ssh')
            ? `SSH Tunnel ON (${state.label.replace(/^ssh tunnel /i, '')})`
            : `Proxy: ${state.label}`
          : 'Proxy: Direct',
      state.enabled,
    );
  };
  proxyManager.on('state', trayStatusFromState);
  trayStatusFromState(proxyManager.getState());

  let shutdownDone = false;
  app.on('before-quit', (event) => {
    isQuitting = true;
    updater.stop();
    trayManager?.destroy();
    if (!shutdownDone) {
      event.preventDefault();
      void proxyManager.shutdown().finally(() => {
        shutdownDone = true;
        app.quit();
      });
    }
  });

  // Auto-hibernation sweep: every 60s, destroy views of tabs idle beyond
  // the configured timeout. The visible tab is never hibernated.
  setInterval(() => {
    const config = getConfigStore().getConfig();
    if (!config.hibernation.enabled) {
      return;
    }
    let changed = false;
    for (const service of config.services) {
      if (
        !service.hibernated &&
        !service.preventHibernation &&
        !viewManager.isActive(service.id) &&
        viewManager.hasView(service.id) &&
        !viewManager.isAudible(service.id) &&
        viewManager.idleSeconds(service.id) >= config.hibernation.timeoutMinutes * 60
      ) {
        if (viewManager.hibernateService(service.id)) {
          getConfigStore().updateConfig({
            services: getConfigStore()
              .getConfig()
              .services.map((s) => (s.id === service.id ? { ...s, hibernated: true } : s)),
          });
          changed = true;
        }
      }
    }
    if (changed) {
      notifyConfigChanged(mainWindow);
    }
  }, 60_000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
