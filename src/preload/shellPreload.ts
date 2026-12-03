import { contextBridge, ipcRenderer } from 'electron';
import {
  IpcChannels,
  type AppConfig,
  type DeepPartial,
  type FeedbackInput,
  type HostKeyPromptPayload,
  type LiteBoxApi,
  type NewServiceInput,
  type ProxyProfileDraft,
  type ProxyState,
  type ProxyTestRequest,
  type ServicePatch,
  type SshHostDraft,
  type ThemeMode,
  type UpdaterState,
} from '../shared/types';

/**
 * Shell preload: the only bridge between the sandboxed React renderer and
 * the main process. Runs with contextIsolation on and nodeIntegration off;
 * the renderer sees only the whitelisted liteboxApi surface.
 */
const liteboxApi: LiteBoxApi = {
  getVersions: () => ipcRenderer.invoke(IpcChannels.appGetVersions),
  getRuntimeInfo: () => ipcRenderer.invoke(IpcChannels.appGetRuntimeInfo),
  checkForUpdates: () => ipcRenderer.invoke(IpcChannels.appCheckForUpdates),
  getUpdaterState: () => ipcRenderer.invoke(IpcChannels.updaterGetState),
  checkAndDownloadUpdate: () => ipcRenderer.invoke(IpcChannels.updaterCheckAndDownload),
  applyUpdateAndRestart: () => ipcRenderer.invoke(IpcChannels.updaterApplyRestart),
  onUpdaterStateChanged: (listener) => {
    const wrapped = (_event: unknown, state: UpdaterState) => listener(state);
    ipcRenderer.on(IpcChannels.eventUpdaterState, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventUpdaterState, wrapped);
    };
  },
  collectDiagnostics: () => ipcRenderer.invoke(IpcChannels.diagnosticsCollect),
  saveDiagnosticReport: (input: FeedbackInput) =>
    ipcRenderer.invoke(IpcChannels.diagnosticsSaveReport, input),
  copyDiagnosticReport: (input: FeedbackInput) =>
    ipcRenderer.invoke(IpcChannels.diagnosticsCopyReport, input),
  openCrashDumpsFolder: () => ipcRenderer.invoke(IpcChannels.diagnosticsOpenCrashFolder),
  onOpenFeedback: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(IpcChannels.eventOpenFeedback, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventOpenFeedback, wrapped);
    };
  },
  getConfig: () => ipcRenderer.invoke(IpcChannels.configGet),
  updateConfig: (patch: DeepPartial<AppConfig>) =>
    ipcRenderer.invoke(IpcChannels.configUpdate, patch),
  exportConfig: () => ipcRenderer.invoke(IpcChannels.configExport),
  importConfig: () => ipcRenderer.invoke(IpcChannels.configImport),
  setOverlayOpen: (open: boolean) => {
    ipcRenderer.send(IpcChannels.uiSetOverlayOpen, open);
  },
  setTheme: (theme: ThemeMode) => {
    ipcRenderer.send(IpcChannels.themeSet, theme);
  },
  selectService: (id: string) => {
    ipcRenderer.send(IpcChannels.servicesSelect, id);
  },
  addService: (input: NewServiceInput) => ipcRenderer.invoke(IpcChannels.servicesAdd, input),
  updateService: (id: string, patch: ServicePatch) =>
    ipcRenderer.invoke(IpcChannels.servicesUpdate, id, patch),
  removeService: (id: string) => ipcRenderer.invoke(IpcChannels.servicesRemove, id),
  reorderServices: (orderedIds: string[]) =>
    ipcRenderer.invoke(IpcChannels.servicesReorder, orderedIds),
  showServiceMenu: (id: string) => {
    ipcRenderer.send(IpcChannels.servicesContextMenu, id);
  },
  getUnreadCounts: () => ipcRenderer.invoke('litebox:get-unread-counts'),
  onServiceLoadFailed: (listener) => {
    const wrapped = (_event: unknown, failure: unknown) =>
      listener(failure as Parameters<typeof listener>[0]);
    ipcRenderer.on(IpcChannels.eventServiceLoadFailed, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventServiceLoadFailed, wrapped);
    };
  },
  onServiceLoadRecovered: (listener) => {
    const wrapped = (_event: unknown, serviceId: string) => listener(serviceId);
    ipcRenderer.on(IpcChannels.eventServiceLoadRecovered, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventServiceLoadRecovered, wrapped);
    };
  },
  onDownloadDone: (listener) => {
    const wrapped = (_event: unknown, result: unknown) =>
      listener(result as Parameters<typeof listener>[0]);
    ipcRenderer.on(IpcChannels.eventDownloadDone, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventDownloadDone, wrapped);
    };
  },
  retryService: (serviceId) => ipcRenderer.invoke(IpcChannels.serviceRetry, serviceId),
  showInFolder: (savePath) => ipcRenderer.invoke(IpcChannels.showInFolder, savePath),
  openExternal: (url) => ipcRenderer.invoke(IpcChannels.openExternal, url),
  onServiceActivated: (listener) => {
    const wrapped = (_event: unknown, serviceId: string) => listener(serviceId);
    ipcRenderer.on(IpcChannels.eventServiceActivated, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventServiceActivated, wrapped);
    };
  },
  onUnreadChanged: (listener) => {
    const wrapped = (_event: unknown, update: unknown) => listener(update as never);
    ipcRenderer.on(IpcChannels.eventUnreadChanged, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventUnreadChanged, wrapped);
    };
  },
  onConfigChanged: (listener) => {
    const wrapped = (_event: unknown, config: AppConfig) => listener(config);
    ipcRenderer.on(IpcChannels.eventConfigChanged, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventConfigChanged, wrapped);
    };
  },
  onEditService: (listener) => {
    const wrapped = (_event: unknown, serviceId: string) => listener(serviceId);
    ipcRenderer.on(IpcChannels.eventEditService, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventEditService, wrapped);
    };
  },
  getProxyState: () => ipcRenderer.invoke(IpcChannels.proxyGetState),
  setProxyEnabled: (enabled: boolean) => ipcRenderer.invoke(IpcChannels.proxySetEnabled, enabled),
  activateProxyProfile: (profileId: string) =>
    ipcRenderer.invoke(IpcChannels.proxyActivateProfile, profileId),
  upsertProxyProfile: (draft: ProxyProfileDraft) =>
    ipcRenderer.invoke(IpcChannels.proxyUpsertProfile, draft),
  removeProxyProfile: (profileId: string) =>
    ipcRenderer.invoke(IpcChannels.proxyRemoveProfile, profileId),
  upsertSshHost: (draft: SshHostDraft) => ipcRenderer.invoke(IpcChannels.sshHostUpsert, draft),
  removeSshHost: (sshHostId: string) => ipcRenderer.invoke(IpcChannels.sshHostRemove, sshHostId),
  trustSshHostKey: (sshHostId: string, fingerprint: string) =>
    ipcRenderer.invoke(IpcChannels.sshTrustHostKey, sshHostId, fingerprint),
  testProxy: (request: ProxyTestRequest) => ipcRenderer.invoke(IpcChannels.proxyTest, request),
  onProxyStateChanged: (listener) => {
    const wrapped = (_event: unknown, state: ProxyState) => listener(state);
    ipcRenderer.on(IpcChannels.eventProxyState, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventProxyState, wrapped);
    };
  },
  onHostKeyPrompt: (listener) => {
    const wrapped = (_event: unknown, payload: HostKeyPromptPayload) => listener(payload);
    ipcRenderer.on(IpcChannels.eventHostKeyPrompt, wrapped);
    return () => {
      ipcRenderer.removeListener(IpcChannels.eventHostKeyPrompt, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('liteboxApi', liteboxApi);
