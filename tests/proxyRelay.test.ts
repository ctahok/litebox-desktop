/**
 * Integration tests: full HTTP request/response through the real ProxyRelay
 * and real upstream protocol servers (SOCKS5+RFC1929 auth, HTTP CONNECT+Basic
 * auth, TLS-wrapped HTTPS CONNECT+Basic auth), plus wrong-credential and
 * kill-switch fail-closed behavior.
 *
 * No part of the app is stubbed: the relay, connectViaUpstream and the wire
 * protocols run exactly as in production. The only thing these tests do not
 * exercise is OS secret decryption (proxyManager -> RelayUpstream wiring),
 * which requires Windows DPAPI and is covered separately by the ssh-auth
 * fixture tests / deferred Windows checks.
 *
 * The HTTPS test trusts the throwaway CA in .test-ca/ via
 * NODE_EXTRA_CA_CERTS, set by the npm test script. That is a test-harness
 * trust store only; the app itself never relaxes certificate validation.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import forge from 'node-forge';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProxyRelay, type RelayUpstream } from '../src/main/proxyRelay';

const USER = 'proxyuser';
const PASS = 'proxypass';
const BODY = 'relay-integration-body';

/* ------------------------------ target server ----------------------------- */

let target: http.Server;
let targetPort = 0;

/* --------------------------- inline mock upstreams --------------------------- */

function startSocks5AuthServer(): Promise<{
  port: number;
  close(): void;
  sawGoodAuth(): boolean;
  lastRequestedHost(): string | null;
}> {
  let goodAuth = false;
  let lastHost: string | null = null;
  const server = net.createServer((socket) => {
    let stage: 'greeting' | 'auth' | 'request' | 'established' = 'greeting';
    let authed = false;
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      if (stage === 'established') return;
      if (stage === 'greeting') {
        socket.write(Buffer.from([0x05, 0x02])); // require username/password
        stage = 'auth';
        return;
      }
      if (stage === 'auth') {
        const ulen = chunk[1];
        const user = chunk.subarray(2, 2 + ulen).toString();
        const plen = chunk[2 + ulen];
        const pass = chunk.subarray(3 + ulen, 3 + ulen + plen).toString();
        authed = user === USER && pass === PASS;
        goodAuth = goodAuth || authed;
        socket.write(Buffer.from([0x01, authed ? 0x00 : 0x01]));
        if (!authed) {
          socket.end();
          return;
        }
        stage = 'request';
        return;
      }
      // request: VER CMD RSV ATYP DST.ADDR DST.PORT (domain form only)
      const atyp = chunk[3];
      let host: string;
      let off: number;
      if (atyp === 0x03) {
        const len = chunk[4];
        host = chunk.subarray(5, 5 + len).toString();
        off = 5 + len;
      } else if (atyp === 0x01) {
        host = [...chunk.subarray(4, 8)].join('.');
        off = 8;
      } else {
        socket.end();
        return;
      }
      const port = chunk.readUInt16BE(off);
      lastHost = host;
      // Tests connect back to the local target regardless of the requested
      // hostname, so the hostname string can be asserted without DNS.
      const upstream = net.connect(port, host === 'nonexistent-name.invalid' ? '127.0.0.1' : host, () => {
        stage = 'established';
        socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => {
        socket.write(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        socket.end();
      });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        close: () => server.close(),
        sawGoodAuth: () => goodAuth,
        lastRequestedHost: () => lastHost,
      }),
    );
  });
}

function startConnectProxy(options: {
  tls: boolean;
  auth: boolean;
}): Promise<{ port: number; close(): void; sawGoodAuth(): boolean }> {
  let goodAuth = false;
  const expected = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');
  const onSocket = (socket: net.Socket) => {
    let buf = Buffer.alloc(0);
    let done = false;
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      if (done) return;
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n\r\n');
      if (end === -1) return;
      done = true;
      const head = buf.subarray(0, end).toString('latin1');
      const targetMatch = /^CONNECT ([^ ]+) /.exec(head);
      const authMatch = /proxy-authorization: (.+)/i.exec(head);
      const authOk = !options.auth || authMatch?.[1]?.trim() === expected;
      goodAuth = goodAuth || authOk;
      if (!targetMatch || !authOk) {
        socket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        socket.end();
        return;
      }
      const [host, portStr] = targetMatch[1].split(':');
      const upstream = net.connect(Number(portStr), host, () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        const rest = buf.subarray(end + 4);
        if (rest.length > 0) upstream.write(rest);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => {
        socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        socket.end();
      });
    });
  };
  const server = options.tls
    ? tls.createServer(
        {
          key: readFileSync(join(__dirname, '../.test-ca/proxy-key.pem')),
          cert: readFileSync(join(__dirname, '../.test-ca/proxy-cert.pem')),
        },
        onSocket,
      )
    : net.createServer(onSocket);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        close: () => server.close(),
        sawGoodAuth: () => goodAuth,
      }),
    );
  });
}

