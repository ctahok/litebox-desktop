import { useState } from 'react';
import type {
  ProxyTestDiagnostics,
  SshHostConfig,
  SshHostDraft,
} from '../../shared/types';

interface SshHostModalProps {
  hosts: SshHostConfig[];
  /** Present when editing an existing host. */
  editing: SshHostConfig | null;
  onSaved(): void;
  onClose(): void;
}

const inputCls =
  'w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-800 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100';
const labelCls = 'mb-1 block text-xs font-medium text-neutral-500 dark:text-neutral-400';

/**
 * SSH host editor (Sub-Phase 4.1): name, host, port, username, auth method
 * (password or private key inline/file), optional passphrase, optional jump
 * host (self excluded to prevent loops), keepalive interval, plus an
 * out-of-band test button.
 */
export default function SshHostModal({ hosts, editing, onSaved, onClose }: SshHostModalProps) {
  const [name, setName] = useState(editing?.name ?? '');
  const [host, setHost] = useState(editing?.host ?? '');
  const [port, setPort] = useState(editing?.port ?? 22);
  const [username, setUsername] = useState(editing?.username ?? '');
  const [authType, setAuthType] = useState<'password' | 'privateKey'>(editing?.authType ?? 'password');
  const [password, setPassword] = useState('');
  const [keySource, setKeySource] = useState<'inline' | 'file'>(editing?.keySource ?? 'inline');
  const [privateKey, setPrivateKey] = useState('');
  const [privateKeyPath, setPrivateKeyPath] = useState(editing?.privateKeyPath ?? '');
  const [passphrase, setPassphrase] = useState('');
  const [jumpHostId, setJumpHostId] = useState<string>(editing?.jumpHostId ?? '');
  const [keepalive, setKeepalive] = useState(editing?.keepaliveIntervalSec ?? 15);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<ProxyTestDiagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);

  const jumpCandidates = hosts.filter((h) => h.id !== editing?.id);

  const buildDraft = (): SshHostDraft => ({
    id: editing?.id,
    name: name.trim(),
    host: host.trim(),
    port,
    username: username.trim(),
    authType,
    // Blank secret fields preserve the stored DPAPI blob on edit.
    password: authType === 'password' && password !== '' ? password : undefined,
    keySource: authType === 'privateKey' ? keySource : undefined,
    privateKey: authType === 'privateKey' && keySource === 'inline' && privateKey !== '' ? privateKey : undefined,
    privateKeyPath: authType === 'privateKey' && keySource === 'file' ? privateKeyPath : undefined,
    passphrase: passphrase !== '' ? passphrase : undefined,
    jumpHostId: jumpHostId || null,
    keepaliveIntervalSec: keepalive,
  });

  const runTest = async () => {
    setBusy(true);
    setTestResult(null);
    setError(null);
    try {
      const result = await window.liteboxApi.testProxy({ kind: 'sshHostDraft', draft: buildDraft() });
      setTestResult(result);
    } catch (err) {
      setTestResult({ ok: false, error: String(err) });
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!name.trim() || !host.trim() || !username.trim()) {
      setError('Name, host and username are required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await window.liteboxApi.upsertSshHost(buildDraft());
      onSaved();
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50">
      <div className="max-h-[90vh] w-[28rem] overflow-y-auto rounded-xl border border-neutral-300 bg-white p-6 shadow-2xl dark:border-neutral-700 dark:bg-neutral-900">
        <h2 className="mb-4 text-lg font-semibold text-neutral-800 dark:text-neutral-100">
          {editing ? 'Edit SSH Host' : 'Add SSH Host'}
        </h2>
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Name</label>
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <label className={labelCls}>Host</label>
              <input className={inputCls} value={host} onChange={(e) => setHost(e.target.value)} />
            </div>
            <div className="w-24">
              <label className={labelCls}>SSH Port</label>
              <input
                className={inputCls}
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Username</label>
            <input className={inputCls} value={username} onChange={(e) => setUsername(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Auth Method</label>
            <select
              className={inputCls}
              value={authType}
              onChange={(e) => setAuthType(e.target.value as 'password' | 'privateKey')}
            >
              <option value="password">Password</option>
              <option value="privateKey">Private Key</option>
            </select>
          </div>
          {authType === 'password' ? (
            <div>
              <label className={labelCls}>
                Password{editing?.hasPassword ? ' (blank keeps stored)' : ''}
              </label>
              <input
                className={inputCls}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          ) : (
            <>
              <div>
                <label className={labelCls}>Private Key Source</label>
                <select
                  className={inputCls}
                  value={keySource}
                  onChange={(e) => setKeySource(e.target.value as 'inline' | 'file')}
                >
                  <option value="inline">Paste / Import Key File into Encrypted Config</option>
                  <option value="file">Reference Local Key File Path</option>
                </select>
              </div>
              {keySource === 'inline' ? (
                <div>
                  <label className={labelCls}>
                    Private Key (PEM){editing?.hasInlineKey ? ' (blank keeps stored)' : ''}
                  </label>
                  <textarea
                    className={`${inputCls} h-24 font-mono text-xs`}
                    value={privateKey}
                    onChange={(e) => setPrivateKey(e.target.value)}
                    spellCheck={false}
                  />
                </div>
              ) : (
                <div>
                  <label className={labelCls}>Key File Path</label>
                  <input
                    className={inputCls}
                    value={privateKeyPath}
                    onChange={(e) => setPrivateKeyPath(e.target.value)}
                    placeholder="C:\\Users\\you\\.ssh\\id_ed25519"
                  />
                </div>
              )}
              <div>
                <label className={labelCls}>
                  Key Passphrase (optional){editing?.hasPassphrase ? ' (blank keeps stored)' : ''}
                </label>
                <input
                  className={inputCls}
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                />
              </div>
            </>
          )}
          <div>
            <label className={labelCls}>Jump Host (optional)</label>
            <select
              className={inputCls}
              value={jumpHostId}
              onChange={(e) => setJumpHostId(e.target.value)}
            >
              <option value="">None</option>
              {jumpCandidates.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name} ({h.username}@{h.host}:{h.port})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Keepalive interval (seconds)</label>
            <input
              className={inputCls}
              type="number"
              min={5}
              max={300}
              value={keepalive}
              onChange={(e) => setKeepalive(Number(e.target.value))}
            />
          </div>
        </div>

        {testResult && (
          <div
            className={`mt-3 rounded-lg p-2 text-sm ${
              testResult.ok
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                : 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300'
            }`}
          >
            {testResult.ok
              ? `OK - ${testResult.latencyMs} ms, exit IP ${testResult.exitIp}`
              : `${testResult.errorCode ?? 'ERROR'}: ${testResult.error}`}
          </div>
        )}
        {error && <div className="mt-3 rounded-lg bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</div>}

        <div className="mt-4 flex justify-between">
          <button
            type="button"
            onClick={runTest}
            disabled={busy || !host.trim() || !username.trim()}
            className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
          >
            {busy ? 'Working...' : 'Test Connection'}
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={busy}
              className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              Save Host
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
