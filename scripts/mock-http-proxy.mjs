#!/usr/bin/env node
/** Mock HTTP CONNECT proxy with Basic auth for relay tests. */
import http from 'node:http';
import net from 'node:net';

const EXPECT = 'Basic ' + Buffer.from('proxyuser:proxypass').toString('base64');
const PORT = Number(process.env.MOCK_PORT ?? 11081);

http
  .createServer((_req, res) => {
    res.writeHead(400);
    res.end();
  })
  .on('connect', (req, socket) => {
    const auth = req.headers['proxy-authorization'];
    console.log('[mock-http] CONNECT', JSON.stringify(req.url), '| auth header match:', auth === EXPECT);
    if (auth !== EXPECT) {
      socket.write('HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n');
      socket.end();
      return;
    }
    const [host, port] = req.url.split(':');
    // Test mock: only tunnel to loopback targets.
    if (host !== '127.0.0.1' && host !== 'localhost') {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.end();
      return;
    }
    const upstream = net.connect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.end());
    socket.on('error', () => {});
  })
  .listen(PORT, '127.0.0.1', () => console.log(`[mock-http] listening 127.0.0.1:${PORT}`));
