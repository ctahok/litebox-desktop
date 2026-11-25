#!/usr/bin/env node
/**
 * Mock SSH server (ssh2.Server) accepting password auth and direct-tcpip
 * forwarding, for tunnel acceptance tests. Listens on 127.0.0.1:2222.
 */
import net from 'node:net';
import pkg from 'ssh2';
const { Server: SshServer, utils } = pkg;

const USER = 'tunneluser';
const PASS = 'tunnelpass';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REQUIRE = process.env.MOCK_REQUIRE ?? 'any';
const PUBKEY_FILE = process.env.MOCK_PUBKEY_FILE;
let allowedKey = null;
let allowedBlob = null;
if (PUBKEY_FILE) {
  const parsed = utils.parseKey(readFileSync(PUBKEY_FILE, 'utf8'));
  allowedKey = Array.isArray(parsed) ? parsed[0] : parsed;
  if (allowedKey instanceof Error) throw allowedKey;
  allowedBlob = allowedKey.getPublicSSH();
}
const KEY_FILE = join(tmpdir(), `mock-ssh-hostkey-${process.env.MOCK_PORT ?? 2222}.pem`);
let hostKeyPem;
if (existsSync(KEY_FILE)) {
  hostKeyPem = readFileSync(KEY_FILE, 'utf8');
} else {
  hostKeyPem = utils.generateKeyPairSync('ed25519').private.toString();
  writeFileSync(KEY_FILE, hostKeyPem);
}

const server = new SshServer({ hostKeys: [hostKeyPem] }, (client) => {
  client.on('authentication', (ctx) => {
    if (REQUIRE === 'any' && ctx.method === 'none') {
      console.log('[mock-ssh] none-auth OK for', ctx.username);
      ctx.accept();
    } else if ((REQUIRE === 'any' || REQUIRE === 'password') && ctx.method === 'password' && ctx.username === USER && ctx.password === PASS) {
      console.log('[mock-ssh] password auth OK for', ctx.username);
      ctx.accept();
    } else if ((REQUIRE === 'any' || REQUIRE === 'publickey') && ctx.method === 'publickey' && allowedKey && ctx.key.algo === allowedKey.type && ctx.key.data.equals(allowedBlob)) {
      if (!ctx.signature) {
        // Key-acceptability query: approve so the client sends the signed request.
        ctx.accept();
      } else if (allowedKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo)) {
        console.log('[mock-ssh] publickey auth OK for', ctx.username);
        ctx.accept();
      } else {
        console.log('[mock-ssh] publickey REJECTED (bad signature) for', ctx.username);
        ctx.reject();
      }
    } else {
      console.log('[mock-ssh] auth REJECTED for', ctx.username, 'method', ctx.method);
      ctx.reject();
    }
  });
  client.on('ready', () => {
    client.on('tcpip', (accept, _reject, info) => {
      console.log('[mock-ssh] direct-tcpip to', `${info.destIP}:${info.destPort}`);
      // Tests may map an intentionally unresolvable hostname back to localhost
      // so they can assert the hostname string survived without DNS.
      const connectHost =
        process.env.MOCK_MAP_UNRESOLVABLE && info.destIP === process.env.MOCK_MAP_UNRESOLVABLE
          ? '127.0.0.1'
          : info.destIP;
      const upstream = net.connect(info.destPort, connectHost, () => {
        const stream = accept();
        stream.pipe(upstream);
        upstream.pipe(stream);
      });
      upstream.on('error', () => {});
    });
  });
  client.on('error', () => {});
});

server.listen(Number(process.env.MOCK_PORT ?? 2222), '127.0.0.1', () => console.log('[mock-ssh] listening', Number(process.env.MOCK_PORT ?? 2222)));
