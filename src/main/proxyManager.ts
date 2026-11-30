import { EventEmitter } from 'node:events';
import { app, type Session } from 'electron';
import type {
  AppConfig,
  ProxyStatus,
  SshHostConfig,
  SshHostDraft,
  SshTunnelProfile,
  StandardProxyProfile,
  TunnelState,
} from '../shared/types';
import { decryptSecret } from './cryptoStore';
import { ProxyRelay } from './proxyRelay';
import {
  resolveJumpChain,
  SshTunnelManager,
  TunnelError,
  type SshEndpointOptions,
  type TunnelOptions,
} from './sshTunnelManager';
import { getConfigStore, sanitizeConfig } from './configStore';
import { testStandardProxy, testSshEndpoint, type ProxyTestDiagnostics } from './proxyTester';

/**
 * Unified routing coordinator (Sub-Phase 3.4).
 *
 * The persist:shared-apps session is permanently bound to the loopback
 * relay; this class decides which upstream the relay uses. Every failure
 * path - SSH drop, host-key mismatch, port conflict, DPAPI failure,
 * reconnect - keeps the relay in KILL_SWITCH_LOCKED and severs live
 * connections. Nothing ever falls back to DIRECT implicitly.
 */

export interface ProxyState {
  status: ProxyStatus;
  enabled: boolean;
  activeProfileId: string | null;
  label: string;
  tunnelState: TunnelState;
  error: string | null;
}

export interface HostKeyPromptPayload {
  sshHostId: string;
  host: string;
  port: number;
  fingerprint: string;
}

export class ProxyManager extends EventEmitter {
  private readonly sharedSession: Session;
  private readonly boundSessions = new Set<Session>();
  private readonly relay: ProxyRelay;
  private readonly tunnel: SshTunnelManager;
  private enabled = false;
  private activeProfileId: string | null = null;
  private pendingTunnelProfileId: string | null = null;
  private lastError: string | null = null;

  constructor(sharedSession: Session) {
    super();
    this.sharedSession = sharedSession;
    this.boundSessions.add(sharedSession);
    this.relay = new ProxyRelay({ requireAuth: true });
    this.tunnel = new SshTunnelManager();
    this.wireTunnelEvents();
  }

  /** Binds an additional isolated service session to the relay & WebRTC policy. */
  async bindSession(targetSession: Session): Promise<void> {
    if (this.boundSessions.has(targetSession)) {
      return;
    }
    this.boundSessions.add(targetSession);
    const port = this.relay.getPort();
    if (port > 0) {
      await targetSession.setProxy({
        proxyRules: `127.0.0.1:${port}`,
        proxyBypassRules: '<-loopback>',
      });
    }
    this.applyWebRtcPolicyTo(targetSession);
  }

  getRelay(): ProxyRelay {
    return this.relay;
  }

  getTunnel(): SshTunnelManager {
    return this.tunnel;
  }

  getState(): ProxyState {
    const config = getConfigStore().getConfig();
    const profile = config.proxy.profiles.find((p) => p.id === this.activeProfileId);
    let label = 'Direct';
    if (this.relay.getState() === 'KILL_SWITCH_LOCKED') {
      label = 'Kill switch locked';
    } else if (this.relay.getState() === 'PROXY_ACTIVE' && profile) {
      label =
        profile.type === 'ssh_tunnel'
          ? `SSH Tunnel :${profile.localSocksPort}`
          : `${profile.name}`;
    } else if (this.tunnel.getState() === 'TUNNEL_CONNECTING' && profile) {
      label = 'SSH Connecting...';
    }
    return {
      status: this.relay.getState(),
      enabled: this.enabled,
      activeProfileId: this.activeProfileId,
      label,
      tunnelState: this.tunnel.getState(),
      error: this.lastError,
    };
  }

  private emitState(): void {
    this.emit('state', this.getState());
  }

