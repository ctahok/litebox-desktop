/**
 * LiteBox shared types and IPC channel constants.
 * Imported by the main process, preload scripts and the React renderer.
 * No runtime secrets may ever appear in these structures in plaintext;
 * secret fields are always DPAPI-encrypted base64 blobs (see cryptoStore).
 */

export type ThemeMode = 'system' | 'light' | 'dark';

export type ServicePreset = 'whatsapp' | 'telegram' | 'telegram-a' | 'custom';

export interface ServiceTab {
  id: string;
  name: string;
  preset: ServicePreset;
  url: string;
  muted: boolean;
  hibernated: boolean;
  order: number;
  zoomFactor?: number;
  isolatedSession?: boolean;
  preventHibernation?: boolean;
  customCss?: string;
}

/* ---------------------------------- Proxy ---------------------------------- */

export type StandardProxyProtocol = 'socks5' | 'socks4' | 'http' | 'https';

export interface StandardProxyProfile {
  id: string;
  name: string;
  type: 'standard';
  protocol: StandardProxyProtocol;
  host: string;
  port: number;
  username: string | null;
  /** DPAPI-encrypted base64; never plaintext. Always null in renderer snapshots. */
  encryptedPasswordB64: string | null;
  /** True in renderer snapshots when a secret blob is stored. */
  hasPassword?: boolean;
  requiresReauth: boolean;
}

export interface SshTunnelProfile {
  id: string;
  name: string;
  type: 'ssh_tunnel';
  /** References SshHostConfig.id. */
  sshHostId: string;
  /** Always 127.0.0.1; loopback only. */
  localSocksHost: string;
  /** User-configurable local SOCKS5 port, 1024-65535, default 10808. */
  localSocksPort: number;
  autoReconnect: boolean;
}

export type ProxyProfile = StandardProxyProfile | SshTunnelProfile;

export type SshAuthType = 'password' | 'privateKey';
export type SshKeySource = 'inline' | 'file';

export interface SshHostConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: SshAuthType;
  /** DPAPI-encrypted base64; never plaintext. Always null in renderer snapshots. */
  encryptedPasswordB64: string | null;
  keySource: SshKeySource | null;
  /** DPAPI-encrypted base64 inline private key; never plaintext. Always null in renderer snapshots. */
  encryptedPrivateKeyB64: string | null;
  /** Local key file path when keySource === 'file'. */
  privateKeyPath: string | null;
  /** DPAPI-encrypted base64 key passphrase; never plaintext. Always null in renderer snapshots. */
  encryptedPassphraseB64: string | null;
  /** Renderer-snapshot flags for stored secrets. */
  hasPassword?: boolean;
  hasInlineKey?: boolean;
  hasPassphrase?: boolean;
  /** Optional ProxyJump host; references another SshHostConfig.id. */
  jumpHostId: string | null;
  /** TOFU-trusted host key fingerprint, e.g. "SHA256:...". */
  knownHostFingerprint: string | null;
  keepaliveIntervalSec: number;
  requiresReauth: boolean;
}

export interface ProxyConfig {
  enabled: boolean;
  activeProfileId: string | null;
  profiles: ProxyProfile[];
  sshHosts: SshHostConfig[];
}

/* ---------------------------------- Config --------------------------------- */

export interface WindowConfig {
  width: number;
  height: number;
  minimizeToTray: boolean;
  closeToTray: boolean;
  launchOnStartup: boolean;
}

export interface HibernationConfig {
  enabled: boolean;
  /** One of 10, 15, 30, 60, 120. */
  timeoutMinutes: number;
}

export interface PrivacyConfig {
  blockWebRtcNonProxiedUdp: boolean;
  doNotDisturb?: boolean;
}

export interface UpdatesConfig {
  autoUpdate: boolean;
  lastCheckedAt: string | null;
}

