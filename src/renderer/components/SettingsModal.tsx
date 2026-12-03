import { useEffect, useState } from 'react';
import { Box, Bug, Download, ExternalLink, RefreshCw, ShieldCheck, Upload, X } from 'lucide-react';
import type {
  AppConfig,
  HibernationConfig,
  PrivacyConfig,
  ThemeMode,
  UpdaterState,
  UpdatesConfig,
  VersionInfo,
  WindowConfig,
} from '../../shared/types';

interface SettingsModalProps {
  theme: ThemeMode;
  hibernation: HibernationConfig;
  windowConfig: WindowConfig;
  privacy: PrivacyConfig;
  updates: UpdatesConfig;
  updaterState: UpdaterState;
  /** Portable builds refuse launch-on-startup (no Registry writes). */
  isPortable: boolean;
  versions: VersionInfo | null;
  onThemeChange(theme: ThemeMode): void;
  onHibernationChange(patch: Partial<HibernationConfig>): void;
  onWindowChange(patch: Partial<WindowConfig>): void;
  onPrivacyChange(patch: Partial<PrivacyConfig>): void;
  onUpdatesChange(patch: Partial<UpdatesConfig>): void;
  onOpenFeedback(): void;
  onConfigImported(config: AppConfig): void;
  onClose(): void;
}

const REPO_URL = 'https://github.com/ctahok/litebox-desktop';
const RELEASES_URL = 'https://github.com/ctahok/litebox-desktop/releases';
const GUIDE_URL = 'https://github.com/ctahok/litebox-desktop/blob/main/docs/USER_GUIDE.md';

const SHORTCUTS: readonly [string, string][] = [
  ['Ctrl+1..9', 'Switch to service tab'],
  ['Ctrl+Tab / Shift+Tab', 'Next / previous service'],
  ['Ctrl+R / F5', 'Reload active service'],
  ['Ctrl+Shift+D', 'Toggle Do Not Disturb'],
  ['Ctrl+Shift+M', 'Mute / unmute active service'],
  ['Ctrl+= / - / 0', 'Zoom in / out / reset'],
];

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const HIBERNATION_TIMEOUTS = [10, 15, 30, 60, 120] as const;

/**
 * Settings drawer. While mounted, the main process has detached the active
 * WebContentsView (overlay protocol), so this modal is never occluded.
 */