  private wireTunnelEvents(): void {
    this.tunnel.on('state', (state: TunnelState) => {
      if (state === 'TUNNEL_READY' && this.pendingTunnelProfileId) {
        const profile = getConfigStore()
          .getConfig()
          .proxy.profiles.find(
            (p): p is SshTunnelProfile =>
              p.id === this.pendingTunnelProfileId && p.type === 'ssh_tunnel',
          );
        if (profile) {
          this.relay.setProxy({
            protocol: 'socks5',
            host: '127.0.0.1',
            port: profile.localSocksPort,
          });
        }
      } else if (state !== 'TUNNEL_READY') {
        // CONNECTING / RECONNECTING / DROPPED / *MISMATCH / PORT_IN_USE:
        // fail closed while the tunnel is anything but READY.
        if (this.relay.getState() !== 'DIRECT') {
          this.relay.lockKillSwitch();
          void this.flushConnections();
        }
      }
      this.emitState();
    });
    this.tunnel.on('hostKeyUnknown', (payload: HostKeyPromptPayload) => {
      this.emit('hostKeyPrompt', payload);
    });
  }

  private async flushConnections(): Promise<void> {
    this.relay.closeAllSockets();
    for (const sess of this.boundSessions) {
      try {
        await sess.closeAllConnections();
      } catch {
        // best effort
      }
    }
  }

  /** Starts the relay, binds the shared session, applies startup state. */
  async init(): Promise<number> {
    const port = await this.relay.start();
    // Permanent binding: Chromium always talks to the loopback relay; the
    // relay owns upstream choice and the kill switch. Bypass rule <-loopback> (no implicit loopback bypass).
    // '<-loopback>' removes Chromium's implicit loopback bypass so that ALL
    // session traffic (including 127.0.0.1/localhost pages) goes through the
    // relay and obeys the kill switch, as the spec requires.
    await this.sharedSession.setProxy({
      proxyRules: `127.0.0.1:${port}`,
      proxyBypassRules: '<-loopback>',
    });
    // Answer only the relay's own 407 challenge, with the per-session secret.
    app.on('login', (event, _contents, _request, authInfo, callback) => {
      const creds = this.relay.getAccessCredentials();
      if (creds && authInfo.isProxy && authInfo.host === '127.0.0.1' && authInfo.port === port) {
        event.preventDefault();
        callback(creds.username, creds.password);
      }
    });
    this.applyWebRtcPolicy();

    const config = getConfigStore().getConfig();
    if (config.proxy.enabled) {
      // Never boot in DIRECT when proxying was on: lock first, then try to
      // bring the active profile up without blocking window creation.
      this.enabled = true;
      this.activeProfileId = config.proxy.activeProfileId;
      this.relay.lockKillSwitch();
      this.emitState();
      if (config.proxy.activeProfileId) {
        const startupProfileId = config.proxy.activeProfileId;
        void this.activateProfile(startupProfileId).catch((err) => {
          // Persisted profile vanished or failed to start: stay locked,
          // never fall back to DIRECT silently.
          this.activeProfileId = null;
          persistProxyPatch({ activeProfileId: null });
          this.relay.lockKillSwitch();
          this.lastError = err instanceof Error ? err.message : String(err);
          this.emitState();
        });
      }
    }
    console.log(`[litebox] proxy relay on 127.0.0.1:${port} state=${this.relay.getState()}`);
    return port;
  }

  /** Applies the WebRTC IP policy to all bound sessions. */
  applyWebRtcPolicy(): void {
    for (const sess of this.boundSessions) {
      this.applyWebRtcPolicyTo(sess);
    }
  }

  private applyWebRtcPolicyTo(targetSession: Session): void {
    const blockUdp = getConfigStore().getConfig().privacy.blockWebRtcNonProxiedUdp;
    const policy = blockUdp ? 'disable_non_proxied_udp' : 'default_public_interface_only';
    const sessionWithPolicy = targetSession as Session & {
      setWebRTCIPHandlingPolicy?: (p: string) => void;
    };
    if (typeof sessionWithPolicy.setWebRTCIPHandlingPolicy === 'function') {
      sessionWithPolicy.setWebRTCIPHandlingPolicy(policy);
    }
  }

