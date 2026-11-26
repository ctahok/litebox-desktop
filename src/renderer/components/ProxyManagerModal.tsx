import { useEffect, useRef, useState } from 'react';
import { Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import type {
  AppConfig,
  ProxyProfile,
  ProxyState,
  ProxyTestDiagnostics,
  SshHostConfig,
  StandardProxyProtocol,
} from '../../shared/types';
import SshHostModal from './SshHostModal';

interface ProxyManagerModalProps {
  config: AppConfig;
  proxyState: ProxyState;
  onConfigChanged(config: AppConfig): void;
  onProxyStateChanged(state: ProxyState): void;
  onClose(): void;
}

const inputCls =
  'w-full rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-800 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100';
const labelCls = 'mb-1 block text-xs font-medium text-neutral-500 dark:text-neutral-400';

type TabId = 'profiles' | 'hosts';

interface ProfileFormState {
  mode: 'standard' | 'ssh_tunnel';
  editingId: string | null;
  name: string;
  protocol: StandardProxyProtocol;
  host: string;
  port: number;
  username: string;
  password: string;
  sshHostId: string;
  localSocksPort: number;
  autoReconnect: boolean;
}

const emptyForm: ProfileFormState = {
  mode: 'standard',
  editingId: null,
  name: '',
  protocol: 'socks5',
  host: '',
  port: 1080,
  username: '',
  password: '',
  sshHostId: '',
  localSocksPort: 10808,
  autoReconnect: true,
};

function Badge({ children, tone }: { children: React.ReactNode; tone: 'green' | 'amber' | 'neutral' }) {
  const colors =
    tone === 'green'
      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
      : tone === 'amber'
        ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
        : 'bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300';
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${colors}`}>{children}</span>;
}

/** Proxy Manager (Sub-Phase 4.1): profiles tab + SSH hosts tab. */
export default function ProxyManagerModal({
  config,
  proxyState,
  onConfigChanged,
  onProxyStateChanged,
  onClose,
}: ProxyManagerModalProps) {
  const [tab, setTab] = useState<TabId>('profiles');
  const [form, setForm] = useState<ProfileFormState | null>(null);
  const formRef = useRef<HTMLDivElement | null>(null);
  // The form renders inline at the end of the (potentially long) list;
  // bring it into view the moment it opens.
  useEffect(() => {
    if (form) {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [form !== null]);
  const [sshEditor, setSshEditor] = useState<{ open: boolean; editing: SshHostConfig | null }>({
    open: false,
    editing: null,
  });
  const [testResults, setTestResults] = useState<Record<string, ProxyTestDiagnostics>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const applyState = (state: ProxyState) => onProxyStateChanged(state);

  const toggleGlobal = async () => {
    try {
      applyState(await window.liteboxApi.setProxyEnabled(!proxyState.enabled));
    } catch (err) {
      setError(String(err));
    }
  };

  const activate = async (profileId: string) => {
    setBusyId(profileId);
    setError(null);
    try {
      applyState(await window.liteboxApi.activateProxyProfile(profileId));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyId(null);
    }
  };

  const removeProfile = async (profileId: string) => {
    setError(null);
    try {
      onConfigChanged(await window.liteboxApi.removeProxyProfile(profileId));
    } catch (err) {
      setError(String(err));
    }
  };

  const removeHost = async (sshHostId: string) => {
    setError(null);
    try {
      onConfigChanged(await window.liteboxApi.removeSshHost(sshHostId));
    } catch (err) {
      setError(String(err));
    }
  };

  const testProfile = async (profileId: string) => {
    setBusyId(`test-${profileId}`);
    try {
      const result = await window.liteboxApi.testProxy({ kind: 'profile', profileId });
      setTestResults((prev) => ({ ...prev, [profileId]: result }));
    } finally {
      setBusyId(null);
    }
  };

  const testHost = async (sshHostId: string) => {
    setBusyId(`test-${sshHostId}`);
    try {
      const result = await window.liteboxApi.testProxy({ kind: 'sshHost', sshHostId });
      setTestResults((prev) => ({ ...prev, [sshHostId]: result }));
    } finally {
      setBusyId(null);
    }
  };

  const copyLocalSocks = async (profile: ProxyProfile) => {
    if (profile.type !== 'ssh_tunnel') {
      return;
    }
    const value = `${profile.localSocksHost}:${profile.localSocksPort}`;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(profile.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      setError('Clipboard unavailable.');
    }
  };

  const saveProfile = async () => {
    if (!form) {
      return;
    }
    setError(null);
    setBusyId('form');
    try {
      if (form.mode === 'standard') {
        if (!form.name.trim() || !form.host.trim()) {
          setError('Name and host are required.');
          return;
        }
        onConfigChanged(
          await window.liteboxApi.upsertProxyProfile({
            type: 'standard',
            id: form.editingId ?? undefined,
            name: form.name.trim(),
            protocol: form.protocol,
            host: form.host.trim(),
            port: form.port,
            username: form.username.trim() === '' ? null : form.username.trim(),
            // Blank password on edit preserves the stored DPAPI secret.
            password: form.password !== '' ? form.password : undefined,
          }),
        );
      } else {
        if (!form.name.trim() || !form.sshHostId) {
          setError('Name and an SSH host are required.');
          return;
        }
        onConfigChanged(
          await window.liteboxApi.upsertProxyProfile({
            type: 'ssh_tunnel',
            id: form.editingId ?? undefined,
            name: form.name.trim(),
            sshHostId: form.sshHostId,
            localSocksPort: form.localSocksPort,
            autoReconnect: form.autoReconnect,
          }),
        );
      }
      setForm(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyId(null);
    }
  };

  const startEdit = (profile: ProxyProfile) => {
    if (profile.type === 'standard') {
      setForm({
        mode: 'standard',
        editingId: profile.id,
        name: profile.name,
        protocol: profile.protocol,
        host: profile.host,
        port: profile.port,
        username: profile.username ?? '',
        password: '',
        sshHostId: '',
        localSocksPort: 10808,
        autoReconnect: true,
      });
    } else {
      setForm({
        mode: 'ssh_tunnel',
        editingId: profile.id,
        name: profile.name,
        protocol: 'socks5',
        host: '',
        port: 1080,
        username: '',
        password: '',
        sshHostId: profile.sshHostId,
        localSocksPort: profile.localSocksPort,
        autoReconnect: profile.autoReconnect,
      });
    }
  };

  const hostById = (id: string) => config.proxy.sshHosts.find((h) => h.id === id);

  const testResultLine = (key: string) => {
    const result = testResults[key];
    if (!result) {
      return null;
    }
    return (
      <div
        className={`mt-1 rounded px-2 py-1 text-xs ${
          result.ok
            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
            : 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300'
        }`}
      >
        {result.ok
          ? `OK - ${result.latencyMs} ms, exit IP ${result.exitIp}`
          : `${result.errorCode ?? 'ERROR'}: ${result.error}`}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="flex max-h-[90vh] w-[34rem] flex-col rounded-xl border border-neutral-300 bg-white shadow-2xl dark:border-neutral-700 dark:bg-neutral-900">
        <div className="flex items-center justify-between border-b border-neutral-200 px-5 py-3 dark:border-neutral-800">
          <h2 className="text-lg font-semibold text-neutral-800 dark:text-neutral-100">
            Proxy Manager
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-sm text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            Close
          </button>
        </div>

        <div className="flex gap-1 border-b border-neutral-200 px-5 pt-2 dark:border-neutral-800">
          {(
            [
              ['profiles', 'Proxy Profiles'],
              ['hosts', 'SSH Hosts'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-t-lg px-3 py-1.5 text-sm ${
                tab === id
                  ? 'bg-neutral-100 font-medium text-neutral-800 dark:bg-neutral-800 dark:text-neutral-100'
                  : 'text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {error && (
            <div className="mb-3 rounded-lg bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
              {error}
            </div>
          )}

          {tab === 'profiles' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-neutral-800 dark:text-neutral-100">
                    Global Proxy
                  </span>
                  <Badge tone={proxyState.status === 'KILL_SWITCH_LOCKED' ? 'amber' : 'neutral'}>
                    {proxyState.label}
                  </Badge>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={proxyState.enabled}
                  onClick={toggleGlobal}
                  className={`relative h-6 w-11 rounded-full transition-colors ${
                    proxyState.enabled ? 'bg-emerald-500' : 'bg-neutral-300 dark:bg-neutral-700'
                  }`}
                >
                  <span
                    className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                      proxyState.enabled ? 'translate-x-[22px]' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <Badge tone="green">Remote DNS: ON</Badge>
                <Badge tone="green">Kill Switch: ON</Badge>
                <Badge tone={config.privacy.blockWebRtcNonProxiedUdp ? 'green' : 'neutral'}>
                  WebRTC UDP Block: {config.privacy.blockWebRtcNonProxiedUdp ? 'ON' : 'OFF'}
                </Badge>
              </div>

              {config.proxy.profiles.length === 0 && (
                <p className="text-sm text-neutral-500 dark:text-neutral-400">
                  No proxy profiles yet.
                </p>
              )}

              {config.proxy.profiles.map((profile) => {
                const isActive = proxyState.activeProfileId === profile.id;
                const linkedHost = profile.type === 'ssh_tunnel' ? hostById(profile.sshHostId) : null;
                return (
                  <div
                    key={profile.id}
                    className={`rounded-lg border p-3 ${
                      isActive
                        ? 'border-emerald-400 dark:border-emerald-700'
                        : 'border-neutral-200 dark:border-neutral-800'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-neutral-800 dark:text-neutral-100">
                          {profile.name}
                        </span>
                        {profile.type === 'standard' ? (
                          <Badge tone="neutral">{profile.protocol.toUpperCase()}</Badge>
                        ) : (
                          <Badge tone="neutral">SSH TUNNEL</Badge>
                        )}
                        {profile.type === 'standard' && profile.requiresReauth && (
                          <Badge tone="amber">RE-AUTH REQUIRED</Badge>
                        )}
                        {isActive && <Badge tone="green">ACTIVE</Badge>}
                        {isActive && profile.type === 'ssh_tunnel' && (
                          <Badge tone={proxyState.tunnelState === 'TUNNEL_READY' ? 'green' : 'amber'}>
                            {proxyState.tunnelState}
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void testProfile(profile.id)}
                          disabled={busyId !== null}
                          className="rounded px-2 py-1 text-xs text-sky-600 hover:bg-sky-50 disabled:opacity-50 dark:text-sky-400 dark:hover:bg-sky-950"
                        >
                          {busyId === `test-${profile.id}` ? 'Testing...' : 'Test'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void activate(profile.id)}
                          disabled={busyId !== null}
                          className="rounded px-2 py-1 text-xs text-emerald-600 hover:bg-emerald-50 disabled:opacity-50 dark:text-emerald-400 dark:hover:bg-emerald-950"
                        >
                          Activate
                        </button>
                        <button
                          type="button"
                          onClick={() => startEdit(profile)}
                          className="rounded px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeProfile(profile.id)}
                          className="rounded p-1 text-neutral-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950"
                          title="Delete profile"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </div>
                    </div>
                    <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      {profile.type === 'standard' ? (
                        <>
                          {profile.protocol}://{profile.host}:{profile.port}
                          {profile.username ? ` (user ${profile.username})` : ''}
                        </>
                      ) : (
                        <>
                          via {linkedHost ? `${linkedHost.name} (${linkedHost.username}@${linkedHost.host}:${linkedHost.port})` : 'missing SSH host'}
                        </>
                      )}
                    </div>
                    {profile.type === 'ssh_tunnel' && (
                      <div className="mt-1 flex items-center gap-1 text-xs">
                        <span className="font-mono text-neutral-600 dark:text-neutral-300">
                          {profile.localSocksHost}:{profile.localSocksPort}
                        </span>
                        <button
                          type="button"
                          onClick={() => void copyLocalSocks(profile)}
                          className="rounded p-0.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800"
                          title="Copy local SOCKS5 address"
                        >
                          <Copy className="h-3 w-3" aria-hidden />
                        </button>
                        {copiedId === profile.id && (
                          <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
                        )}
                      </div>
                    )}
                    {testResultLine(profile.id)}
                  </div>
                );
              })}

              {!form ? (
                <button
                  type="button"
                  onClick={() => setForm({ ...emptyForm })}
                  className="flex items-center gap-1 rounded-lg border border-dashed border-neutral-300 px-3 py-2 text-sm text-neutral-500 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
                >
                  <Plus className="h-4 w-4" aria-hidden /> Add Proxy Profile
                </button>
              ) : (
                <div
                  ref={formRef}
                  className="space-y-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
                >
                  <div className="flex gap-2">
                    <select
                      className={inputCls}
                      value={form.mode}
                      onChange={(e) => setForm({ ...form, mode: e.target.value as 'standard' | 'ssh_tunnel' })}
                      disabled={form.editingId !== null}
                    >
                      <option value="standard">Standard Proxy</option>
                      <option value="ssh_tunnel">SSH Tunnel (Local SOCKS5)</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Name</label>
                    <input
                      className={inputCls}
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                    />
                  </div>
                  {form.mode === 'standard' ? (
                    <>
                      <div className="flex gap-2">
                        <div className="w-32">
                          <label className={labelCls}>Protocol</label>
                          <select
                            className={inputCls}
                            value={form.protocol}
                            onChange={(e) =>
                              setForm({ ...form, protocol: e.target.value as StandardProxyProtocol })
                            }
                          >
                            <option value="socks5">SOCKS5</option>
                            <option value="socks4">SOCKS4a</option>
                            <option value="http">HTTP</option>
                            <option value="https">HTTPS</option>
                          </select>
                        </div>
                        <div className="flex-1">
                          <label className={labelCls}>Host</label>
                          <input
                            className={inputCls}
                            value={form.host}
                            onChange={(e) => setForm({ ...form, host: e.target.value })}
                          />
                        </div>
                        <div className="w-24">
                          <label className={labelCls}>Port</label>
                          <input
                            className={inputCls}
                            type="number"
                            min={1}
                            max={65535}
                            value={form.port}
                            onChange={(e) => setForm({ ...form, port: Number(e.target.value) })}
                          />
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <div className="flex-1">
                          <label className={labelCls}>Username (optional)</label>
                          <input
                            className={inputCls}
                            value={form.username}
                            onChange={(e) => setForm({ ...form, username: e.target.value })}
                          />
                        </div>
                        <div className="flex-1">
                          <label className={labelCls}>
                            Password{form.editingId ? ' (blank keeps stored)' : ''}
                          </label>
                          <input
                            className={inputCls}
                            type="password"
                            value={form.password}
                            onChange={(e) => setForm({ ...form, password: e.target.value })}
                          />
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className={labelCls}>SSH Host</label>
                        <div className="flex gap-2">
                          <select
                            className={inputCls}
                            value={form.sshHostId}
                            onChange={(e) => setForm({ ...form, sshHostId: e.target.value })}
                          >
                            <option value="">Select a host...</option>
                            {config.proxy.sshHosts.map((h) => (
                              <option key={h.id} value={h.id}>
                                {h.name} ({h.username}@{h.host}:{h.port})
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setSshEditor({ open: true, editing: null })}
                            className="whitespace-nowrap rounded-lg border border-neutral-300 px-2 text-xs text-neutral-600 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                          >
                            + Add SSH Host
                          </button>
                        </div>
                      </div>
                      <div className="flex items-end gap-3">
                        <div className="w-40">
                          <label className={labelCls}>Local SOCKS5 Port</label>
                          <input
                            className={inputCls}
                            type="number"
                            min={1024}
                            max={65535}
                            value={form.localSocksPort}
                            onChange={(e) =>
                              setForm({ ...form, localSocksPort: Number(e.target.value) })
                            }
                          />
                        </div>
                        <label className="flex items-center gap-2 pb-1.5 text-sm text-neutral-600 dark:text-neutral-300">
                          <input
                            type="checkbox"
                            checked={form.autoReconnect}
                            onChange={(e) => setForm({ ...form, autoReconnect: e.target.checked })}
                          />
                          Auto-Reconnect
                        </label>
                      </div>
                    </>
                  )}
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setForm(null)}
                      className="rounded-lg px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveProfile()}
                      disabled={busyId === 'form'}
                      className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      {form.editingId ? 'Save Changes' : 'Add Profile'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'hosts' && (
            <div className="space-y-3">
              {config.proxy.sshHosts.length === 0 && (
                <p className="text-sm text-neutral-500 dark:text-neutral-400">No SSH hosts yet.</p>
              )}
              {config.proxy.sshHosts.map((host) => (
                <div
                  key={host.id}
                  className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-neutral-800 dark:text-neutral-100">
                        {host.name}
                      </span>
                      <Badge tone="neutral">{host.authType === 'password' ? 'PASSWORD' : 'KEY'}</Badge>
                      {host.jumpHostId && (
                        <Badge tone="neutral">via {hostById(host.jumpHostId)?.name ?? 'jump'}</Badge>
                      )}
                      {host.knownHostFingerprint ? (
                        <Badge tone="green">TRUSTED</Badge>
                      ) : (
                        <Badge tone="amber">UNTRUSTED</Badge>
                      )}
                      {host.requiresReauth && <Badge tone="amber">RE-AUTH REQUIRED</Badge>}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void testHost(host.id)}
                        disabled={busyId !== null}
                        className="rounded px-2 py-1 text-xs text-sky-600 hover:bg-sky-50 disabled:opacity-50 dark:text-sky-400 dark:hover:bg-sky-950"
                      >
                        {busyId === `test-${host.id}` ? 'Testing...' : 'Test'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSshEditor({ open: true, editing: host })}
                        className="rounded px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeHost(host.id)}
                        className="rounded p-1 text-neutral-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950"
                        title="Delete host"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </div>
                  </div>
                  <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                    {host.username}@{host.host}:{host.port}
                  </div>
                  {host.knownHostFingerprint && (
                    <div className="mt-1 flex items-center gap-2 text-xs">
                      <KeyRound className="h-3 w-3 text-emerald-600 dark:text-emerald-400" aria-hidden />
                      <span className="break-all font-mono text-neutral-500 dark:text-neutral-400">
                        {host.knownHostFingerprint}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void window.liteboxApi
                            .upsertSshHost({
                              id: host.id,
                              name: host.name,
                              host: host.host,
                              port: host.port,
                              username: host.username,
                              authType: host.authType,
                              resetKnownHost: true,
                            })
                            .then(onConfigChanged)
                            .catch((err) => setError(String(err)));
                        }}
                        className="whitespace-nowrap text-amber-600 hover:underline dark:text-amber-400"
                      >
                        Reset known host key
                      </button>
                    </div>
                  )}
                  {testResultLine(host.id)}
                </div>
              ))}
              <button
                type="button"
                onClick={() => setSshEditor({ open: true, editing: null })}
                className="flex items-center gap-1 rounded-lg border border-dashed border-neutral-300 px-3 py-2 text-sm text-neutral-500 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
              >
                <Plus className="h-4 w-4" aria-hidden /> Add SSH Host
              </button>
            </div>
          )}
        </div>
      </div>

      {sshEditor.open && (
        <SshHostModal
          hosts={config.proxy.sshHosts}
          editing={sshEditor.editing}
          onSaved={() => {
            setSshEditor({ open: false, editing: null });
            void window.liteboxApi.getConfig().then(onConfigChanged).catch(() => undefined);
          }}
          onClose={() => setSshEditor({ open: false, editing: null })}
        />
      )}
    </div>
  );
}
