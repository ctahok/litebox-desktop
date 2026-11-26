import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { httpsGetOverStream, parseIpifyJson } from './httpProbe';
import net from 'node:net';
import { Client as SshClient, type ConnectConfig } from 'ssh2';
import type { TunnelState } from '../shared/types';

/**
 * SSH-to-SOCKS5 tunnel engine (Sub-Phase 3.3).
 *
 * Builds `ssh -D` equivalents entirely in-process with the pure-JS ssh2
 * stack: a local RFC 1928 SOCKS5 listener on 127.0.0.1:<customPort> whose
 * CONNECT requests are forwarded as direct-tcpip channels through the SSH
 * connection (optionally via a jump host). Domain names travel as ATYP 0x03
 * strings, so the remote SSH server always resolves DNS.
 *
 * Fail-closed everywhere: host-key problems, port conflicts and upstream
 * drops never fall back to direct traffic - the tunnel only ever reports a
 * state; proxyManager keeps the relay locked during every non-READY state.
 */

export interface SshEndpointOptions {
  sshHostId: string;
  host: string;
  port: number;
  username: string;
  /** Plaintext secret, resolved in main memory only; never persisted. */
  password?: string;
  /** Inline private key contents, resolved in main memory only. */
  privateKey?: string;
  /** Local private key file path. */
  privateKeyPath?: string;
  passphrase?: string;
  knownHostFingerprint: string | null;
  keepaliveIntervalSec: number;
}

export interface TunnelOptions extends SshEndpointOptions {
  localSocksPort: number;
  autoReconnect: boolean;
  /** Optional ProxyJump endpoint (its own jump is ignored - one level). */
  jump?: SshEndpointOptions;
}

export type TunnelErrorCode =
  | 'AUTH_FAILED'
  | 'HOST_KEY_UNKNOWN'
  | 'HOST_KEY_MISMATCH'
  | 'CONNECTION_REFUSED'
  | 'TIMEOUT'
  | 'KEY_PARSE_ERROR'
  | 'PORT_IN_USE'
  | 'SOCKS4A_UNSUPPORTED'
  | 'DPAPI_MISMATCH'
  | 'REAUTH_REQUIRED'
  | 'TUNNEL_ERROR';

export class TunnelError extends Error {
  readonly code: TunnelErrorCode;
  readonly fingerprint?: string;
  constructor(code: TunnelErrorCode, message: string, fingerprint?: string) {
    super(message);
    this.code = code;
    this.fingerprint = fingerprint;
  }
}

const RECONNECT_BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000];

export class SshTunnelManager extends EventEmitter {
  private socksServer: net.Server | null = null;
  private client: SshClient | null = null;
  private jumpClient: SshClient | null = null;
  private readonly socksSockets = new Set<net.Socket>();
  private readonly channels = new Set<import('ssh2').ClientChannel>();
  private options: TunnelOptions | null = null;
  private stopping = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private currentState: TunnelState = 'TUNNEL_STOPPED';

  getState(): TunnelState {
    return this.currentState;
  }

  private setState(state: TunnelState): void {
    if (this.currentState !== state) {
      this.currentState = state;
      this.emit('state', state);
    }
  }

  async startTunnel(options: TunnelOptions): Promise<void> {
    this.options = options;
    this.stopping = false;
    this.reconnectAttempt = 0;
    this.setState('TUNNEL_CONNECTING');
    await this.startSocksListener(options.localSocksPort);
    try {
      await this.connectSsh(options);
    } catch (err) {
      await this.stopSocksListener();
      this.setState('TUNNEL_DROPPED');
      throw err;
    }
    this.setState('TUNNEL_READY');
  }

  async stopTunnel(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    await this.stopSocksListener();
    for (const channel of this.channels) {
      channel.destroy();
    }
    this.channels.clear();
    if (this.client) {
      this.client.end();
      this.client = null;
    }
    if (this.jumpClient) {
      this.jumpClient.end();
      this.jumpClient = null;
    }
    this.setState('TUNNEL_STOPPED');
  }

  /* ------------------------------ SOCKS5 server ----------------------------- */

