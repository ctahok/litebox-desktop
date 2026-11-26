const KILL_SWITCH_PAGE =
  '<!doctype html><title>LiteBox</title><body style="margin:0;display:flex;align-items:center;' +
  'justify-content:center;height:100vh;background:#171717;color:#e5e5e5;font-family:system-ui,' +
  'sans-serif;text-align:center"><div><h1 style="font-size:20px">Connection blocked</h1>' +
  '<p style="color:#a3a3a3;max-width:36em">The LiteBox kill switch is on and the tunnel is not ' +
  'connected, so this page was not loaded. Open the Proxy Manager from the LiteBox rail to reconnect.</p></div>';

import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { SocksClient } from 'socks';
import type { ProxyStatus } from '../shared/types';

/**
 * Embedded loopback proxy relay (Sub-Phase 3.1).
 *
 * The shared Chromium session is permanently bound to this relay, which
 * gives LiteBox instant routing switches (Direct / upstream proxy / kill
 * switch) without a restart, solves Chromium's lack of SOCKS5-auth support,
 * and guarantees a fail-closed kill switch: in KILL_SWITCH_LOCKED every
 * request gets an immediate 503 and its socket is destroyed. There is no
 * path back to DIRECT except an explicit state change.
 */

export interface RelayUpstream {
  protocol: 'socks5' | 'socks4' | 'http' | 'https';
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
}

const SOCKET_TIMEOUT_MS = 60_000;
const UPSTREAM_CONNECT_TIMEOUT_MS = 15_000;

export class ProxyRelay {
  /**
   * Per-session secret for local clients. When set, every request must carry
   * `Proxy-Authorization: Basic` with these credentials (Chromium supplies
   * them through the app 'login' event); anything else gets 407. This keeps
   * other processes on the PC from using the relay.
   */
  private readonly accessUser = 'litebox';
  private readonly accessPassword: string | null;

  constructor(options: { requireAuth?: boolean } = {}) {
    this.accessPassword = options.requireAuth ? randomBytes(32).toString('hex') : null;
  }

  /** Credentials a local client must present, or null when auth is off. */
  getAccessCredentials(): { username: string; password: string } | null {
    return this.accessPassword === null
      ? null
      : { username: this.accessUser, password: this.accessPassword };
  }

