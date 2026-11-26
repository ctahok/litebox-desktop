import { useEffect } from 'react';
import { X } from 'lucide-react';
import type { HibernationConfig, ThemeMode, WindowConfig } from '../../shared/types';

interface SettingsModalProps {
  theme: ThemeMode;
  hibernation: HibernationConfig;
  windowConfig: WindowConfig;
  /** Portable builds refuse launch-on-startup (no Registry writes). */
  isPortable: boolean;
  onThemeChange(theme: ThemeMode): void;
  onHibernationChange(patch: Partial<HibernationConfig>): void;
  onWindowChange(patch: Partial<WindowConfig>): void;
  onClose(): void;
}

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
  isPortable,
  onThemeChange,
  onHibernationChange,
  onWindowChange,
  onClose,
}: SettingsModalProps) {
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
      <div className="w-96 rounded-xl border border-neutral-200 bg-white p-5 shadow-2xl dark:border-neutral-700 dark:bg-neutral-800">
        <div className="mb-4 flex items-center justify-between">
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
      </div>
    </div>
  );
}
