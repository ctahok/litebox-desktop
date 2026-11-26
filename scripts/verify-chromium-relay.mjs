#!/usr/bin/env node
/**
 * Repeatable real-Chromium regression for the proxy relay (spec: all session
 * traffic through the relay, fail-closed kill switch, per-session credential).
 * Needs a display (on Linux CI use `xvfb-run -a npm run verify:chromium`).
 * Run `node scripts/gen-test-ca.mjs` first (npm test does this).
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const bundle = join(tmpdir(), 'litebox-relay-bundle.cjs');
await build({
  entryPoints: [join(root, 'src/main/proxyRelay.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: bundle,
  logLevel: 'error',
});
const electron = require('electron');
const run = spawnSync(electron, [join(root, 'scripts/chromium-relay-check.cjs'), '--no-sandbox'], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: {
    ...process.env,
    RELAY_BUNDLE: bundle,
    REPO_ROOT: root,
    NODE_EXTRA_CA_CERTS: join(root, '.test-ca', 'ca.pem'),
  },
  encoding: 'utf8',
  timeout: 90_000,
});
const line = (run.stdout || '').split('\n').find((l) => l.startsWith('RESULT'));
console.log(line ?? 'no RESULT line');
process.exit(run.status === 0 && line ? 0 : 1);