  async setEnabled(enabled: boolean): Promise<ProxyState> {
    this.enabled = enabled;
    persistProxyPatch({ enabled });
    if (!enabled) {
      this.pendingTunnelProfileId = null;
      await this.tunnel.stopTunnel();
      this.relay.setDirect();
      await this.flushConnections();
      this.lastError = null;
      this.emitState();
      return this.getState();
    }
    const profileId = this.activeProfileId ?? getConfigStore().getConfig().proxy.activeProfileId;
    if (!profileId) {
      this.relay.lockKillSwitch();
      this.emitState();
      return this.getState();
    }
    return this.activateProfile(profileId);
  }

  /**
   * Removes a profile. Removing the active profile disables routing and
   * clears activeProfileId in memory and on disk, so a later
   * setEnabled(true) with no profile locks the kill switch instead of
   * resolving a stale id.
   */
  async removeProfile(profileId: string): Promise<AppConfig> {
    const store = getConfigStore();
    const wasActive = this.activeProfileId === profileId;
    if (wasActive) {
      await this.setEnabled(false);
      this.activeProfileId = null;
    }
    store.updateTrusted({
      proxy: {
        activeProfileId: wasActive ? null : store.getConfig().proxy.activeProfileId,
        profiles: store.getConfig().proxy.profiles.filter((p) => p.id !== profileId),
      },
    });
    return sanitizeConfig(store.getConfig());
  }

  async activateProfile(profileId: string): Promise<ProxyState> {
    const config = getConfigStore().getConfig();
    const profile = config.proxy.profiles.find((p) => p.id === profileId);
    if (!profile) {
      throw new Error('Proxy profile not found.');
    }
    this.enabled = true;
    this.activeProfileId = profileId;
    this.lastError = null;
    persistProxyPatch({ enabled: true, activeProfileId: profileId });

    if (profile.type === 'standard') {
      await this.activateStandard(profile);
    } else {
      await this.activateTunnel(profile);
    }
    this.emitState();
    return this.getState();
  }

  private async activateStandard(profile: StandardProxyProfile): Promise<void> {
    this.pendingTunnelProfileId = null;
    await this.tunnel.stopTunnel();
    if (profile.requiresReauth) {
      this.relay.lockKillSwitch();
      await this.flushConnections();
      this.lastError = 'REAUTH_REQUIRED: stored password must be re-entered for this profile.';
      this.emitState();
      return;
    }
    let password: string | null = null;
    if (profile.encryptedPasswordB64) {
      const decrypted = await decryptSecret(profile.encryptedPasswordB64);
      if (!decrypted.ok) {
        this.markProfileReauth(profile.id);
        this.relay.lockKillSwitch();
        await this.flushConnections();
        this.lastError = 'DPAPI_MISMATCH: stored password cannot be decrypted on this machine.';
        this.emitState();
        return;
      }
      password = decrypted.value;
    }
    this.relay.setProxy({
      protocol: profile.protocol,
      host: profile.host,
      port: profile.port,
      username: profile.username,
      password,
    });
    await this.flushConnections();
  }

  private async activateTunnel(profile: SshTunnelProfile): Promise<void> {
    // Lock immediately while the SSH handshake runs.
    this.relay.lockKillSwitch();
    // A previous tunnel may still hold the local port; stop it first.
    await this.tunnel.stopTunnel();
    await this.flushConnections();
    this.pendingTunnelProfileId = profile.id;

    try {
      const options = await this.buildTunnelOptions(profile);
      await this.tunnel.startTunnel(options);
      // TUNNEL_READY event flips the relay to PROXY_ACTIVE.
    } catch (err) {
      this.pendingTunnelProfileId = null;
      const tunnelErr =
        err instanceof TunnelError ? err : new TunnelError('TUNNEL_ERROR', String(err));
      this.lastError = `${tunnelErr.code}: ${tunnelErr.message}`;
      this.relay.lockKillSwitch();
      await this.flushConnections();
      this.emitState();
    }
  }

  /* ------------------- Out-of-band testing (Sub-Phase 4.2) ------------------- */

