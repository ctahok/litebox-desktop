#!/usr/bin/env node
/** Mock SOCKS5 server with username/password auth (RFC 1929) for relay tests. */
import net from 'node:net';

const USER = 'proxyuser';
const PASS = 'proxypass';
const PORT = Number(process.env.MOCK_PORT ?? 11080);

net
  .createServer((socket) => {
    let buf = Buffer.alloc(0);
    let stage = 'greeting';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting') {
        if (buf.length < 2) return;
        const n = buf[1];
        if (buf.length < 2 + n) return;
        const methods = [...buf.subarray(2, 2 + n)];
        console.log('[mock-socks5] greeting methods:', methods.join(','));
        buf = buf.subarray(2 + n);
        if (!methods.includes(0x02)) {
          socket.end(Buffer.from([0x05, 0xff]));
          return;
        }
        socket.write(Buffer.from([0x05, 0x02]));
        stage = 'auth';
        return;
      }
      if (stage === 'auth') {
        if (buf.length < 2) return;
        const ulen = buf[1];
        if (buf.length < 2 + ulen + 1) return;
        const user = buf.subarray(2, 2 + ulen).toString();
        const plenPos = 2 + ulen;
        const plen = buf[plenPos];
        if (buf.length < plenPos + 1 + plen) return;
        const pass = buf.subarray(plenPos + 1, plenPos + 1 + plen).toString();
        console.log('[mock-socks5] auth user:', user, pass === PASS ? 'PASS_OK' : 'PASS_BAD');
        buf = buf.subarray(plenPos + 1 + plen);
        if (user === USER && pass === PASS) {
          socket.write(Buffer.from([0x01, 0x00]));
          stage = 'request';
        } else {
          socket.write(Buffer.from([0x01, 0x01]));
          socket.end();
        }
        return;
      }
      if (stage === 'request') {
        if (buf.length < 4) return;
        const atyp = buf[3];
        let host;
        let offset;
        if (atyp === 0x03) {
          const len = buf[4];
          if (buf.length < 5 + len + 2) return;
          host = buf.subarray(5, 5 + len).toString();
          offset = 5 + len;
          console.log('[mock-socks5] ATYP=DOMAIN(0x03) host:', host);
        } else if (atyp === 0x01) {
          if (buf.length < 10) return;
          host = [...buf.subarray(4, 8)].join('.');
          offset = 8;
          console.log('[mock-socks5] ATYP=IPv4(0x01) host:', host);
        } else {
          console.log('[mock-socks5] ATYP unsupported:', atyp);
          socket.end();
          return;
        }
        const port = buf.readUInt16BE(offset);
        stage = 'established';
        const upstream = net.connect(port, host, () => {
          socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          upstream.pipe(socket);
          socket.pipe(upstream);
        });
        upstream.on('error', () => socket.end());
      }
    });
  })
  .listen(PORT, '127.0.0.1', () => console.log(`[mock-socks5] listening 127.0.0.1:${PORT}`));
