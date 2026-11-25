import { ShieldAlert } from 'lucide-react';
import type { HostKeyPromptPayload } from '../../shared/types';

interface HostKeyPromptModalProps {
  payload: HostKeyPromptPayload;
  onTrust(): void;
  onCancel(): void;
}

/**
 * TOFU prompt (Sub-Phase 4.1.3): shown whenever a connect or test hits
 * HOST_KEY_UNKNOWN. Trust & Save persists the SHA-256 fingerprint; Cancel
 * leaves the kill switch locked.
 */
export default function HostKeyPromptModal({
  payload,
  onTrust,
  onCancel,
}: HostKeyPromptModalProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-[26rem] rounded-xl border border-neutral-300 bg-white p-6 shadow-2xl dark:border-neutral-700 dark:bg-neutral-900">
        <div className="mb-3 flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-amber-500" aria-hidden />
          <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-100">
            Unknown SSH host key
          </h2>
        </div>
        <p className="mb-3 text-sm text-neutral-600 dark:text-neutral-300">
          This is the first connection to{' '}
          <span className="font-mono">
            {payload.host}:{payload.port}
          </span>
          . Verify the fingerprint with the server owner before trusting it.
        </p>
        <div className="mb-4 rounded-lg bg-neutral-100 p-3 dark:bg-neutral-800">
          <div className="text-xs uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            SHA-256 fingerprint
          </div>
          <div className="mt-1 break-all font-mono text-sm text-neutral-800 dark:text-neutral-100">
            {payload.fingerprint}
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onTrust}
            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500"
          >
            Trust &amp; Save Fingerprint
          </button>
        </div>
      </div>
    </div>
  );
}