  /** Tests a saved profile (standard or tunnel) without touching routing. */
  async testProxyProfile(profileId: string): Promise<ProxyTestDiagnostics> {
    const config = getConfigStore().getConfig();
    const profile = config.proxy.profiles.find((p) => p.id === profileId);
    if (!profile) {
      return { ok: false, errorCode: 'TUNNEL_ERROR', error: 'Proxy profile not found.' };
    }
    if (profile.type === 'standard') {
      let password: string | null = null;
      if (profile.encryptedPasswordB64) {
        const decrypted = await decryptSecret(profile.encryptedPasswordB64);
        if (!decrypted.ok) {
          this.markProfileReauth(profile.id);
          return {
            ok: false,
            errorCode: 'DPAPI_MISMATCH',
            error: 'Stored password cannot be decrypted on this machine.',
          };
        }
        password = decrypted.value;
      }
      return testStandardProxy({
        protocol: profile.protocol,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        password,
      });
    }
    return this.testSshHost(profile.sshHostId);
  }

  /** Tests an unsaved standard-proxy form draft (plaintext from the form). */
  async testStandardDraft(draft: {
    protocol: StandardProxyProfile['protocol'];
    host: string;
    port: number;
    username?: string | null;
    password?: string | null;
  }): Promise<ProxyTestDiagnostics> {
    return testStandardProxy({
      protocol: draft.protocol,
      host: draft.host,
      port: draft.port,
      username: draft.username ?? null,
      password: draft.password ?? null,
    });
  }

  /** Tests a saved SSH host, honoring its jump chain and TOFU state. */
  async testSshHost(sshHostId: string): Promise<ProxyTestDiagnostics> {
    const config = getConfigStore().getConfig();
    const host = config.proxy.sshHosts.find((h) => h.id === sshHostId);
    if (!host) {
      return { ok: false, errorCode: 'TUNNEL_ERROR', error: 'SSH host not found.' };
    }
    try {
      const chain = resolveJumpChain(sshHostId, config.proxy.sshHosts);
      const endpoint = await this.resolveEndpoint(host, config);
      let jump: SshEndpointOptions | undefined;
      if (chain.length > 1) {
        const jumpHost = config.proxy.sshHosts.find((h) => h.id === chain[1]);
        if (!jumpHost) {
          return { ok: false, errorCode: 'TUNNEL_ERROR', error: 'Jump host not found.' };
        }
        jump = await this.resolveEndpoint(jumpHost, config);
      }
      return await testSshEndpoint(endpoint, jump, (payload) => this.emit('hostKeyPrompt', payload));
    } catch (err) {
      if (err instanceof TunnelError) {
        return { ok: false, errorCode: err.code, error: err.message };
      }
      return { ok: false, errorCode: 'TUNNEL_ERROR', error: String(err) };
    }
  }

  /** Tests an unsaved SSH host form draft (plaintext secrets from the form). */
  async testSshHostDraft(draft: SshHostDraft): Promise<ProxyTestDiagnostics> {
    const config = getConfigStore().getConfig();
    const existing = draft.id
      ? config.proxy.sshHosts.find((h) => h.id === draft.id)
      : undefined;
    let saved: SshEndpointOptions | undefined;
    if (existing) {
      try {
        saved = await this.resolveEndpoint(existing, config);
      } catch (err) {
        if (err instanceof TunnelError) {
          return { ok: false, errorCode: err.code, error: err.message };
        }
        return { ok: false, errorCode: 'TUNNEL_ERROR', error: String(err) };
      }
    }
    const endpoint: SshEndpointOptions = {
      sshHostId: draft.id ?? 'draft',
      host: draft.host,
      port: draft.port,
      username: draft.username,
      password:
        draft.authType === 'password'
          ? (draft.password ?? (draft.clearPassword ? undefined : saved?.password))
          : undefined,
      privateKey:
        draft.authType === 'privateKey' && draft.keySource !== 'file'
          ? (draft.privateKey ?? saved?.privateKey)
          : undefined,
      privateKeyPath:
        draft.authType === 'privateKey' && draft.keySource === 'file'
          ? (draft.privateKeyPath ?? saved?.privateKeyPath)
          : undefined,
      passphrase: draft.passphrase ?? (draft.clearPassphrase ? undefined : saved?.passphrase),
      knownHostFingerprint: draft.resetKnownHost ? null : (existing?.knownHostFingerprint ?? null),
      keepaliveIntervalSec: draft.keepaliveIntervalSec ?? 15,
    };
    let jump: SshEndpointOptions | undefined;
    if (draft.jumpHostId) {
      const jumpHost = config.proxy.sshHosts.find((h) => h.id === draft.jumpHostId);
      if (!jumpHost) {
        return { ok: false, errorCode: 'TUNNEL_ERROR', error: 'Jump host not found.' };
      }
      jump = await this.resolveEndpoint(jumpHost, config);
    }
    try {
      return await testSshEndpoint(endpoint, jump, (payload) => this.emit('hostKeyPrompt', payload));
    } catch (err) {
      if (err instanceof TunnelError) {
        return { ok: false, errorCode: err.code, error: err.message };
      }
      return { ok: false, errorCode: 'TUNNEL_ERROR', error: String(err) };
    }
  }

