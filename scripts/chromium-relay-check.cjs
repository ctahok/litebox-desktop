/**
 * Electron main for scripts/verify-chromium-relay.mjs. Drives REAL Chromium
 * through the shipped ProxyRelay (bundled by the launcher) with the same
 * session settings as the app: relay bound as the only proxy, no loopback
 * bypass, per-session credential answered via the 'login' event.
 * Prints one JSON line prefixed RESULT and exits non-zero on any failure.
 */
const { app, BrowserWindow, session } = require('electron');
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ProxyRelay } = require(process.env.RELAY_BUNDLE);

const root = process.env.REPO_ROOT;
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('ignore-certificate-errors');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej({ code: 'TIMEOUT' }), ms))]);

async function load(url) {
  const win = new BrowserWindow({ show: false });
  try {
    await withTimeout(win.loadURL(url), 8000);
    return await win.webContents.executeJavaScript('document.body.innerText');
  } catch (e) {
    return `BLOCKED ${e.code || e.message}`;
  }
}

void app.whenReady().then(async () => {
  const seen = [];
  const plain = http.createServer((q, r) => {
    seen.push(`HTTP${q.url}|${q.headers['proxy-authorization'] ? 'LEAK' : 'clean'}`);
    r.end('HTTP-OK');
  });
  const secure = https.createServer(
    {
      key: fs.readFileSync(path.join(root, 'scripts/test-ca/proxy-key.pem')),
      cert: fs.readFileSync(path.join(root, 'scripts/test-ca/proxy-cert.pem')),
    },
    (q, r) => {
      seen.push(`TLS${q.url}`);
      r.end('TLS-OK');
    },
  );
  await new Promise((r) => plain.listen(0, '127.0.0.1', r));
  await new Promise((r) => secure.listen(0, '127.0.0.1', r));
  const hport = plain.address().port;
  const sport = secure.address().port;

  // SSH mode exposes a local SOCKS5 listener, so it reaches the relay as a socks5 upstream.
  const mocks = [
    ['socks5', 'mock-socks5.mjs', 21080],
    ['http', 'mock-http-proxy.mjs', 21081],
    ['https', 'mock-https-proxy.mjs', 21083],
  ].map(([proto, file, port]) => ({
    proto,
    port,
    proc: spawn(process.execPath, [path.join(root, 'scripts', file)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MOCK_PORT: String(port) },
      stdio: 'ignore',
    }),
  }));
  await sleep(1500);

  const relay = new ProxyRelay({ requireAuth: true });
  const port = await relay.start();
  await session.defaultSession.setProxy({
    proxyRules: `127.0.0.1:${port}`,
    proxyBypassRules: '<-loopback>',
  });
  app.on('login', (e, _c, _r, a, cb) => {
    const c = relay.getAccessCredentials();
    if (c && a.isProxy && a.host === '127.0.0.1' && a.port === port) {
      e.preventDefault();
      cb(c.username, c.password);
    }
  });

  const r = {};
  relay.setDirect();
  r.directHttp = await load(`http://127.0.0.1:${hport}/d`);
  r.directTls = await load(`https://127.0.0.1:${sport}/d`);
  for (const m of mocks) {
    relay.setProxy({ protocol: m.proto, host: '127.0.0.1', port: m.port, username: 'proxyuser', password: 'proxypass' });
    r[`${m.proto}Http`] = await load(`http://127.0.0.1:${hport}/${m.proto}`);
    r[`${m.proto}Tls`] = await load(`https://127.0.0.1:${sport}/${m.proto}`);
  }
  relay.setProxy({ protocol: 'socks5', host: '127.0.0.1', port: 21080, username: 'proxyuser', password: 'wrong' });
  r.wrongCreds = await load(`https://127.0.0.1:${sport}/wrong`);
  relay.lockKillSwitch();
  r.killHttp = await load(`http://127.0.0.1:${hport}/kill`);
  r.killTls = await load(`https://127.0.0.1:${sport}/kill`);

  const expectOk = ['directHttp', 'socks5Http', 'httpHttp', 'httpsHttp'];
  const expectTls = ['directTls', 'socks5Tls', 'httpTls', 'httpsTls'];
  const blocked = ['wrongCreds'];
  const failures = [];
  for (const k of expectOk) if (!r[k].includes('HTTP-OK')) failures.push(k);
  for (const k of expectTls) if (r[k] !== 'TLS-OK') failures.push(k);
  for (const k of blocked) if (!r[k].startsWith('BLOCKED')) failures.push(k);
  if (r.killTls.startsWith('TLS-OK') || r.killTls === 'TLS-OK') failures.push('killTls');
  if (r.killHttp.includes('HTTP-OK')) failures.push('killHttp');
  if (seen.some((s) => s.endsWith('LEAK'))) failures.push('credentialLeak');
  console.log('RESULT', JSON.stringify({ ok: failures.length === 0, failures, r }));
  mocks.forEach((m) => m.proc.kill());
  app.exit(failures.length === 0 ? 0 : 1);
});
