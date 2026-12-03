import { useCallback, useEffect, useState } from 'react';
import { Box } from 'lucide-react';
import Sidebar from './components/Sidebar';
import SettingsModal from './components/SettingsModal';
import AddServiceModal from './components/AddServiceModal';
import EditServiceModal from './components/EditServiceModal';
import { KillSwitchOverlay } from './components/KillSwitchOverlay';
import type {
  AppConfig,
  HibernationConfig,
  HostKeyPromptPayload,
  ProxyState,
  ServiceTab,
  DownloadResult,
  ThemeMode,
  UpdaterState,
  VersionInfo,
} from '../shared/types';
import ProxyManagerModal from './components/ProxyManagerModal';
import HostKeyPromptModal from './components/HostKeyPromptModal';
import FeedbackModal from './components/FeedbackModal';

function applyThemeClass(theme: ThemeMode): void {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else if (theme === 'light') {
    root.classList.remove('dark');
  } else {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.classList.toggle('dark', prefersDark);
  }
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [versions, setVersions] = useState<VersionInfo | null>(null);
  const [activeServiceId, setActiveServiceId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addServiceOpen, setAddServiceOpen] = useState(false);
  const [editServiceId, setEditServiceId] = useState<string | null>(null);
  const [proxyState, setProxyState] = useState<ProxyState>({
    status: 'DIRECT',
    enabled: false,
    activeProfileId: null,
    label: 'Direct',
    tunnelState: 'TUNNEL_STOPPED',
    error: null,
  });
  const [proxyManagerOpen, setProxyManagerOpen] = useState(false);
  const [isPortable, setIsPortable] = useState(false);
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [loadFailures, setLoadFailures] = useState<Record<string, string>>({});
  const [downloadToast, setDownloadToast] = useState<DownloadResult | null>(null);
  const [hostKeyPrompt, setHostKeyPrompt] = useState<HostKeyPromptPayload | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [updaterState, setUpdaterState] = useState<UpdaterState>({
    phase: 'idle',
    currentVersion: '',
    chromiumVersion: '',
  });
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);

  // Single owner of the native overlay protocol: the WebContentsView is
  // detached whenever any React layer (modal or kill-switch overlay) needs
  // to render above the viewport, and re-attached only when all are closed.
  const anyModalOpen = Boolean(
    settingsOpen || addServiceOpen || proxyManagerOpen || editServiceId || hostKeyPrompt || feedbackOpen,
  );
  const failureOverlayOpen = Boolean(activeServiceId && loadFailures[activeServiceId]);
  useEffect(() => {
    window.liteboxApi.setOverlayOpen(anyModalOpen || failureOverlayOpen);
  }, [anyModalOpen, failureOverlayOpen]);

  useEffect(() => {
    window.liteboxApi.getConfig().then(setConfig).catch(() => setConfig(null));
    window.liteboxApi.getVersions().then(setVersions).catch(() => setVersions(null));
    const offConfig = window.liteboxApi.onConfigChanged((next) => {
      setConfig(next);
      setActiveServiceId((active) =>
        active && !next.services.some((s) => s.id === active) ? null : active,
      );
    });
    const offEdit = window.liteboxApi.onEditService((serviceId) => {
      setEditServiceId(serviceId);
    });
    window.liteboxApi.getProxyState().then(setProxyState).catch(() => undefined);
    window.liteboxApi
      .getRuntimeInfo()
      .then((info) => setIsPortable(info.isPortable))
      .catch(() => undefined);
    const offProxy = window.liteboxApi.onProxyStateChanged(setProxyState);
    const offHostKey = window.liteboxApi.onHostKeyPrompt(setHostKeyPrompt);
    window.liteboxApi.getUnreadCounts().then(setUnreadCounts).catch(() => undefined);
    const offUnread = window.liteboxApi.onUnreadChanged((update) => {
      setUnreadCounts((prev) => ({ ...prev, [update.serviceId]: update.count }));
    });
    const offLoadFailed = window.liteboxApi.onServiceLoadFailed((failure) => {
      setLoadFailures((prev) => ({ ...prev, [failure.serviceId]: failure.reason }));
    });
    const offLoadRecovered = window.liteboxApi.onServiceLoadRecovered((serviceId) => {
      setLoadFailures((prev) => {
        const next = { ...prev };
        delete next[serviceId];
        return next;
      });
    });
    const offDownload = window.liteboxApi.onDownloadDone((result) => {
      setDownloadToast(result);
      window.setTimeout(() => setDownloadToast(null), 8000);
    });
    const offActivated = window.liteboxApi.onServiceActivated((serviceId) => {
      // Notification click routed from main: mirror a normal tab select.
      setActiveServiceId(serviceId);
      window.liteboxApi.selectService(serviceId);
    });
    window.liteboxApi.getUpdaterState().then(setUpdaterState).catch(() => undefined);
    const offUpdater = window.liteboxApi.onUpdaterStateChanged((next) => {
      setUpdaterState(next);
      if (next.phase === 'ready') {
        setUpdateBannerDismissed(false);
      }
    });
    const offFeedback = window.liteboxApi.onOpenFeedback(() => setFeedbackOpen(true));
    return () => {
      offConfig();
      offEdit();
      offProxy();
      offHostKey();
      offUnread();
      offActivated();
      offLoadFailed();
      offLoadRecovered();
      offDownload();
      offUpdater();
      offFeedback();
    };
  }, []);

  const theme: ThemeMode = config?.theme ?? 'system';

  useEffect(() => {
    applyThemeClass(theme);
    if (theme !== 'system') {
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyThemeClass('system');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [theme]);

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  const openAddService = useCallback(() => {
    setAddServiceOpen(true);
  }, []);

  const closeAddService = useCallback(() => {
    setAddServiceOpen(false);
  }, []);

  const selectService = useCallback((id: string) => {
    setActiveServiceId(id);
    // A failed tab keeps its overlay when re-selected; only Retry or a
    // successful navigation (eventServiceLoadRecovered) clears it.
    window.liteboxApi.selectService(id);
  }, []);

  const reorderService = useCallback(
    (draggedId: string, targetId: string) => {
      setConfig((prev) => {
        if (!prev) {
          return prev;
        }
        const ordered = [...prev.services].sort((a, b) => a.order - b.order);
        const from = ordered.findIndex((s) => s.id === draggedId);
        const to = ordered.findIndex((s) => s.id === targetId);
        if (from < 0 || to < 0) {
          return prev;
        }
        const [moved] = ordered.splice(from, 1);
        ordered.splice(to, 0, moved);
        const reordered = ordered.map((s, index) => ({ ...s, order: index }));
        void window.liteboxApi
          .reorderServices(reordered.map((s) => s.id))
          .then(setConfig)
          .catch(() => undefined);
        return { ...prev, services: reordered };
      });
    },
    [],
  );

  const changeHibernation = useCallback((patch: Partial<HibernationConfig>) => {
    setConfig((prev) =>
      prev ? { ...prev, hibernation: { ...prev.hibernation, ...patch } } : prev,
    );
    void window.liteboxApi.updateConfig({ hibernation: patch }).catch(() => undefined);
  }, []);

  const changeTheme = useCallback((next: ThemeMode) => {
    applyThemeClass(next);
    setConfig((prev) => (prev ? { ...prev, theme: next } : prev));
    window.liteboxApi.setTheme(next);
  }, []);

  return (
    <div className="flex h-screen w-screen bg-neutral-100 dark:bg-neutral-950">
      <Sidebar
        services={config?.services ?? []}
        activeServiceId={activeServiceId}
        proxyState={proxyState}
        unreadCounts={unreadCounts}
        webRtcBlock={config?.privacy.blockWebRtcNonProxiedUdp ?? true}
        doNotDisturb={config?.privacy.doNotDisturb ?? false}
        onToggleProxy={() => {
          void window.liteboxApi
            .setProxyEnabled(!proxyState.enabled)
            .then(setProxyState)
            .catch(() => undefined);
        }}
        onToggleDnd={() => {
          const next = !(config?.privacy.doNotDisturb ?? false);
          setConfig((prev) =>
            prev ? { ...prev, privacy: { ...prev.privacy, doNotDisturb: next } } : prev,
          );
          void window.liteboxApi
            .updateConfig({ privacy: { doNotDisturb: next } })
            .then(setConfig)
            .catch(() => undefined);
        }}
        onSelectService={selectService}
        onAddService={openAddService}
        onOpenProxyManager={() => {
          setProxyManagerOpen(true);
        }}
        onOpenSettings={openSettings}
        onServiceMenu={(id) => window.liteboxApi.showServiceMenu(id)}
        onReorderService={reorderService}
      />

      <main className="relative flex-1">
        {activeServiceId && loadFailures[activeServiceId] && (
          <KillSwitchOverlay
            reason={loadFailures[activeServiceId]}
            onOpenProxyManager={() => {
              setProxyManagerOpen(true);
            }}
            onRetry={() => {
              const id = activeServiceId;
              setLoadFailures((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
              });
              void window.liteboxApi.retryService(id);
            }}
          />
        )}
        {updaterState.phase === 'ready' && !updateBannerDismissed && (
          <div className="absolute bottom-4 left-4 z-20 flex items-center gap-3 rounded-lg border border-sky-400/60 bg-white px-4 py-2.5 shadow-lg dark:border-sky-600/60 dark:bg-neutral-800">
            <span className="text-xs font-medium text-neutral-800 dark:text-neutral-100">
              Chromium &amp; security update v{updaterState.latestVersion} is ready.
            </span>
            <button
              type="button"
              onClick={() => void window.liteboxApi.applyUpdateAndRestart()}
              className="rounded bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500"
            >
              Restart Now
            </button>
            <button
              type="button"
              onClick={() => setUpdateBannerDismissed(true)}
              className="text-xs text-neutral-500 hover:underline dark:text-neutral-400"
            >
              Later
            </button>
          </div>
        )}
        {downloadToast && (
          <div className="absolute bottom-4 right-4 z-20 flex items-center gap-3 rounded-lg border border-neutral-300 bg-white px-4 py-3 shadow-lg dark:border-neutral-700 dark:bg-neutral-800">
            <span className="max-w-56 truncate text-sm text-neutral-700 dark:text-neutral-200">
              {downloadToast.state === 'completed'
                ? `Downloaded ${downloadToast.fileName}`
                : `Download ${downloadToast.state}: ${downloadToast.fileName}`}
            </span>
            {downloadToast.state === 'completed' && (
              <button
                type="button"
                className="text-sm font-medium text-sky-600 hover:underline dark:text-sky-400"
                onClick={() => void window.liteboxApi.showInFolder(downloadToast.savePath)}
              >
                Show in folder
              </button>
            )}
          </div>
        )}
        <div className="flex h-full items-center justify-center">
          <div className="flex w-80 flex-col items-center gap-4 rounded-xl border border-neutral-300 bg-white p-8 shadow-lg dark:border-neutral-700 dark:bg-neutral-800">
            <div className="flex items-center gap-2">
              <Box className="h-8 w-8 text-sky-500" aria-hidden />
              <h1 className="text-2xl font-semibold tracking-tight text-neutral-800 dark:text-neutral-100">
                LiteBox
              </h1>
            </div>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {activeServiceId ? 'Tab is hibernated — click it on the rail to wake' : 'Select a service'}
            </p>
            {versions && (
              <dl className="w-full space-y-1 text-sm text-neutral-800 dark:text-neutral-100">
                {(
                  [
                    ['App', versions.app],
                    ['Electron', versions.electron],
                    ['Chromium', versions.chromium],
                    ['Node', versions.node],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="flex justify-between">
                    <dt className="text-neutral-500 dark:text-neutral-400">{label}</dt>
                    <dd className="font-mono">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </div>
      </main>

      {settingsOpen && config && (
        <SettingsModal
          theme={theme}
          hibernation={config.hibernation}
          windowConfig={config.window}
          privacy={config.privacy}
          updates={config.updates ?? { autoUpdate: true, lastCheckedAt: null }}
          updaterState={updaterState}
          isPortable={isPortable}
          versions={versions}
          onThemeChange={changeTheme}
          onHibernationChange={changeHibernation}
          onWindowChange={(patch) => {
            setConfig((prev) =>
              prev ? { ...prev, window: { ...prev.window, ...patch } } : prev,
            );
            void window.liteboxApi.updateConfig({ window: patch }).catch(() => undefined);
          }}
          onPrivacyChange={(patch) => {
            setConfig((prev) =>
              prev ? { ...prev, privacy: { ...prev.privacy, ...patch } } : prev,
            );
            void window.liteboxApi.updateConfig({ privacy: patch }).catch(() => undefined);
          }}
          onUpdatesChange={(patch) => {
            setConfig((prev) =>
              prev
                ? {
                    ...prev,
                    updates: {
                      ...(prev.updates ?? { autoUpdate: true, lastCheckedAt: null }),
                      ...patch,
                    },
                  }
                : prev,
            );
            void window.liteboxApi.updateConfig({ updates: patch }).catch(() => undefined);
          }}
          onOpenFeedback={() => {
            setSettingsOpen(false);
            setFeedbackOpen(true);
          }}
          onConfigImported={setConfig}
          onClose={closeSettings}
        />
      )}
      {feedbackOpen && <FeedbackModal onClose={() => setFeedbackOpen(false)} />}
      {editServiceId &&
        (() => {
          const service: ServiceTab | undefined = config?.services.find(
            (s) => s.id === editServiceId,
          );
          if (!service) {
            return null;
          }
          return (
            <EditServiceModal
              service={service}
              onSaved={setConfig}
              onClose={() => {
                setEditServiceId(null);
              }}
            />
          );
        })()}
      {proxyManagerOpen && config && (
        <ProxyManagerModal
          config={config}
          proxyState={proxyState}

          onConfigChanged={setConfig}
          onProxyStateChanged={setProxyState}
          onClose={() => {
            setProxyManagerOpen(false);
          }}
        />
      )}
      {hostKeyPrompt && (
        <HostKeyPromptModal
          payload={hostKeyPrompt}
          onTrust={() => {
            const prompt = hostKeyPrompt;
            setHostKeyPrompt(null);
            if (prompt.sshHostId === 'draft') {
              return;
            }
            void window.liteboxApi
              .trustSshHostKey(prompt.sshHostId, prompt.fingerprint)
              .then(setConfig)
              .then(() => {
                // Retry the pending activation when the prompt came from one.
                if (proxyState.enabled && proxyState.activeProfileId) {
                  return window.liteboxApi
                    .activateProxyProfile(proxyState.activeProfileId)
                    .then(setProxyState);
                }
                return undefined;
              })
              .catch(() => undefined);
          }}
          onCancel={() => setHostKeyPrompt(null)}
        />
      )}
      {addServiceOpen && (
        <AddServiceModal
          onAdded={(next) => {
            setConfig(next);
            const added = [...next.services].sort((a, b) => b.order - a.order)[0];
            if (added) {
              selectService(added.id);
            }
          }}
          onClose={closeAddService}
        />
      )}
    </div>
  );
}