  private isAuthorized(header: string | string[] | undefined): boolean {
    if (this.accessPassword === null) {
      return true;
    }
    const value = Array.isArray(header) ? header[0] : header;
    if (!value || !value.startsWith('Basic ')) {
      return false;
    }
    const given = Buffer.from(value.slice(6).trim(), 'base64');
    const expected = Buffer.from(`${this.accessUser}:${this.accessPassword}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private server: http.Server | null = null;
  private state: ProxyStatus = 'DIRECT';
  private upstream: RelayUpstream | null = null;
  private readonly sockets = new Set<net.Socket>();
  private port = 0;

  async start(): Promise<number> {
    if (this.server) {
      return this.port;
    }
    this.server = http.createServer((req, res) => this.handlePlainRequest(req, res));
    this.server.on('connect', (req, clientSocket: net.Socket, head: Buffer) =>
      this.handleConnect(req, clientSocket, head),
    );
    this.server.on('clientError', (_err, socket: net.Socket) => {
      socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      // Loopback only, ephemeral port: never reachable off-machine.
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.server.address();
    this.port = typeof address === 'object' && address ? address.port : 0;
    return this.port;
  }

  /** True when a request asks the relay to connect back to its own listener (loop). */
  private isSelfTarget(host: string, port: number): boolean {
    if (port !== this.port) {
      return false;
    }
    const h = host.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
  }

  getPort(): number {
    return this.port;
  }

  getState(): ProxyStatus {
    return this.state;
  }

  setDirect(): void {
    this.state = 'DIRECT';
    this.upstream = null;
    this.closeAllSockets();
  }

  setProxy(upstream: RelayUpstream): void {
    this.state = 'PROXY_ACTIVE';
    this.upstream = upstream;
    this.closeAllSockets();
  }

  lockKillSwitch(): void {
    this.state = 'KILL_SWITCH_LOCKED';
    this.upstream = null;
    this.closeAllSockets();
  }

  /** Kills every live tunnel instantly; used on every state transition. */
  closeAllSockets(): void {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
  }

  async stop(): Promise<void> {
    this.closeAllSockets();
    if (this.server) {
      const server = this.server;
      this.server = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    this.port = 0;
  }

  /* ------------------------------ request paths ----------------------------- */

  private track<T extends net.Socket>(socket: T): T {
    this.sockets.add(socket);
    socket.setTimeout(SOCKET_TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.sockets.delete(socket));
    return socket;
  }

  private handleConnect(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer,
  ): void {
    this.track(clientSocket);
    if (!this.isAuthorized(req.headers['proxy-authorization'])) {
      clientSocket.write(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="LiteBox"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      );
      clientSocket.destroy();
      return;
    }
    if (this.state === 'KILL_SWITCH_LOCKED') {
      clientSocket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    const { host, port } = parseHostPort(req.url ?? '');
    if (!host || !port) {
      clientSocket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    if (this.isSelfTarget(host, port)) {
      clientSocket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    this.openUpstream(host, port)
      .then((upstreamSocket) => {
        if (clientSocket.destroyed) {
          upstreamSocket.destroy();
          return;
        }
        this.track(upstreamSocket);
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length > 0) {
          upstreamSocket.write(head);
        }
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      })
      .catch(() => {
        if (!clientSocket.destroyed) {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
          clientSocket.destroy();
        }
      });
  }

  /** Plain-HTTP absolute-URI proxying (non-CONNECT). */
  private handlePlainRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!this.isAuthorized(req.headers['proxy-authorization'])) {
      res.writeHead(407, {
        'Proxy-Authenticate': 'Basic realm="LiteBox"',
        Connection: 'close',
        'Content-Length': '0',
      });
      res.end();
      return;
    }
    if (this.state === 'KILL_SWITCH_LOCKED') {
      res.writeHead(503, {
        Connection: 'close',
        'Content-Type': 'text/html; charset=utf-8',
      });
      res.end(KILL_SWITCH_PAGE);
      return;
    }
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      res.writeHead(400, { Connection: 'close' });
      res.end('Bad Request');
      return;
    }
    const port = target.port ? Number(target.port) : 80;
    if (this.isSelfTarget(target.hostname, port)) {
      res.writeHead(403, { Connection: 'close' });
      res.end('Forbidden');
      return;
    }
    this.openUpstream(target.hostname, port)
      .then((upstreamSocket) => {
        if (res.destroyed) {
          upstreamSocket.destroy();
          return;
        }
        this.track(upstreamSocket);
        const headers = { ...req.headers };
        delete headers['proxy-connection'];
        delete headers['proxy-authorization'];
        headers['connection'] = 'close';
        const lines = [`${req.method ?? 'GET'} ${target.pathname}${target.search} HTTP/1.1`];
        for (const [key, value] of Object.entries(headers)) {
          if (value === undefined) {
            continue;
          }
          lines.push(`${key}: ${Array.isArray(value) ? value.join(', ') : value}`);
        }
        // Take over the raw client socket. The request stream must NOT
        // half-close the upstream when it ends: some servers and simple
        // proxy/tunnel implementations tear down the whole connection on
        // FIN, which would eat the response. The connection ends when
        // either side closes, and destruction propagates both ways.
        const clientSocket = this.track(req.socket);
        upstreamSocket.write(`${lines.join('\r\n')}\r\n\r\n`);
        req.pipe(upstreamSocket, { end: false });
        upstreamSocket.pipe(clientSocket, { end: false });
        clientSocket.on('close', () => upstreamSocket.destroy());
        upstreamSocket.on('close', () => clientSocket.destroy());
        upstreamSocket.on('error', () => clientSocket.destroy());
      })
      .catch(() => {
        res.writeHead(502, { Connection: 'close' });
        res.end('Bad Gateway');
      });
  }

  /**
   * Opens a socket to `host:port`, either directly or through the active
   * upstream proxy. Hostnames are always passed to SOCKS upstreams as
   * strings (ATYP 0x03 / SOCKS4a), so DNS is resolved remotely, never here.
   */
  private openUpstream(host: string, port: number): Promise<net.Socket> {
    if (this.state !== 'PROXY_ACTIVE' || !this.upstream) {
      return new Promise((resolve, reject) => {
        const socket = net.connect({ host, port, timeout: UPSTREAM_CONNECT_TIMEOUT_MS });
        socket.once('connect', () => resolve(socket));
        socket.once('error', reject);
        socket.once('timeout', () => {
          socket.destroy();
          reject(new Error('connect timeout'));
        });
      });
    }

    return connectViaUpstream(this.upstream, host, port, UPSTREAM_CONNECT_TIMEOUT_MS);
  }
}

/**
 * Opens a socket to `host:port` through an explicit upstream proxy. Shared
 * by the relay (live traffic) and proxyTester (out-of-band draft checks).
 */
export function connectViaUpstream(
  upstream: RelayUpstream,
  host: string,
  port: number,
  timeoutMs: number,
): Promise<net.Socket> {
  if (upstream.protocol === 'socks5' || upstream.protocol === 'socks4') {
    return new Promise((resolve, reject) => {
      SocksClient.createConnection(
        {
          proxy: {
            host: upstream.host,
            port: upstream.port,
            type: upstream.protocol === 'socks5' ? 5 : 4,
            userId: upstream.username ?? undefined,
            password: upstream.protocol === 'socks5' ? (upstream.password ?? undefined) : undefined,
          },
          command: 'connect',
          // Raw hostname string: remote DNS (ATYP 0x03 / SOCKS4a). If an
          // upstream rejects SOCKS4a the connection fails closed; nothing
          // ever resolves the name locally.
          destination: { host, port },
          timeout: timeoutMs,
        },
        (error, info) => {
          if (error || !info) {
            reject(error ?? new Error('socks connect failed'));
          } else {
            resolve(info.socket as net.Socket);
          }
        },
      );
    });
  }

  // http / https upstream: TCP (or TLS) to the proxy, then CONNECT.
  return new Promise((resolve, reject) => {
    const onConnect = (socket: net.Socket | tls.TLSSocket) => {
      const auth =
        upstream.username != null
          ? `Proxy-Authorization: Basic ${Buffer.from(
              `${upstream.username}:${upstream.password ?? ''}`,
            ).toString('base64')}\r\n`
          : '';
      socket.write(
        `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`,
      );
      let buffer = Buffer.alloc(0);
      const onReadable = () => {
        let chunk: Buffer | null;
        while ((chunk = socket.read() as Buffer | null) !== null) {
          buffer = Buffer.concat([buffer, chunk]);
          const headerEnd = buffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) {
            if (buffer.length > 16_384) {
              socket.removeListener('readable', onReadable);
              socket.destroy();
              reject(new Error('upstream header overflow'));
              return;
            }
            continue;
          }
          socket.removeListener('readable', onReadable);
          const lineEnd = buffer.indexOf('\r\n');
          const statusLine = buffer.subarray(0, lineEnd).toString('latin1');
          const match = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine);
          if (match && match[1] === '200') {
            const rest = buffer.subarray(headerEnd + 4);
            if (rest.length > 0) {
              socket.unshift(rest);
            }
            resolve(socket as net.Socket);
          } else {
            socket.destroy();
            reject(new Error(`upstream CONNECT rejected: ${statusLine}`));
          }
          return;
        }
      };
      socket.on('readable', onReadable);
      socket.once('error', reject);
    };

    if (upstream.protocol === 'https') {
      const socket = tls.connect({
        host: upstream.host,
        port: upstream.port,
        timeout: timeoutMs,
      });
      socket.once('secureConnect', () => onConnect(socket));
      socket.once('error', reject);
      socket.once('timeout', () => {
        socket.destroy();
        reject(new Error('connect timeout'));
      });
    } else {
      const socket = net.connect({
        host: upstream.host,
        port: upstream.port,
        timeout: timeoutMs,
      });
      socket.once('connect', () => onConnect(socket));
      socket.once('error', reject);
      socket.once('timeout', () => {
        socket.destroy();
        reject(new Error('connect timeout'));
      });
    }
  });
}

function parseHostPort(value: string): { host: string | null; port: number } {
  const match = /^(.+):(\d+)$/.exec(value);
  if (!match) {
    return { host: null, port: 0 };
  }
  const port = Number(match[2]);
  if (port < 1 || port > 65535) {
    return { host: null, port: 0 };
  }
  return { host: match[1], port };
}
