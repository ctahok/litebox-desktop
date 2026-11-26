/**
 * Sub-Phase 6.2: SshTunnelManager lifecycle suite.
 *
 * In-process fixtures: the real ssh2-based mock server (password auth,
 * direct-tcpip forwarding) and a local HTTP target. Covers custom-port
 * SOCKS5 binding with ATYP 0x03 hostname preservation, TOFU host-key flow,
 * mismatch fail-closed, TUNNEL_DROPPED on server death with immediate socket
 * teardown, and clean port release on stopTunnel().
 *
 * Secrets go through the cryptoStore DI fixture cipher; no OS keystore.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { utils } from 'ssh2';

vi.mock('electron', () => ({
  app: { isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error('Encryption is not available.');
    },
    decryptString: () => {
      throw new Error('Encryption is not available.');
    },
  },
}));

import { initSecretCipher } from '../src/main/cryptoStore';
import { SshTunnelManager, type TunnelOptions } from '../src/main/sshTunnelManager';

const MOCK = join(__dirname, '..', 'scripts', 'mock-ssh-server.mjs');
const SSH_PORT = 2317;
const SOCKS_PORT = 12317;
const USER = 'tunneluser';
const PASS = 'tunnelpass';
const GHOST_HOST = 'nonexistent-name.invalid';
const BODY = 'tunnel-target-body';

initSecretCipher({
  encrypt: async (plain) => 'fixture:' + Buffer.from(plain, 'utf8').toString('base64'),
  decrypt: async (b64) =>
    b64.startsWith('fixture:')
      ? { ok: true, value: Buffer.from(b64.slice('fixture:'.length), 'base64').toString('utf8') }
      : { ok: false, reason: 'DPAPI_MISMATCH' },
});

let child: ChildProcess;
let mockLog = '';
let target: http.Server;
let targetPort = 0;

function fingerprint(): string {
  const pem = readFileSync(join(tmpdir(), `mock-ssh-hostkey-${SSH_PORT}.pem`), 'utf8');
  const parsed = utils.parseKey(pem);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (key instanceof Error) throw key;
  return (
    'SHA256:' + createHash('sha256').update(key.getPublicSSH()).digest('base64').replace(/=+$/, '')
  );
}

function options(extra: Partial<TunnelOptions>): TunnelOptions {
  return {
    sshHostId: 'fixture-2317',
    host: '127.0.0.1',
    port: SSH_PORT,
    username: USER,
    knownHostFingerprint: fingerprint(),
    keepaliveIntervalSec: 15,
    localSocksPort: SOCKS_PORT,
    autoReconnect: false,
    ...extra,
  };
}

function startMock(): Promise<void> {
  child = spawn(process.execPath, [MOCK], {
    env: {
      ...process.env,
      MOCK_PORT: String(SSH_PORT),
      MOCK_REQUIRE: 'password',
      MOCK_MAP_UNRESOLVABLE: GHOST_HOST,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout!.on('data', (d: Buffer) => {
    mockLog += d.toString();
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mock ssh did not start')), 8000);
    const onData = (d: Buffer) => {
      if (d.toString().includes('[mock-ssh] listening')) {
        clearTimeout(timer);
        child.stdout!.off('data', onData);
        resolve();
      }
    };
    child.stdout!.on('data', onData);
    child.on('exit', () => {
      clearTimeout(timer);
      reject(new Error('mock ssh exited early'));
    });
  });
}

/** Minimal SOCKS5 client: CONNECT host:port through the local listener. */
function socksConnect(
  host: string,
  port: number,
): Promise<{ socket: net.Socket; atypSeen: number }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(SOCKS_PORT, '127.0.0.1');
    socket.once('error', reject);
    socket.write(Buffer.from([0x05, 0x01, 0x00])); // no-auth
    socket.once('data', (greeting) => {
      expect(greeting[1]).toBe(0x00);
      const hostBuf = Buffer.from(host, 'utf8');
      const req = Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
        hostBuf,
        (() => {
          const b = Buffer.alloc(2);
          b.writeUInt16BE(port);
          return b;
        })(),
      ]);
      socket.write(req);
      socket.once('data', (reply) => {
        if (reply[1] !== 0x00) {
          reject(new Error(`socks connect failed, rep=${reply[1]}`));
          return;
        }
        resolve({ socket, atypSeen: req[3] });
      });
    });
  });
}

beforeAll(async () => {
  target = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(BODY);
  });
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  targetPort = (target.address() as net.AddressInfo).port;
  await startMock();
});

afterAll(async () => {
  initSecretCipher(null);
  child?.kill('SIGTERM');
  target.close();
});