export interface AppConfig {
  version: 1;
  theme: ThemeMode;
  window: WindowConfig;
  hibernation: HibernationConfig;
  privacy: PrivacyConfig;
  updates?: UpdatesConfig;
  proxy: ProxyConfig;
  services: ServiceTab[];
}

/* ------------------------------ Runtime status ----------------------------- */

/** Routing state of the embedded loopback relay. */
export type ProxyStatus = 'DIRECT' | 'PROXY_ACTIVE' | 'KILL_SWITCH_LOCKED';

export type TunnelState =
  | 'TUNNEL_STOPPED'
  | 'TUNNEL_CONNECTING'
  | 'TUNNEL_READY'
  | 'TUNNEL_RECONNECTING'
  | 'TUNNEL_DROPPED'
  | 'HOST_KEY_UNKNOWN'
  | 'HOST_KEY_MISMATCH'
  | 'PORT_IN_USE'
  | 'DPAPI_MISMATCH';

/** Structured payload emitted when a host key needs a trust decision. */
export interface HostKeyUnknownPayload {
  sshHostId: string;
  host: string;
  port: number;
  fingerprint: string;
}

export interface VersionInfo {
  app: string;
  electron: string;
  chromium: string;
  node: string;
}

export interface RuntimeInfo {
  isPortable: boolean;
  dataPath: string;
}

/* ------------------------------- IPC contract ------------------------------ */

export const IpcChannels = {
  appGetVersions: 'app:get-versions',
  appGetRuntimeInfo: 'app:get-runtime-info',
  appCheckForUpdates: 'app:check-for-updates',
  updaterGetState: 'updater:get-state',
  updaterCheckAndDownload: 'updater:check-and-download',
  updaterApplyRestart: 'updater:apply-restart',
  eventUpdaterState: 'event:updater-state',
  diagnosticsCollect: 'diagnostics:collect',
  diagnosticsSaveReport: 'diagnostics:save-report',
  diagnosticsCopyReport: 'diagnostics:copy-report',
  diagnosticsOpenCrashFolder: 'diagnostics:open-crash-folder',
  eventOpenFeedback: 'event:open-feedback',
  configGet: 'config:get',
  configUpdate: 'config:update',
  configExport: 'config:export',
  configImport: 'config:import',
  uiSetOverlayOpen: 'ui:set-overlay-open',
  themeSet: 'theme:set',
  servicesSelect: 'services:select',
  servicesAdd: 'services:add',
  servicesUpdate: 'services:update',
  servicesRemove: 'services:remove',
  servicesReorder: 'services:reorder',
  servicesContextMenu: 'services:context-menu',
  eventConfigChanged: 'event:config-changed',
  eventUnreadChanged: 'event:unread-changed',
  eventServiceActivated: 'event:service-activated',
  eventServiceLoadFailed: 'event:service-load-failed',
  eventServiceLoadRecovered: 'event:service-load-recovered',
  eventDownloadDone: 'event:download-done',
  serviceRetry: 'service:retry',
  showInFolder: 'shell:show-in-folder',
  openExternal: 'shell:open-external',
  serviceNotification: 'litebox:service-notification',
  eventEditService: 'event:edit-service',
  proxyGetState: 'proxy:get-state',
  proxyTest: 'proxy:test',
  proxySetEnabled: 'proxy:set-enabled',
  proxyActivateProfile: 'proxy:activate-profile',
  proxyUpsertProfile: 'proxy:upsert-profile',
  proxyRemoveProfile: 'proxy:remove-profile',
  sshHostUpsert: 'ssh:upsert-host',
  sshHostRemove: 'ssh:remove-host',
  sshTrustHostKey: 'ssh:trust-host-key',
  eventProxyState: 'event:proxy-state',
  eventHostKeyPrompt: 'event:host-key-prompt',
} as const;

export interface NewServiceInput {
  name: string;
  preset: ServicePreset;
  url: string;
  isolatedSession?: boolean;
}

