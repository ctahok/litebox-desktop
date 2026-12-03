import { useEffect, useState } from 'react';
import { Bug, Copy, FolderOpen, Save, X } from 'lucide-react';
import type { DiagnosticBundle, FeedbackCategory, FeedbackInput } from '../../shared/types';

interface FeedbackModalProps {
  onClose(): void;
}

const inputCls =
  'w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-800 outline-none focus:border-sky-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100';

export default function FeedbackModal({ onClose }: FeedbackModalProps) {
  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [includeLogs, setIncludeLogs] = useState(true);
  const [includeCrashInfo, setIncludeCrashInfo] = useState(true);
  const [includeSystemInfo, setIncludeSystemInfo] = useState(true);
  const [bundle, setBundle] = useState<DiagnosticBundle | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.liteboxApi.collectDiagnostics().then(setBundle).catch(() => undefined);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const buildInput = (): FeedbackInput => ({
    category,
    title,
    description,
    includeLogs,
    includeCrashInfo,
    includeSystemInfo,
  });

  const saveReport = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await window.liteboxApi.saveDiagnosticReport(buildInput());
      if (res.ok) {
        setStatus(`Saved to ${res.filePath}`);
      } else if (!res.cancelled) {
        setStatus(res.error ?? 'Failed to save report.');
      }
    } finally {
      setBusy(false);
    }
  };

  const copyReport = async () => {
    setBusy(true);
    setStatus(null);
    try {
      await window.liteboxApi.copyDiagnosticReport(buildInput());
      setStatus('Sanitized report copied to clipboard.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-label="Report Bug or Feedback"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[90vh] w-[30rem] flex-col rounded-xl border border-neutral-200 bg-white p-5 shadow-2xl dark:border-neutral-700 dark:bg-neutral-800">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bug className="h-5 w-5 text-sky-500" aria-hidden />
            <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-100">
              Report Bug / Feedback
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto pr-0.5">
          <div className="flex gap-2">
            {(
              [
                ['bug', 'Bug Report'],
                ['crash', 'Crash Report'],
                ['feedback', 'Feedback'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setCategory(id)}
                className={`flex-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  category === id
                    ? 'border-sky-500 bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300'
                    : 'border-neutral-300 text-neutral-600 hover:border-neutral-400 dark:border-neutral-600 dark:text-neutral-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Summary
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Short summary of the issue or suggestion"
              className={inputCls}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-500 dark:text-neutral-400">
              Details / Steps to reproduce
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What happened, what you expected, and steps to reproduce..."
              className={`${inputCls} h-24`}
            />
          </div>

          <div className="space-y-1.5 rounded-lg border border-neutral-200 p-2.5 text-xs dark:border-neutral-700">
            <label className="flex items-center justify-between text-neutral-700 dark:text-neutral-200">
              <span>Include startup log (last 150 lines)</span>
              <input
                type="checkbox"
                checked={includeLogs}
                onChange={(e) => setIncludeLogs(e.target.checked)}
                className="h-4 w-4 accent-sky-600"
              />
            </label>
            <label className="flex items-center justify-between text-neutral-700 dark:text-neutral-200">
              <span>
                Include crash dump list ({bundle ? bundle.crashDumps.length : 0} recorded)
              </span>
              <input
                type="checkbox"
                checked={includeCrashInfo}
                onChange={(e) => setIncludeCrashInfo(e.target.checked)}
                className="h-4 w-4 accent-sky-600"
              />
            </label>
            <label className="flex items-center justify-between text-neutral-700 dark:text-neutral-200">
              <span>Include app/Chromium/OS versions</span>
              <input
                type="checkbox"
                checked={includeSystemInfo}
                onChange={(e) => setIncludeSystemInfo(e.target.checked)}
                className="h-4 w-4 accent-sky-600"
              />
            </label>
            <p className="pt-1 text-[11px] text-neutral-400 dark:text-neutral-500">
              Works completely offline. URLs, proxy hosts, usernames, and DPAPI secrets are never included.
            </p>
          </div>

          {bundle && (
            <div>
              <button
                type="button"
                onClick={() => setShowPreview((p) => !p)}
                className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
              >
                {showPreview ? 'Hide diagnostic preview' : 'Preview diagnostic data'}
              </button>
              {showPreview && (
                <pre className="mt-1.5 max-h-36 overflow-auto rounded-lg bg-neutral-100 p-2 font-mono text-[11px] text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
                  {`LiteBox v${bundle.appVersion} | Chromium ${bundle.chromiumVersion} | ${bundle.os}\nCrash dumps: ${bundle.crashDumps.length}\n\n${bundle.startupLogTail}`}
                </pre>
              )}
            </div>
          )}

          {status && (
            <p className="rounded-lg bg-neutral-100 px-2.5 py-1.5 text-xs text-neutral-700 dark:bg-neutral-900 dark:text-neutral-200">
              {status}
            </p>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-700">
          <button
            type="button"
            onClick={() => void window.liteboxApi.openCrashDumpsFolder()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs text-neutral-600 hover:bg-neutral-50 dark:border-neutral-600 dark:text-neutral-300 dark:hover:bg-neutral-700"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden />
            Crash Folder
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void copyReport()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              Copy Report
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveReport()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" aria-hidden />
              Save Diagnostic File
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
