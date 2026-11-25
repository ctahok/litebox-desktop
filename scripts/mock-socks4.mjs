#!/usr/bin/env node
/** Mock SOCKS4a server for relay tests. */
import net from 'node:net';
const PORT = Number(process.env.MOCK_PORT ?? 11082);
net.createServer((socket) => {
  let buf = Buffer.alloc(0);
  let done = false;
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    if (done) return;
    buf = Buffer.concat([buf, chunk]);
    if (buf.length < 9) return;
    const vn = buf[0], cd = buf[1];
    if (vn !== 0x04 || cd !== 0x01) { console.log('[mock-socks4] bad request', vn, cd); socket.end(); return; }
    const port = buf.readUInt16BE(2);
    const ip = [...buf.subarray(4, 8)].join('.');
    let idx = buf.indexOf(0x00, 8);
    if (idx === -1) return;
    const user = buf.subarray(8, idx).toString();
    let host = ip;
    if (ip.startsWith('0.0.0.') && ip !== '0.0.0.0') {
      const end = buf.indexOf(0x00, idx + 1);
      if (end === -1) return;
      host = buf.subarray(idx + 1, end).toString();
      console.log('[mock-socks4] 4a DOMAIN host:', host, 'port:', port, 'user:', JSON.stringify(user));
    } else {
      console.log('[mock-socks4] IPv4 host:', host, 'port:', port);
    }
    done = true;
    const upstream = net.connect(port, host, () => {
      socket.write(Buffer.from([0x00, 0x5a, 0, 0, 0, 0, 0, 0]));
      upstream.pipe(socket); socket.pipe(upstream);
    });
    upstream.on('error', () => { socket.write(Buffer.from([0x00, 0x5b, 0, 0, 0, 0, 0, 0])); socket.end(); });
  });
}).listen(PORT, '127.0.0.1', () => console.log(`[mock-socks4] listening 127.0.0.1:${PORT}`));