export type IpcChannel = (typeof IpcChannels)[keyof typeof IpcChannels];

/**
 * API surface exposed to the React renderer via contextBridge as
 * window.liteboxApi. Main-process handlers are registered per sub-phase;
 * entries without a registered handler yet reject their promise.
 */
export interface ServicePatch {
  name?: string;
  url?: string;
  muted?: boolean;
  hibernated?: boolean;
  isolatedSession?: boolean;
  preventHibernation?: boolean;
  customCss?: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  releaseUrl?: string;
  error?: string;
}

export interface ConfigTransferResult {
  ok: boolean;
  cancelled?: boolean;
  filePath?: string;
  config?: AppConfig;
  error?: string;
}

export type UpdaterPhase = 'idle' | 'checking' | 'downloading' | 'ready' | 'up-to-date' | 'error';

export interface UpdaterState {
  phase: UpdaterPhase;
  currentVersion: string;
  chromiumVersion: string;
  latestVersion?: string;
  progressPercent?: number;
  releaseUrl?: string;
  error?: string;
}

export interface CrashDumpEntry {
  name: string;
  sizeBytes: number;
  mtimeIso: string;
}

export interface DiagnosticBundle {
  generatedAt: string;
  appVersion: string;
  electronVersion: string;
  chromiumVersion: string;
  nodeVersion: string;
  os: string;
  isPortable: boolean;
  proxyStatus: ProxyStatus;
  serviceCount: number;
  blockWebRtcNonProxiedUdp: boolean;
  doNotDisturb: boolean;
  startupLogTail: string;
  crashDumps: CrashDumpEntry[];
  crashDumpsDir: string;
}

export type FeedbackCategory = 'bug' | 'crash' | 'feedback';

export interface FeedbackInput {
  category: FeedbackCategory;
  title: string;
  description: string;
  includeLogs: boolean;
  includeCrashInfo: boolean;
  includeSystemInfo: boolean;
}

export type Unsubscribe = () => void;

export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/* ----------------------------- Proxy management ---------------------------- */

/** Live routing state reported by proxyManager. */
export interface ProxyState {
  status: ProxyStatus;
  enabled: boolean;
  activeProfileId: string | null;
  label: string;
  tunnelState: TunnelState;
  error: string | null;
}

export interface ProxyTestDiagnostics {
  ok: boolean;
  latencyMs?: number;
  exitIp?: string;
  errorCode?: string;
  error?: string;
}

export type ProxyTestRequest =
  | { kind: 'profile'; profileId: string }
  | {
      kind: 'standardDraft';
      draft: {
        protocol: StandardProxyProtocol;
        host: string;
        port: number;
        username?: string | null;
        password?: string | null;
      };
    }
  | { kind: 'sshHost'; sshHostId: string }
  | { kind: 'sshHostDraft'; draft: SshHostDraft };

export interface HostKeyPromptPayload {
  sshHostId: string;
  host: string;
  port: number;
  fingerprint: string;
}

/**
 * Draft payloads for profile/host upserts. Secret fields arrive in
 * plaintext over IPC and are DPAPI-encrypted in the main process before
 * they touch disk; undefined means "keep the stored secret".
 */
export interface StandardProfileDraft {
  type: 'standard';
  id?: string;
  name: string;
  protocol: StandardProxyProtocol;
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
  clearPassword?: boolean;
}

export interface TunnelProfileDraft {
  type: 'ssh_tunnel';
  id?: string;
  name: string;
  sshHostId: string;
  localSocksPort: number;
  autoReconnect: boolean;
}

export type ProxyProfileDraft = StandardProfileDraft | TunnelProfileDraft;

export interface ServiceLoadFailure {
  serviceId: string;
  reason: string;
  errorCode: number;
  url: string;
}

export interface DownloadResult {
  fileName: string;
  savePath: string;
  state: 'completed' | 'interrupted' | 'cancelled';
}

