import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { AppConfig, ServiceTab } from '../../shared/types';

interface EditServiceModalProps {
  service: ServiceTab;
  onSaved(config: AppConfig): void;
  onClose(): void;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function EditServiceModal({ service, onSaved, onClose }: EditServiceModalProps) {
  const [name, setName] = useState(service.name);
  const [url, setUrl] = useState(service.url);
  const [isolatedSession, setIsolatedSession] = useState(Boolean(service.isolatedSession));
  const [preventHibernation, setPreventHibernation] = useState(Boolean(service.preventHibernation));
  const [customCss, setCustomCss] = useState(service.customCss ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName) {
      setError('Enter a display name.');
      return;
    }
    if (!isValidHttpUrl(trimmedUrl)) {
      setError('Enter a valid http:// or https:// URL.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const config = await window.liteboxApi.updateService(service.id, {
        name: trimmedName,
        url: trimmedUrl,
        isolatedSession,
        preventHibernation,
        customCss,
      });
      onSaved(config);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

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
      aria-label={`Edit ${service.name}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-96 rounded-xl border border-neutral-200 bg-white p-5 shadow-2xl dark:border-neutral-700 dark:bg-neutral-800">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-100">
            Edit service
          </h2>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        <label className="mb-3 block text-sm">
          <span className="mb-1 block text-neutral-500 dark:text-neutral-400">Display name</span>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none focus:border-sky-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100"
          />
        </label>
        <label className="mb-3 block text-sm">
          <span className="mb-1 block text-neutral-500 dark:text-neutral-400">URL</span>
          <input
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none focus:border-sky-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100"
          />
        </label>
        <label className="mb-2 flex items-center justify-between text-sm text-neutral-700 dark:text-neutral-200">
          <span>Separate session (multi-account)</span>
          <input
            type="checkbox"
            checked={isolatedSession}
            onChange={(event) => setIsolatedSession(event.target.checked)}
            className="h-4 w-4 accent-sky-600"
          />
        </label>
        <label className="mb-3 flex items-center justify-between text-sm text-neutral-700 dark:text-neutral-200">
          <span>Keep tab awake (never auto-hibernate)</span>
          <input
            type="checkbox"
            checked={preventHibernation}
            onChange={(event) => setPreventHibernation(event.target.checked)}
            className="h-4 w-4 accent-sky-600"
          />
        </label>
        <label className="mb-3 block text-sm">
          <span className="mb-1 block text-neutral-500 dark:text-neutral-400">Custom CSS (optional)</span>
          <textarea
            value={customCss}
            onChange={(event) => setCustomCss(event.target.value)}
            placeholder="/* e.g. body { filter: invert(0.9); } */"
            spellCheck={false}
            className="h-20 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs text-neutral-800 outline-none focus:border-sky-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100"
          />
        </label>
        {error && <p className="mb-2 text-sm text-red-500">{error}</p>}
        <button
          type="button"
          disabled={busy}
          onClick={() => void save()}
          className="w-full rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
        >
          Save changes
        </button>
      </div>
    </div>
  );
}
