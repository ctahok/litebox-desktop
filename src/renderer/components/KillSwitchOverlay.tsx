import { ShieldAlert, RefreshCw, Settings2 } from 'lucide-react';

interface KillSwitchOverlayProps {
  reason: string;
  onOpenProxyManager: () => void;
  onRetry: () => void;
}

export function KillSwitchOverlay({ reason, onOpenProxyManager, onRetry }: KillSwitchOverlayProps) {
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-neutral-50 text-center dark:bg-neutral-900">
      <ShieldAlert className="h-12 w-12 text-amber-500" aria-hidden />
      <div className="max-w-md px-6">
        <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-100">
          Connection blocked
        </h2>
        <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">{reason}</p>
      </div>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={onOpenProxyManager}
          className="flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500"
        >
          <Settings2 className="h-4 w-4" aria-hidden />
          Open Proxy Manager
        </button>
        <button
          type="button"
          onClick={onRetry}
          className="flex items-center gap-2 rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-800"
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          Retry
        </button>
      </div>
    </div>
  );
}
