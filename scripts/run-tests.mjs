// Cross-platform test runner: sets NODE_EXTRA_CA_CERTS to the generated test
// CA and runs vitest. Needed because `VAR=value cmd` env-prefix syntax only
// works in POSIX shells; npm runs scripts with cmd.exe on Windows.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

process.env.NODE_EXTRA_CA_CERTS = path.join(process.cwd(), '.test-ca', 'ca.pem');

const vitestEntry = path.join('node_modules', 'vitest', 'vitest.mjs');
const result = spawnSync(process.execPath, [vitestEntry, 'run', '--passWithNoTests'], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(result.status ?? 1);