/* --------------------------------- helpers --------------------------------- */

function httpGetViaRelay(
  relayPort: number,
  path: string,
  urlHost?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: relayPort,
        path: `http://${urlHost ?? `127.0.0.1:${targetPort}`}${path}`,
        headers: {
          Host: urlHost ?? `127.0.0.1:${targetPort}`,
          Connection: 'close',
        },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

/* ---------------------------------- suite ---------------------------------- */

describe('ProxyRelay upstream integration', () => {
  let relay: ProxyRelay;
  let relayPort = 0;
  const closers: Array<() => void> = [];

  beforeAll(async () => {
    target = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(BODY);
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    targetPort = (target.address() as net.AddressInfo).port;
    relay = new ProxyRelay();
    relayPort = await relay.start();
  });

  afterAll(async () => {
    await relay.stop();
    target.close();
    for (const close of closers) close();
  });

  it('passes a full GET through DIRECT passthrough', async () => {
    relay.setDirect();
    const res = await httpGetViaRelay(relayPort, '/');
    expect(res.status).toBe(200);
    expect(res.body).toBe(BODY);
  });

  it('refuses CONNECT back to its own listener (loop guard)', async () => {
    relay.setDirect();
    const reply = await new Promise<string>((resolve) => {
      const sock = net.connect(relayPort, '127.0.0.1', () => {
        sock.write(`CONNECT 127.0.0.1:${relayPort} HTTP/1.1\r\nHost: x\r\n\r\n`);
      });
      let data = '';
      sock.on('data', (c) => (data += c.toString()));
      sock.on('close', () => resolve(data));
      sock.on('error', () => resolve(data));
    });
    expect(reply.startsWith('HTTP/1.1 403')).toBe(true);
  });

  it('passes a full GET through a SOCKS5 upstream with RFC1929 auth', async () => {
    const upstream = await startSocks5AuthServer();
    closers.push(upstream.close);
    relay.setProxy({ protocol: 'socks5', host: '127.0.0.1', port: upstream.port, username: USER, password: PASS });
    const res = await httpGetViaRelay(relayPort, '/data');
    expect(res.status).toBe(200);
    expect(res.body).toBe(BODY);
    expect(upstream.sawGoodAuth()).toBe(true);
  });

  it('fails closed (502, no bytes leaked) when SOCKS5 credentials are wrong', async () => {
    const upstream = await startSocks5AuthServer();
    closers.push(upstream.close);
    relay.setProxy({ protocol: 'socks5', host: '127.0.0.1', port: upstream.port, username: USER, password: 'wrong' });
    const res = await httpGetViaRelay(relayPort, '/');
    expect(res.status).toBe(502);
    expect(res.body).not.toContain(BODY);
  });

  it('passes a full GET through an HTTP CONNECT upstream with Basic auth', async () => {
    const upstream = await startConnectProxy({ tls: false, auth: true });
    closers.push(upstream.close);
    relay.setProxy({ protocol: 'http', host: '127.0.0.1', port: upstream.port, username: USER, password: PASS });
    const res = await httpGetViaRelay(relayPort, '/');
    expect(res.status).toBe(200);
    expect(res.body).toBe(BODY);
    expect(upstream.sawGoodAuth()).toBe(true);
  });

  it('rejects an HTTP upstream when Basic credentials are wrong', async () => {
    const upstream = await startConnectProxy({ tls: false, auth: true });
    closers.push(upstream.close);
    relay.setProxy({ protocol: 'http', host: '127.0.0.1', port: upstream.port, username: USER, password: 'wrong' });
    const res = await httpGetViaRelay(relayPort, '/');
    expect(res.status).toBe(502);
    expect(res.body).not.toContain(BODY);
  });

  it('passes a full GET through a TLS (HTTPS) CONNECT upstream with Basic auth', async () => {
    const upstream = await startConnectProxy({ tls: true, auth: true });
    closers.push(upstream.close);
    relay.setProxy({ protocol: 'https', host: '127.0.0.1', port: upstream.port, username: USER, password: PASS });
    const res = await httpGetViaRelay(relayPort, '/secure');
    expect(res.status).toBe(200);
    expect(res.body).toBe(BODY);
    expect(upstream.sawGoodAuth()).toBe(true);
  });

  it('rejects an HTTPS upstream presenting an untrusted certificate', async () => {
    // A rogue self-signed cert, generated in memory (no OpenSSL prerequisite,
    // so this runs identically on Windows); the process only trusts .test-ca.
    const rogueKeys = forge.pki.rsa.generateKeyPair(2048);
    const rogueCert = forge.pki.createCertificate();
    rogueCert.publicKey = rogueKeys.publicKey;
    rogueCert.serialNumber = '01';
    rogueCert.validity.notBefore = new Date();
    rogueCert.validity.notAfter = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const rogueAttrs = [{ name: 'commonName', value: '127.0.0.1' }];
    rogueCert.setSubject(rogueAttrs);
    rogueCert.setIssuer(rogueAttrs);
    rogueCert.sign(rogueKeys.privateKey, forge.md.sha256.create());
    const rogue = tls.createServer(
      {
        key: forge.pki.privateKeyToPem(rogueKeys.privateKey),
        cert: forge.pki.certificateToPem(rogueCert),
      },
      (s) => s.end(),
    );
    await new Promise<void>((resolve) => rogue.listen(0, '127.0.0.1', resolve));
    closers.push(() => rogue.close());
    relay.setProxy({
      protocol: 'https',
      host: '127.0.0.1',
      port: (rogue.address() as net.AddressInfo).port,
    } as RelayUpstream);
    const res = await httpGetViaRelay(relayPort, '/');
    expect(res.status).toBe(502);
    expect(res.body).not.toContain(BODY);
  });

  it('answers a branded 503 page in KILL_SWITCH_LOCKED', async () => {
    relay.lockKillSwitch();
    const res = await httpGetViaRelay(relayPort, '/');
    expect(res.status).toBe(503);
    expect(res.body).not.toContain(BODY);
    expect(res.body.toLowerCase()).toContain('kill switch');
    relay.setDirect(); // leaving the locked state for the next test
  });

  it('forwards hostname strings to the SOCKS5 upstream without local DNS', async () => {
    const upstream = await startSocks5AuthServer();
    closers.push(upstream.close);
    relay.setProxy({
      protocol: 'socks5',
      host: '127.0.0.1',
      port: upstream.port,
      username: USER,
      password: PASS,
    });
    // This name cannot resolve anywhere; only remote DNS at the upstream
    // can satisfy it. The mock accepts it and connects to the local target.
    const res = await httpGetViaRelay(relayPort, '/', `nonexistent-name.invalid:${targetPort}`);
    expect(res.status).toBe(200);
    expect(res.body).toBe(BODY);
    expect(upstream.lastRequestedHost()).toBe('nonexistent-name.invalid');
  });

  it('closeAllSockets() destroys in-flight keep-alive client sockets', async () => {
    relay.setDirect();
    // Hold one keep-alive request open against a slow target.
    const slow = http.createServer(() => {
      /* never responds */
    });
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    closers.push(() => slow.close());
    const slowPort = (slow.address() as net.AddressInfo).port;
    const socketDestroyed = new Promise<boolean>((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: relayPort,
          path: `http://127.0.0.1:${slowPort}/`,
          headers: { Host: `127.0.0.1:${slowPort}` },
        },
        () => resolve(false),
      );
      req.on('error', () => resolve(true));
      req.on('close', () => resolve(true));
      req.end();
    });
    await new Promise((r) => setTimeout(r, 300));
    relay.closeAllSockets();
    expect(await socketDestroyed).toBe(true);
  });

  it('preserves pipelined bytes sent in the same chunk as HTTP 200 Connection Established', async () => {
    const upstream = net.createServer((socket) => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\nPIPELINED-PAYLOAD');
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    closers.push(() => upstream.close());
    const { connectViaUpstream } = await import('../src/main/proxyRelay');
    const sock = await connectViaUpstream(
      { protocol: 'http', host: '127.0.0.1', port: (upstream.address() as net.AddressInfo).port },
      'example.com',
      443,
      5000,
    );
    const received = await new Promise<string>((resolve) => {
      let data = '';
      sock.on('data', (c) => {
        data += c.toString();
        if (data.includes('PIPELINED-PAYLOAD')) {
          sock.destroy();
          resolve(data);
        }
      });
      sock.on('end', () => resolve(data));
    });
    expect(received).toBe('PIPELINED-PAYLOAD');
  });
});

