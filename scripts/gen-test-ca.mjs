#!/usr/bin/env node
/**
 * Regenerates the throwaway test CA + 127.0.0.1 proxy cert used by the
 * vitest relay-upstreams suite and the local mock HTTPS proxy. Pure Node
 * (node-forge, a devDependency): works identically on Windows, macOS and
 * Linux with no Bash or OpenSSL prerequisite. Runs via `npm run pretest`;
 * certs are gitignored, valid for 7 days, and regenerated when missing or
 * older than 6 days.
 */
import { existsSync, mkdirSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import forge from 'node-forge';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const caDir = join(root, '.test-ca');
const scriptsCaDir = join(root, 'scripts', 'test-ca');
const caPemPath = join(caDir, 'ca.pem');
const SIX_DAYS_MS = 6 * 24 * 60 * 60 * 1000;

if (existsSync(caPemPath) && Date.now() - statSync(caPemPath).mtimeMs < SIX_DAYS_MS) {
  process.exit(0);
}

mkdirSync(caDir, { recursive: true });
mkdirSync(scriptsCaDir, { recursive: true });

const days = 7;
const notBefore = new Date();
const notAfter = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

// --- CA ---
const caKeys = forge.pki.rsa.generateKeyPair(2048);
const caCert = forge.pki.createCertificate();
caCert.publicKey = caKeys.publicKey;
caCert.serialNumber = '01';
caCert.validity.notBefore = notBefore;
caCert.validity.notAfter = notAfter;
const caAttrs = [{ name: 'commonName', value: 'LiteBoxTestCA' }];
caCert.setSubject(caAttrs);
caCert.setIssuer(caAttrs);
caCert.setExtensions([{ name: 'basicConstraints', cA: true, critical: true }]);
caCert.sign(caKeys.privateKey, forge.md.sha256.create());

// --- 127.0.0.1 proxy cert, signed by the CA ---
const proxyKeys = forge.pki.rsa.generateKeyPair(2048);
const proxyCert = forge.pki.createCertificate();
proxyCert.publicKey = proxyKeys.publicKey;
proxyCert.serialNumber = '02';
proxyCert.validity.notBefore = notBefore;
proxyCert.validity.notAfter = notAfter;
proxyCert.setSubject([{ name: 'commonName', value: '127.0.0.1' }]);
proxyCert.setIssuer(caAttrs);
proxyCert.setExtensions([
  { name: 'basicConstraints', cA: false },
  { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
]);
proxyCert.sign(caKeys.privateKey, forge.md.sha256.create());

writeFileSync(caPemPath, forge.pki.certificateToPem(caCert));
writeFileSync(join(caDir, 'ca-key.pem'), forge.pki.privateKeyToPem(caKeys.privateKey));
writeFileSync(join(caDir, 'proxy-cert.pem'), forge.pki.certificateToPem(proxyCert));
writeFileSync(join(caDir, 'proxy-key.pem'), forge.pki.privateKeyToPem(proxyKeys.privateKey));
copyFileSync(join(caDir, 'proxy-cert.pem'), join(scriptsCaDir, 'proxy-cert.pem'));
copyFileSync(join(caDir, 'proxy-key.pem'), join(scriptsCaDir, 'proxy-key.pem'));
console.log('[gen-test-ca] regenerated .test-ca/ (valid 7 days)');
