import { useEffect, useState } from 'react';
import { Globe, MessageCircle, Send, X } from 'lucide-react';
import type { AppConfig, ServicePreset } from '../../shared/types';

interface AddServiceModalProps {
  onAdded(config: AppConfig): void;
  onClose(): void;
}

const PRESETS: {
  preset: ServicePreset;
  name: string;
  url: string;
  icon: 'whatsapp' | 'telegram';
  blurb: string;
}[] = [
  {
    preset: 'whatsapp',
    name: 'WhatsApp Web',
    url: 'https://web.whatsapp.com',
    icon: 'whatsapp',
    blurb: 'web.whatsapp.com',
  },
  {
    preset: 'telegram',
    name: 'Telegram Web K',
    url: 'https://web.telegram.org/k/',
    icon: 'telegram',
    blurb: 'web.telegram.org/k',
  },
  {
    preset: 'telegram-a',
    name: 'Telegram Web A',
    url: 'https://web.telegram.org/a/',
    icon: 'telegram',
    blurb: 'web.telegram.org/a',
  },
];

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function AddServiceModal({ onAdded, onClose }: AddServiceModalProps) {
  const [customName, setCustomName] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [isolatedSession, setIsolatedSession] = useState(false);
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

  const submit = async (name: string, preset: ServicePreset, url: string) => {
    setBusy(true);
    setError(null);
    try {
      const config = await window.liteboxApi.addService({ name, preset, url, isolatedSession });
      onAdded(config);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const submitCustom = () => {
    const name = customName.trim();
    const url = customUrl.trim();
    if (!name) {
      setError('Enter a display name.');
      return;
    }
    if (!isValidHttpUrl(url)) {
      setError('Enter a valid http:// or https:// URL.');
      return;
    }
    void submit(name, 'custom', url);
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
      aria-label="Add service"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-[26rem] rounded-xl border border-neutral-200 bg-white p-5 shadow-2xl dark:border-neutral-700 dark:bg-neutral-800">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-100">
            Add service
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

        <div className="space-y-2">
          {PRESETS.map((preset) => (
            <button
              key={preset.preset}
              type="button"
              disabled={busy}
              onClick={() => void submit(preset.name, preset.preset, preset.url)}
              className="flex w-full items-center gap-3 rounded-lg border border-neutral-200 px-3 py-2.5 text-left transition-colors hover:border-sky-400 hover:bg-sky-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:border-sky-600 dark:hover:bg-sky-950"
            >
              {preset.icon === 'whatsapp' ? (
                <MessageCircle className="h-5 w-5 text-emerald-500" aria-hidden />
              ) : (
                <Send className="h-5 w-5 text-sky-500" aria-hidden />
              )}
              <span>
                <span className="block text-sm font-medium text-neutral-800 dark:text-neutral-100">
                  {preset.name}
                </span>
                <span className="block text-xs text-neutral-400">{preset.blurb}</span>
              </span>
            </button>
          ))}
        </div>

        <label className="mt-3 flex items-center justify-between text-xs text-neutral-600 dark:text-neutral-300">
          <span>Separate session (multi-account)</span>
          <input
            type="checkbox"
            checked={isolatedSession}
            onChange={(event) => setIsolatedSession(event.target.checked)}
            className="h-4 w-4 accent-sky-600"
          />
        </label>

        <div className="mt-4 border-t border-neutral-200 pt-4 dark:border-neutral-700">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-medium text-neutral-500 dark:text-neutral-400">
            <Globe className="h-4 w-4" aria-hidden /> Custom web app
          </h3>
          <input
            type="text"
            value={customName}
            onChange={(event) => setCustomName(event.target.value)}
            placeholder="Display name"
            className="mb-2 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none focus:border-sky-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100"
          />
          <input
            type="url"
            value={customUrl}
            onChange={(event) => setCustomUrl(event.target.value)}
            placeholder="https://example.com"
            className="mb-2 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none focus:border-sky-500 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100"
          />
          {error && <p className="mb-2 text-sm text-red-500">{error}</p>}
          <button
            type="button"
            disabled={busy}
            onClick={submitCustom}
            className="w-full rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
          >
            Add custom app
          </button>
        </div>
      </div>
    </div>
  );
}