describe('ProxyRelay per-session access boundary', () => {
  it('rejects unauthenticated local clients with 407 and accepts the session credentials', async () => {
    const guarded = new ProxyRelay({ requireAuth: true });
    const port = await guarded.start();
    const creds = guarded.getAccessCredentials();
    expect(creds).not.toBeNull();
    const talk = (request: string): Promise<string> =>
      new Promise((resolve) => {
        const sock = net.connect(port, '127.0.0.1', () => sock.write(request));
        let data = '';
        sock.on('data', (c) => (data += c.toString()));
        sock.on('close', () => resolve(data));
        sock.on('error', () => resolve(data));
        setTimeout(() => sock.destroy(), 1500);
      });
    try {
      const noAuth = await talk('CONNECT 127.0.0.1:9 HTTP/1.1\r\nHost: x\r\n\r\n');
      expect(noAuth.startsWith('HTTP/1.1 407')).toBe(true);
      expect(noAuth).toContain('Proxy-Authenticate: Basic');
      const plain = await talk('GET http://127.0.0.1:9/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
      expect(plain.startsWith('HTTP/1.1 407')).toBe(true);
      const bad = Buffer.from('litebox:wrong').toString('base64');
      const wrong = await talk(`CONNECT 127.0.0.1:9 HTTP/1.1\r\nProxy-Authorization: Basic ${bad}\r\n\r\n`);
      expect(wrong.startsWith('HTTP/1.1 407')).toBe(true);
      const good = Buffer.from(`${creds!.username}:${creds!.password}`).toString('base64');
      const ok = await talk(`CONNECT 127.0.0.1:9 HTTP/1.1\r\nProxy-Authorization: Basic ${good}\r\n\r\n`);
      expect(ok.startsWith('HTTP/1.1 407')).toBe(false);
    } finally {
      await guarded.stop();
    }
  });
});

describe('ProxyRelay does not forward the session credential', () => {
  it('strips Proxy-Authorization from plain and tunneled requests', async () => {
    const seen: string[] = [];
    const sink = http.createServer((req, res) => {
      seen.push(JSON.stringify(req.headers));
      res.end('ok');
    });
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve));
    const sinkPort = (sink.address() as net.AddressInfo).port;
    const guarded = new ProxyRelay({ requireAuth: true });
    const port = await guarded.start();
    guarded.setDirect();
    const creds = guarded.getAccessCredentials()!;
    const auth = Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
    const talk = (request: string, wait: number): Promise<string> =>
      new Promise((resolve) => {
        const sock = net.connect(port, '127.0.0.1', () => sock.write(request));
        let data = '';
        sock.on('data', (c) => (data += c.toString()));
        sock.on('error', () => resolve(data));
        setTimeout(() => {
          sock.destroy();
          resolve(data);
        }, wait);
      });
    try {
      const plain = await talk(
        `GET http://127.0.0.1:${sinkPort}/p HTTP/1.1\r\nHost: 127.0.0.1\r\nProxy-Authorization: Basic ${auth}\r\nConnection: close\r\n\r\n`,
        800,
      );
      expect(plain).toContain('ok');
      const tunnel = await talk(
        `CONNECT 127.0.0.1:${sinkPort} HTTP/1.1\r\nProxy-Authorization: Basic ${auth}\r\n\r\nGET /t HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`,
        800,
      );
      expect(tunnel).toContain('200 Connection Established');
      expect(seen.length).toBe(2);
      for (const headers of seen) {
        expect(headers.toLowerCase()).not.toContain('proxy-authorization');
        expect(headers).not.toContain(creds.password);
      }
    } finally {
      await guarded.stop();
      sink.close();
    }
  });
});