describe('SshTunnelManager', () => {
  it('binds the custom local port and tunnels with the ATYP 0x03 hostname intact', async () => {
    const manager = new SshTunnelManager();
    await manager.startTunnel(options({ password: PASS }));
    expect(manager.getState()).toBe('TUNNEL_READY');

    const { socket } = await socksConnect(GHOST_HOST, targetPort);
    const body = await new Promise<string>((resolve) => {
      let acc = '';
      socket.on('data', (c) => {
        acc += c.toString();
        if (acc.includes(BODY)) resolve(acc);
      });
      socket.write(`GET / HTTP/1.1\r\nHost: ${GHOST_HOST}\r\nConnection: close\r\n\r\n`);
    });
    expect(body).toContain(BODY);
    // The SSH server received the unresolvable hostname verbatim (no local DNS).
    expect(mockLog).toContain(`direct-tcpip to ${GHOST_HOST}:${targetPort}`);
    await manager.stopTunnel();
  });

  it('rejects HOST_KEY_UNKNOWN first, then succeeds once trusted (TOFU)', async () => {
    const manager = new SshTunnelManager();
    const unknownEvent = new Promise<string>((resolve) => {
      manager.once('hostKeyUnknown', (info: { fingerprint: string }) => resolve(info.fingerprint));
    });
    await expect(
      manager.startTunnel(options({ password: PASS, knownHostFingerprint: null })),
    ).rejects.toBeTruthy();
    const learned = await unknownEvent;
    expect(learned).toBe(fingerprint());
    expect(manager.getState()).toBe('TUNNEL_DROPPED');

    // Trust the learned fingerprint: same endpoint now connects.
    await manager.startTunnel(
      options({ password: PASS, knownHostFingerprint: learned }),
    );
    expect(manager.getState()).toBe('TUNNEL_READY');
    await manager.stopTunnel();
  });

  it('fails closed on HOST_KEY_MISMATCH', async () => {
    const manager = new SshTunnelManager();
    const mismatchEvent = new Promise<void>((resolve) => {
      manager.once('hostKeyMismatch', () => resolve());
    });
    await expect(
      manager.startTunnel(
        options({ password: PASS, knownHostFingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }),
      ),
    ).rejects.toBeTruthy();
    await mismatchEvent;
    expect(manager.getState()).toBe('TUNNEL_DROPPED');
    // Fail-closed: the local port must not stay bound after a mismatch.
    await expect(
      new Promise<void>((resolve, reject) => {
        const probe = net.connect(SOCKS_PORT, '127.0.0.1');
        probe.once('connect', () => {
          probe.end();
          reject(new Error('port still bound'));
        });
        probe.once('error', () => resolve());
      }),
    ).resolves.toBeUndefined();
  });

  it('emits TUNNEL_DROPPED and destroys client sockets when the server dies', async () => {
    const manager = new SshTunnelManager();
    await manager.startTunnel(options({ password: PASS }));
    const { socket } = await socksConnect(GHOST_HOST, targetPort);
    const socketClosed = new Promise<boolean>((resolve) => {
      socket.on('close', () => resolve(true));
      setTimeout(() => resolve(false), 6000);
    });
    const dropped = new Promise<string>((resolve) => {
      manager.on('state', (state: string) => {
        if (state === 'TUNNEL_DROPPED') resolve(state);
      });
    });
    child.kill('SIGKILL');
    expect(await dropped).toBe('TUNNEL_DROPPED');
    expect(await socketClosed).toBe(true);
    await manager.stopTunnel();
    await startMock(); // restore for the next test
  });

  it('stopTunnel() releases the custom TCP port cleanly', async () => {
    const manager = new SshTunnelManager();
    await manager.startTunnel(options({ password: PASS }));
    await manager.stopTunnel();
    expect(manager.getState()).toBe('TUNNEL_STOPPED');
    // Port is free: a fresh server can bind it immediately.
    const probe = net.createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(SOCKS_PORT, '127.0.0.1', () => resolve());
    });
    probe.close();
  });

  it('forwards pipelined data sent in the same packet as the SOCKS5 request', async () => {
    const manager = new SshTunnelManager();
    await manager.startTunnel(options({ password: PASS }));
    const body = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(SOCKS_PORT, '127.0.0.1');
      socket.once('error', reject);
      socket.write(Buffer.from([0x05, 0x01, 0x00]));
      socket.once('data', () => {
        const hostBuf = Buffer.from(GHOST_HOST, 'utf8');
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(targetPort);
        const httpReq = Buffer.from(`GET / HTTP/1.1\r\nHost: ${GHOST_HOST}\r\nConnection: close\r\n\r\n`);
        socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf, httpReq]));
        let acc = '';
        socket.on('data', (c) => {
          acc += c.toString();
          if (acc.includes(BODY)) {
            socket.destroy();
            resolve(acc);
          }
        });
      });
    });
    expect(body).toContain(BODY);
    await manager.stopTunnel();
  });
});