export default function SettingsModal({
  theme,
  hibernation,
  windowConfig,
  privacy,
  updates,
  updaterState,
  isPortable,
  versions,
  onThemeChange,
  onHibernationChange,
  onWindowChange,
  onPrivacyChange,
  onUpdatesChange,
  onOpenFeedback,
  onConfigImported,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<'general' | 'about'>('general');
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      role="dialog"
      aria-modal="true"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
      aria-label="Settings"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-[26rem] rounded-xl border border-neutral-200 bg-white p-5 shadow-2xl dark:border-neutral-700 dark:bg-neutral-800">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-100">Settings</h2>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        <div className="mb-4 flex gap-1 border-b border-neutral-200 dark:border-neutral-700">
          {(
            [
              ['general', 'General'],
              ['about', 'About & Shortcuts'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-t-lg px-3 py-1.5 text-sm ${
                tab === id
                  ? 'bg-neutral-100 font-medium text-neutral-800 dark:bg-neutral-700 dark:text-neutral-100'
                  : 'text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'general' ? (
          <>
            <section>
          <h3 className="mb-2 text-sm font-medium text-neutral-500 dark:text-neutral-400">Theme</h3>
          <div className="flex gap-2">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => onThemeChange(option.value)}
                className={`flex-1 rounded-lg border px-3 py-2 text-sm transition-colors ${
                  theme === option.value
                    ? 'border-sky-500 bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300'
                    : 'border-neutral-300 text-neutral-600 hover:border-neutral-400 dark:border-neutral-600 dark:text-neutral-300 dark:hover:border-neutral-500'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>

        <section className="mt-5">
          <h3 className="mb-2 text-sm font-medium text-neutral-500 dark:text-neutral-400">
            Tab hibernation
          </h3>
          <label className="mb-3 flex items-center justify-between text-sm text-neutral-700 dark:text-neutral-200">
            Hibernate inactive tabs
            <input
              type="checkbox"
              checked={hibernation.enabled}
              onChange={(event) => onHibernationChange({ enabled: event.target.checked })}
              className="h-4 w-4 accent-sky-600"
            />
          </label>
          <label className="flex items-center justify-between text-sm text-neutral-700 dark:text-neutral-200">
            Hibernate after
            <select
              value={hibernation.timeoutMinutes}
              disabled={!hibernation.enabled}
              onChange={(event) =>
                onHibernationChange({ timeoutMinutes: Number(event.target.value) })
              }
              className="rounded-lg border border-neutral-300 bg-white px-2 py-1 text-sm disabled:opacity-50 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100"
            >
              {HIBERNATION_TIMEOUTS.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {minutes} min
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className="mt-5">
          <h3 className="mb-2 text-sm font-medium text-neutral-500 dark:text-neutral-400">
            Window &amp; startup
          </h3>
          <label className="mb-3 flex items-center justify-between text-sm text-neutral-700 dark:text-neutral-200">
            Minimize to system tray
            <input
              type="checkbox"
              checked={windowConfig.minimizeToTray}
              onChange={(event) => onWindowChange({ minimizeToTray: event.target.checked })}
              className="h-4 w-4 accent-sky-600"
            />
          </label>
          <label className="mb-3 flex items-center justify-between text-sm text-neutral-700 dark:text-neutral-200">
            Close to system tray
            <input
              type="checkbox"
              checked={windowConfig.closeToTray}
              onChange={(event) => onWindowChange({ closeToTray: event.target.checked })}
              className="h-4 w-4 accent-sky-600"
            />
          </label>
          <label
            className="flex items-center justify-between text-sm text-neutral-700 dark:text-neutral-200"
            title={
              isPortable ? 'Disabled in Portable mode to keep Windows Registry clean' : undefined
            }
          >
            Launch LiteBox on Windows startup
            <input
              type="checkbox"
              checked={windowConfig.launchOnStartup && !isPortable}
              disabled={isPortable}
              onChange={(event) => onWindowChange({ launchOnStartup: event.target.checked })}
              className="h-4 w-4 accent-sky-600 disabled:opacity-40"
            />
          </label>
          {isPortable && (
            <p className="mt-1 text-xs text-neutral-400 dark:text-neutral-500">
              Startup launch is disabled in Portable mode to keep the Windows Registry clean.
            </p>
          )}
        </section>

        <section className="mt-5">
          <h3 className="mb-2 text-sm font-medium text-neutral-500 dark:text-neutral-400">
            Privacy &amp; backup
          </h3>
          <label className="mb-3 flex items-center justify-between text-sm text-neutral-700 dark:text-neutral-200">
            Block non-proxied WebRTC UDP
            <input
              type="checkbox"
              checked={privacy.blockWebRtcNonProxiedUdp}
              onChange={(event) => onPrivacyChange({ blockWebRtcNonProxiedUdp: event.target.checked })}
              className="h-4 w-4 accent-sky-600"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setBackupMsg(null);
                void window.liteboxApi.exportConfig().then((res) => {
                  if (res.ok) setBackupMsg('Backup exported (secrets excluded).');
                  else if (!res.cancelled) setBackupMsg(res.error ?? 'Export failed.');
                });
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              Export Config
            </button>
            <button
              type="button"
              onClick={() => {
                setBackupMsg(null);
                void window.liteboxApi.importConfig().then((res) => {
                  if (res.ok && res.config) {
                    onConfigImported(res.config);
                    setBackupMsg('Backup imported (re-enter any proxy/SSH passwords).');
                  } else if (!res.cancelled) {
                    setBackupMsg(res.error ?? 'Import failed.');
                  }
                });
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden />
              Import Config
            </button>
          </div>
          {backupMsg && (
            <p className="mt-1.5 text-xs text-neutral-500 dark:text-neutral-400">{backupMsg}</p>
          )}
        </section>
          </>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Box className="h-7 w-7 text-sky-500" aria-hidden />
                <div>
                  <div className="text-base font-semibold text-neutral-800 dark:text-neutral-100">
                    LiteBox {versions ? `v${versions.app}` : ''}
                  </div>
                  <div className="text-xs text-neutral-500 dark:text-neutral-400">
                    Copyright © 2026 @klaud.uk · MIT License
                  </div>
                </div>
              </div>
              <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300">
                {isPortable ? 'Portable' : 'Installed'}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['Repository', REPO_URL],
                  ['Release Notes', RELEASES_URL],
                  ['User Guide', GUIDE_URL],
                ] as const
              ).map(([label, url]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => void window.liteboxApi.openExternal(url)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:border-sky-400 hover:text-sky-600 dark:border-neutral-600 dark:text-neutral-200 dark:hover:border-sky-500 dark:hover:text-sky-400"
                >
                  {label}
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </button>
              ))}
              <button
                type="button"
                disabled={updaterState.phase === 'checking' || updaterState.phase === 'downloading'}
                onClick={() => void window.liteboxApi.checkAndDownloadUpdate()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/60 bg-sky-50 px-2.5 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-100 disabled:opacity-50 dark:bg-sky-950/60 dark:text-sky-300 dark:hover:bg-sky-900"
              >
                {updaterState.phase === 'checking' || updaterState.phase === 'downloading' ? (
                  <RefreshCw className="h-3 w-3 animate-spin" aria-hidden />
                ) : (
                  <ShieldCheck className="h-3 w-3" aria-hidden />
                )}
                {updaterState.phase === 'checking'
                  ? 'Checking...'
                  : updaterState.phase === 'downloading'
                    ? `Downloading ${updaterState.progressPercent ?? 0}%`
                    : 'Update Chromium'}
              </button>
              <button
                type="button"
                onClick={onOpenFeedback}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:border-sky-400 hover:text-sky-600 dark:border-neutral-600 dark:text-neutral-200 dark:hover:border-sky-500 dark:hover:text-sky-400"
              >
                <Bug className="h-3 w-3" aria-hidden />
                Report Bug / Feedback
              </button>
            </div>

            <label className="flex items-center justify-between text-xs text-neutral-700 dark:text-neutral-200">
              <span>Auto-update Chromium &amp; security patches</span>
              <input
                type="checkbox"
                checked={updates.autoUpdate}
                onChange={(e) => onUpdatesChange({ autoUpdate: e.target.checked })}
                className="h-4 w-4 accent-sky-600"
              />
            </label>

            {updaterState.phase !== 'idle' && (
              <div
                className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs ${
                  updaterState.phase === 'error'
                    ? 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300'
                    : updaterState.phase === 'ready'
                      ? 'bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300'
                      : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                }`}
              >
                <span>
                  {updaterState.phase === 'error'
                    ? `Update failed: ${updaterState.error}`
                    : updaterState.phase === 'ready'
                      ? `Security update v${updaterState.latestVersion} verified and ready.`
                      : updaterState.phase === 'up-to-date'
                        ? `Up to date (v${updaterState.currentVersion}, Chromium ${updaterState.chromiumVersion}).`
                        : updaterState.phase === 'downloading'
                          ? `Downloading v${updaterState.latestVersion} (${updaterState.progressPercent ?? 0}%)...`
                          : 'Checking for Chromium & security patches...'}
                </span>
                {updaterState.phase === 'ready' && (
                  <button
                    type="button"
                    onClick={() => void window.liteboxApi.applyUpdateAndRestart()}
                    className="font-semibold underline"
                  >
                    Restart to Apply
                  </button>
                )}
              </div>
            )}

            {versions && (
              <dl className="grid grid-cols-3 gap-2 rounded-lg bg-neutral-100 p-2.5 text-xs dark:bg-neutral-900">
                {(
                  [
                    ['Electron', versions.electron],
                    ['Chromium', versions.chromium],
                    ['Node', versions.node],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-neutral-500 dark:text-neutral-400">{label}</dt>
                    <dd className="font-mono text-neutral-800 dark:text-neutral-100">{value}</dd>
                  </div>
                ))}
              </dl>
            )}

            <div>
              <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Keyboard Shortcuts
              </h3>
              <div className="space-y-1 text-xs">
                {SHORTCUTS.map(([keys, desc]) => (
                  <div key={keys} className="flex items-center justify-between">
                    <span className="text-neutral-600 dark:text-neutral-300">{desc}</span>
                    <kbd className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[11px] text-neutral-700 dark:bg-neutral-900 dark:text-neutral-200">
                      {keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