export interface UnreadUpdate {
  serviceId: string;
  count: number;
  total: number;
}

export interface SshHostDraft {
  id?: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: SshAuthType;
  password?: string | null;
  clearPassword?: boolean;
  keySource?: SshKeySource;
  privateKey?: string | null;
  privateKeyPath?: string | null;
  passphrase?: string | null;
  clearPassphrase?: boolean;
  jumpHostId?: string | null;
  keepaliveIntervalSec?: number;
  /** Clears the TOFU-trusted fingerprint. */
  resetKnownHost?: boolean;
}

export interface LiteBoxApi {
  getVersions(): Promise<VersionInfo>;
  getRuntimeInfo(): Promise<RuntimeInfo>;
  checkForUpdates(): Promise<UpdateCheckResult>;
  getUpdaterState(): Promise<UpdaterState>;
  checkAndDownloadUpdate(): Promise<UpdaterState>;
  applyUpdateAndRestart(): Promise<void>;
  onUpdaterStateChanged(listener: (state: UpdaterState) => void): Unsubscribe;
  collectDiagnostics(): Promise<DiagnosticBundle>;
  saveDiagnosticReport(input: FeedbackInput): Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; error?: string }>;
  copyDiagnosticReport(input: FeedbackInput): Promise<void>;
  openCrashDumpsFolder(): Promise<void>;
  onOpenFeedback(listener: () => void): Unsubscribe;
  getConfig(): Promise<AppConfig>;
  updateConfig(patch: DeepPartial<AppConfig>): Promise<AppConfig>;
  exportConfig(): Promise<ConfigTransferResult>;
  importConfig(): Promise<ConfigTransferResult>;
  setOverlayOpen(open: boolean): void;
  setTheme(theme: ThemeMode): void;
  selectService(id: string): void;
  addService(input: NewServiceInput): Promise<AppConfig>;
  updateService(id: string, patch: ServicePatch): Promise<AppConfig>;
  removeService(id: string): Promise<AppConfig>;
  reorderServices(orderedIds: string[]): Promise<AppConfig>;
  /** Opens the native right-click menu for a service tab. */
  showServiceMenu(id: string): void;
  /** Subscribe to config changes pushed from the main process. */
  onConfigChanged(listener: (config: AppConfig) => void): Unsubscribe;
  getUnreadCounts(): Promise<Record<string, number>>;
  onUnreadChanged(listener: (update: UnreadUpdate) => void): Unsubscribe;
  onServiceActivated(listener: (serviceId: string) => void): Unsubscribe;
  onServiceLoadFailed(listener: (failure: ServiceLoadFailure) => void): Unsubscribe;
  onServiceLoadRecovered(listener: (serviceId: string) => void): Unsubscribe;
  onDownloadDone(listener: (result: DownloadResult) => void): Unsubscribe;
  retryService(serviceId: string): Promise<void>;
  showInFolder(savePath: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  /** Fired when the native tab menu asks the shell to open the edit modal. */
  onEditService(listener: (serviceId: string) => void): Unsubscribe;
  getProxyState(): Promise<ProxyState>;
  setProxyEnabled(enabled: boolean): Promise<ProxyState>;
  activateProxyProfile(profileId: string): Promise<ProxyState>;
  upsertProxyProfile(draft: ProxyProfileDraft): Promise<AppConfig>;
  removeProxyProfile(profileId: string): Promise<AppConfig>;
  upsertSshHost(draft: SshHostDraft): Promise<AppConfig>;
  removeSshHost(sshHostId: string): Promise<AppConfig>;
  trustSshHostKey(sshHostId: string, fingerprint: string): Promise<AppConfig>;
  testProxy(request: ProxyTestRequest): Promise<ProxyTestDiagnostics>;
  onProxyStateChanged(listener: (state: ProxyState) => void): Unsubscribe;
  onHostKeyPrompt(listener: (payload: HostKeyPromptPayload) => void): Unsubscribe;
}