  private startSocksListener(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.handleSocksClient(socket));
      server.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          reject(new TunnelError('PORT_IN_USE', `Local port ${port} is already in use.`));
        } else {
          reject(new TunnelError('TUNNEL_ERROR', err.message));
        }
      });
      server.listen(port, '127.0.0.1', () => {
        this.socksServer = server;
        resolve();
      });
    });
  }

  private async stopSocksListener(): Promise<void> {
    for (const socket of this.socksSockets) {
      socket.destroy();
    }
    this.socksSockets.clear();
    if (this.socksServer) {
      const server = this.socksServer;
      this.socksServer = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  private handleSocksClient(socket: net.Socket): void {
    this.socksSockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.socksSockets.delete(socket));

    let buffer = Buffer.alloc(0);
    let stage: 'greeting' | 'request' | 'established' = 'greeting';

    const fail = (replyCode: number) => {
      if (!socket.destroyed) {
        // VER=5, REP=replyCode, RSV, ATYP=IPv4, BND.ADDR=0, BND.PORT=0
        socket.write(Buffer.from([0x05, replyCode, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        socket.end();
      }
    };

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        if (stage === 'greeting') {
          if (buffer.length < 2) {
            return;
          }
          const nMethods = buffer[1];
          if (buffer.length < 2 + nMethods) {
            return;
          }
          const version = buffer[0];
          const methods = buffer.subarray(2, 2 + nMethods);
          buffer = buffer.subarray(2 + nMethods);
          if (version !== 0x05 || !methods.includes(0x00)) {
            socket.off('data', onData);
            socket.write(Buffer.from([0x05, 0xff]));
            socket.end();
            return;
          }
          socket.write(Buffer.from([0x05, 0x00])); // NO AUTH
          stage = 'request';
        }
        if (stage === 'request') {
          if (buffer.length < 4) {
            return;
          }
          const [, command, , atyp] = buffer;
          if (command !== 0x01) {
            // BIND / UDP ASSOCIATE: Command not supported.
            socket.off('data', onData);
            fail(0x07);
            return;
          }
          let host: string;
          let offset: number;
          if (atyp === 0x01) {
            if (buffer.length < 4 + 4 + 2) {
              return;
            }
            host = [...buffer.subarray(4, 8)].join('.');
            offset = 8;
          } else if (atyp === 0x03) {
            if (buffer.length < 5) {
              return;
            }
            const hostLength = buffer[4];
            if (buffer.length < 5 + hostLength + 2) {
              return;
            }
            // Domain name string, passed through unresolved (remote DNS).
            host = buffer.subarray(5, 5 + hostLength).toString('utf8');
            offset = 5 + hostLength;
          } else if (atyp === 0x04) {
            if (buffer.length < 4 + 16 + 2) {
              return;
            }
            const parts: string[] = [];
            for (let i = 0; i < 16; i += 2) {
              parts.push(buffer.readUInt16BE(4 + i).toString(16));
            }
            host = parts.join(':');
            offset = 4 + 16;
          } else {
            socket.off('data', onData);
            fail(0x08); // Address type not supported
            return;
          }
          const port = buffer.readUInt16BE(offset);
          const initialData = buffer.subarray(offset + 2);
          buffer = Buffer.alloc(0);
          stage = 'established';
          socket.off('data', onData);
          this.forwardThroughSsh(host, port, socket, initialData, fail);
        }
      } catch {
        socket.off('data', onData);
        socket.destroy();
      }
    };
    socket.on('data', onData);
  }

  private forwardThroughSsh(
    host: string,
    port: number,
    socket: net.Socket,
    initialData: Buffer,
    fail: (code: number) => void,
  ): void {
    const client = this.client;
    if (!client) {
      fail(0x05); // connection refused - tunnel not ready
      return;
    }
    client.forwardOut('127.0.0.1', socket.remotePort ?? 0, host, port, (err, channel) => {
      if (err) {
        fail(0x05);
        return;
      }
      this.channels.add(channel);
      // VER=5, REP=0 success, RSV, ATYP=IPv4, BND=0.0.0.0:0
      socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
      if (initialData.length > 0) {
        channel.write(initialData);
      }
      channel.pipe(socket);
      socket.pipe(channel);
      channel.on('close', () => {
        this.channels.delete(channel);
        socket.destroy();
      });
      socket.on('close', () => {
        this.channels.delete(channel);
        channel.destroy();
      });
      channel.on('error', () => channel.destroy());
    });
  }

  /* ------------------------------- SSH clients ------------------------------ */

  private buildConnectConfig(
    endpoint: SshEndpointOptions,
    sock?: import('ssh2').ClientChannel,
  ): ConnectConfig {
    const config: ConnectConfig = {
      host: endpoint.host,
      port: endpoint.port,
      username: endpoint.username,
      readyTimeout: 15_000,
      keepaliveInterval: Math.max(1, endpoint.keepaliveIntervalSec) * 1000,
      keepaliveCountMax: 3,
      // No hostHash: ssh2 passes the raw host key blob, which we hash
      // ourselves into the OpenSSH-style SHA256:<base64, unpadded> form.
      hostVerifier: (rawKey: Buffer) => this.verifyHostKey(endpoint, rawKey),
      ...(sock ? { sock } : {}),
    };
    if (endpoint.privateKey || endpoint.privateKeyPath) {
      const key = endpoint.privateKey ?? readFileSync(endpoint.privateKeyPath!, 'utf8');
      config.privateKey = key;
      if (endpoint.passphrase) {
        config.passphrase = endpoint.passphrase;
      }
    } else if (endpoint.password) {
      config.password = endpoint.password;
    }
    return config;
  }

  private verifyHostKey(endpoint: SshEndpointOptions, rawKey: Buffer): boolean {
    const fingerprint =
      'SHA256:' + createHash('sha256').update(rawKey).digest('base64').replace(/=+$/, '');
    if (endpoint.knownHostFingerprint === null) {
      // TOFU: reject and surface the fingerprint for a user trust decision.
      this.emit('hostKeyUnknown', {
        sshHostId: endpoint.sshHostId,
        host: endpoint.host,
        port: endpoint.port,
        fingerprint,
      });
      return false;
    }
    if (endpoint.knownHostFingerprint !== fingerprint) {
      // Possible MITM: hard reject, kill switch stays locked.
      this.emit('hostKeyMismatch', {
        sshHostId: endpoint.sshHostId,
        host: endpoint.host,
        port: endpoint.port,
        fingerprint,
        expected: endpoint.knownHostFingerprint,
      });
      return false;
    }
    return true;
  }

  private connectOne(endpoint: SshEndpointOptions, sock?: import('ssh2').ClientChannel): Promise<SshClient> {
    return new Promise((resolve, reject) => {
      const client = new SshClient();
      let settled = false;
      let unknownFingerprint: string | null = null;
      const onHostKeyUnknown = (payload: { sshHostId: string; fingerprint: string }) => {
        if (payload.sshHostId === endpoint.sshHostId) {
          unknownFingerprint = payload.fingerprint;
        }
      };
      this.on('hostKeyUnknown', onHostKeyUnknown);

      const finish = (fn: () => void) => {
        if (!settled) {
          settled = true;
          this.removeListener('hostKeyUnknown', onHostKeyUnknown);
          fn();
        }
      };

      client.on('ready', () => finish(() => resolve(client)));
      client.on('error', (err: Error & { level?: string; code?: string }) => {
        finish(() => {
          if (unknownFingerprint) {
            reject(
              new TunnelError(
                'HOST_KEY_UNKNOWN',
                `Unknown host key for ${endpoint.host}:${endpoint.port}.`,
                unknownFingerprint,
              ),
            );
            return;
          }
          const message = err.message ?? 'SSH error';
          if (/authentication|auth/i.test(message) || err.level === 'authentication') {
            reject(new TunnelError('AUTH_FAILED', message));
          } else if (/ECONNREFUSED/.test(message)) {
            reject(new TunnelError('CONNECTION_REFUSED', message));
          } else if (/timed out|timeout/i.test(message)) {
            reject(new TunnelError('TIMEOUT', message));
          } else if (/parse|key/i.test(message)) {
            reject(new TunnelError('KEY_PARSE_ERROR', message));
          } else if (/host key/i.test(message) || /denied \(verification failed\)/i.test(message)) {
            reject(new TunnelError('HOST_KEY_MISMATCH', message));
          } else {
            reject(new TunnelError('TUNNEL_ERROR', message));
          }
        });
        client.end();
      });

      try {
        client.connect(this.buildConnectConfig(endpoint, sock));
      } catch (err) {
        finish(() => {
          const message = err instanceof Error ? err.message : String(err);
          reject(new TunnelError('KEY_PARSE_ERROR', message));
        });
      }
    });
  }

  /**
   * Out-of-band connectivity test (Sub-Phase 4.2): connects to the target
   * (through the jump host when given), fetches the exit IP through a
   * forwardOut channel, and tears everything down. Never starts the local
   * SOCKS listener and never disturbs a live tunnel on this instance.
   */
  async testConnection(
    endpoint: SshEndpointOptions,
    jump?: SshEndpointOptions,
  ): Promise<{ latencyMs: number; exitIp: string }> {
    const started = Date.now();
    let jumpClient: SshClient | null = null;
    let client: SshClient | null = null;
    try {
      if (jump) {
        jumpClient = await this.connectOne(jump);
        const stream = await new Promise<import('ssh2').ClientChannel>((resolve, reject) => {
          jumpClient!.forwardOut('127.0.0.1', 0, endpoint.host, endpoint.port, (err, s) =>
            err ? reject(err) : resolve(s),
          );
        });
        client = await this.connectOne(endpoint, stream);
      } else {
        client = await this.connectOne(endpoint);
      }
      const channel = await new Promise<import('ssh2').ClientChannel>((resolve, reject) => {
        client!.forwardOut('127.0.0.1', 0, 'api.ipify.org', 443, (err, s) =>
          err ? reject(err) : resolve(s),
        );
      });
      let exitIp: string;
      try {
        exitIp = parseIpifyJson(await httpsGetOverStream(channel, 'api.ipify.org', '/?format=json'));
      } catch {
        const fallback = await new Promise<import('ssh2').ClientChannel>((resolve, reject) => {
          client!.forwardOut('127.0.0.1', 0, 'ifconfig.me', 443, (err, s) =>
            err ? reject(err) : resolve(s),
          );
        });
        exitIp = (await httpsGetOverStream(fallback, 'ifconfig.me', '/ip')).trim();
      }
      return { latencyMs: Date.now() - started, exitIp };
    } finally {
      client?.end();
      jumpClient?.end();
    }
  }

  private async connectSsh(options: TunnelOptions): Promise<void> {
    if (this.jumpClient) {
      this.jumpClient.end();
      this.jumpClient = null;
    }
    if (options.jump) {
      this.jumpClient = await this.connectOne(options.jump);
      this.jumpClient.on('error', () => {
        /* handled via close / target client */
      });
      this.jumpClient.on('close', () => {
        this.jumpClient = null;
      });
      try {
        const jumpStream = await new Promise<import('ssh2').ClientChannel>((resolve, reject) => {
          this.jumpClient!.forwardOut(
            '127.0.0.1',
            0,
            options.host,
            options.port,
            (err, stream) => (err ? reject(err) : resolve(stream)),
          );
        });
        this.client = await this.connectOne(options, jumpStream);
      } catch (err) {
        this.jumpClient?.end();
        this.jumpClient = null;
        throw err;
      }
    } else {
      this.client = await this.connectOne(options);
    }

    this.client.on('error', () => {
      /* handled via close */
    });
    this.client.on('close', () => {
      this.client = null;
      if (!this.stopping) {
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (!this.options?.autoReconnect || this.stopping) {
      this.setState('TUNNEL_DROPPED');
      return;
    }
    // Kill switch stays engaged the whole time; only state is reported.
    this.setState('TUNNEL_RECONNECTING');
    const delay = RECONNECT_BACKOFF_MS[Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)];
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      if (this.stopping || !this.options) {
        return;
      }
      this.connectSsh(this.options)
        .then(() => {
          this.reconnectAttempt = 0;
          this.setState('TUNNEL_READY');
        })
        .catch(() => {
          this.scheduleReconnect();
        });
    }, delay);
  }
}

/**
 * Resolves a jump-host chain from saved SSH hosts, rejecting circular
 * chains. Returns the ordered list from target host outward.
 */
export function resolveJumpChain(
  targetId: string,
  hosts: { id: string; jumpHostId: string | null }[],
): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let currentId: string | null = targetId;
  while (currentId !== null) {
    if (seen.has(currentId)) {
      throw new TunnelError('TUNNEL_ERROR', 'Circular jump-host chain detected.');
    }
    seen.add(currentId);
    chain.push(currentId);
    const host = hosts.find((h) => h.id === currentId);
    currentId = host?.jumpHostId ?? null;
  }
  return chain;
}
