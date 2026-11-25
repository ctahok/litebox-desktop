#!/usr/bin/env node
/** Mock HTTPS (TLS-wrapped) CONNECT proxy with Basic auth for relay tests. */
import { readFileSync } from 'node:fs';
import tls from 'node:tls';
import net from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = dirname(fileURLToPath(import.meta.url));
const NOAUTH = process.env.MOCK_NOAUTH === '1';
const EXPECT = 'Basic ' + Buffer.from('proxyuser:proxypass').toString('base64');
const PORT = Number(process.env.MOCK_PORT ?? 11083);
tls.createServer({ key: readFileSync(join(dir, 'test-ca/proxy-key.pem')), cert: readFileSync(join(dir, 'test-ca/proxy-cert.pem')) }, (socket) => {
  let buf = Buffer.alloc(0);
  let done = false;
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    if (done) return;
    buf = Buffer.concat([buf, chunk]);
    const end = buf.indexOf('\r\n\r\n');
    if (end === -1) return;
    const head = buf.subarray(0, end).toString();
    const m = head.match(/^CONNECT (\S+) HTTP/i);
    const auth = (head.match(/proxy-authorization: (.+)/i) || [])[1]?.trim();
    console.log('[mock-https] CONNECT', m?.[1], '| auth match:', NOAUTH ? 'disabled' : auth === EXPECT);
    if (!m) { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    if (!NOAUTH && auth !== EXPECT) { socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return; }
    done = true;
    const [host, port] = m[1].split(':');
    const rest = buf.subarray(end + 4);
    const upstream = net.connect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (rest.length) upstream.write(rest);
      upstream.pipe(socket); socket.pipe(upstream);
    });
    upstream.on('error', () => socket.end());
  });
}).listen(PORT, '127.0.0.1', () => console.log(`[mock-https] listening 127.0.0.1:${PORT}`));