  /** Resolves an SSH host + jump chain + decrypted secrets into options. */
  private async buildTunnelOptions(profile: SshTunnelProfile): Promise<TunnelOptions> {
    const config = getConfigStore().getConfig();
    const chain = resolveJumpChain(profile.sshHostId, config.proxy.sshHosts);
    const targetHost = config.proxy.sshHosts.find((h) => h.id === chain[0]);
    if (!targetHost) {
      throw new TunnelError('TUNNEL_ERROR', 'SSH host not found for tunnel profile.');
    }
    const endpoint = await this.resolveEndpoint(targetHost, config);
    let jump: SshEndpointOptions | undefined;
    if (chain.length > 1) {
      const jumpHost = config.proxy.sshHosts.find((h) => h.id === chain[1]);
      if (!jumpHost) {
        throw new TunnelError('TUNNEL_ERROR', 'Jump host not found.');
      }
      jump = await this.resolveEndpoint(jumpHost, config);
    }
    return {
      ...endpoint,
      localSocksPort: profile.localSocksPort,
      autoReconnect: profile.autoReconnect,
      jump,
    };
  }

  private async resolveEndpoint(
    host: SshHostConfig,
    config: AppConfig,
  ): Promise<SshEndpointOptions> {
    const endpoint: SshEndpointOptions = {
      sshHostId: host.id,
      host: host.host,
      port: host.port,
      username: host.username,
      knownHostFingerprint: host.knownHostFingerprint,
      keepaliveIntervalSec: host.keepaliveIntervalSec,
    };
    if (host.requiresReauth) {
      throw new TunnelError(
        'REAUTH_REQUIRED',
        `Stored secrets for ${host.name} must be re-entered.`,
      );
    }
    const decryptOrThrow = async (blob: string | null, field: string): Promise<string | undefined> => {
      if (!blob) {
        return undefined;
      }
      const decrypted = await decryptSecret(blob);
      if (!decrypted.ok) {
        this.markSshHostReauth(host.id);
        throw new TunnelError(
          'DPAPI_MISMATCH',
          `Stored ${field} for ${host.name} cannot be decrypted on this machine.`,
        );
      }
      return decrypted.value;
    };
    endpoint.password = await decryptOrThrow(host.encryptedPasswordB64, 'password');
    endpoint.privateKey = await decryptOrThrow(host.encryptedPrivateKeyB64, 'private key');
    endpoint.passphrase = await decryptOrThrow(host.encryptedPassphraseB64, 'key passphrase');
    endpoint.privateKeyPath = host.privateKeyPath ?? undefined;
    void config;
    return endpoint;
  }

  private markProfileReauth(profileId: string): void {
    const store = getConfigStore();
    const config = store.getConfig();
    store.updateTrusted({
      proxy: {
        profiles: config.proxy.profiles.map((p) =>
          p.id === profileId ? ({ ...p, requiresReauth: true } as typeof p) : p,
        ),
      },
    });
  }

  private markSshHostReauth(sshHostId: string): void {
    const store = getConfigStore();
    const config = store.getConfig();
    store.updateTrusted({
      proxy: {
        sshHosts: config.proxy.sshHosts.map((h) =>
          h.id === sshHostId ? { ...h, requiresReauth: true } : h,
        ),
      },
    });
  }

  async shutdown(): Promise<void> {
    await this.tunnel.stopTunnel();
    await this.relay.stop();
  }
}

function persistProxyPatch(patch: { enabled?: boolean; activeProfileId?: string | null }): void {
  getConfigStore().updateConfig({ proxy: patch });
}
