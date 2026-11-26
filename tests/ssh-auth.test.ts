/**
 * Sub-Phase 3.2/3.3 authentication fixtures (brought forward from 6.2).
 *
 * Exercises the secret-bearing auth paths - password, private key,
 * private key + passphrase - against real in-process ssh2 servers, with
 * the secret store satisfied through the cryptoStore DI seam (fixture
 * cipher) instead of any OS keystore. Also proves the runtime default
 * fails closed when OS encryption is unavailable.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { utils } from 'ssh2';

// electron is not available under vitest; cryptoStore must see "no OS encryption".
vi.mock('electron', () => ({
  app: { isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error('Encryption is not available.');
    },
    decryptString: () => {
      throw new Error('Encryption is not available.');
    },
    decryptStringAsync: async () => ({ shouldReEncrypt: false, result: 'async-secret' }),
  },
}));

import {
  decryptSecret,
  encryptSecret,
  initSecretCipher,
  type SecretCipher,
} from '../src/main/cryptoStore';
import {
  SshTunnelManager,
  TunnelError,
  type TunnelOptions,
} from '../src/main/sshTunnelManager';

const MOCK = join(__dirname, '..', 'scripts', 'mock-ssh-server.mjs');
const USER = 'tunneluser';
const PASS = 'tunnelpass';

const fixtureCipher: SecretCipher = {
  encrypt: async (plain) => 'fixture:' + Buffer.from(plain, 'utf8').toString('base64'),
  decrypt: async (b64) =>
    b64.startsWith('fixture:')
      ? { ok: true, value: Buffer.from(b64.slice('fixture:'.length), 'base64').toString('utf8') }
      : { ok: false, reason: 'DPAPI_MISMATCH' },
};

const children: ChildProcess[] = [];
let workDir: string;

function startMock(port: number, env: Record<string, string> = {}): Promise<void> {
  const child = spawn(process.execPath, [MOCK], {
    env: { ...process.env, MOCK_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`mock on ${port} did not start`)), 8000);
    child.stdout!.on('data', (d: Buffer) => {
      if (d.toString().includes('[mock-ssh] listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', () => {
      clearTimeout(timer);
      reject(new Error(`mock on ${port} exited early`));
    });
  });
}

/** SHA-256 fingerprint of the mock server's stable host key, OpenSSH format. */
function hostFingerprint(port: number): string {
  const pem = readFileSync(join(tmpdir(), `mock-ssh-hostkey-${port}.pem`), 'utf8');
  const parsed = utils.parseKey(pem);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (key instanceof Error) throw key;
  const blob = key.getPublicSSH();
  return 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

function tunnelOptions(port: number, localSocksPort: number, extra: Partial<TunnelOptions>): TunnelOptions {
  return {
    sshHostId: `fixture-${port}`,
    host: '127.0.0.1',
    port,
    username: USER,
    knownHostFingerprint: hostFingerprint(port),
    keepaliveIntervalSec: 15,
    localSocksPort,
    autoReconnect: false,
    ...extra,
  };
}

async function readyTunnel(opts: TunnelOptions): Promise<SshTunnelManager> {
  const manager = new SshTunnelManager();
  await manager.startTunnel(opts);
  expect(manager.getState()).toBe('TUNNEL_READY');
  return manager;
}

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'litebox-fixture-'));
});

afterAll(async () => {
  initSecretCipher(null);
  for (const child of children) child.kill('SIGTERM');
  rmSync(workDir, { recursive: true, force: true });
});

describe('cryptoStore DI seam', () => {
  it('fails closed with no OS encryption and no fixture cipher', async () => {
    initSecretCipher(null);
    await expect(encryptSecret('s3cret')).rejects.toThrow(/unavailable/i);
  });

  it('round-trips secrets through an injected fixture cipher', async () => {
    initSecretCipher(fixtureCipher);
    const blob = await encryptSecret('s3cret');
    expect(blob.startsWith('fixture:')).toBe(true);
    expect(await decryptSecret(blob)).toEqual({ ok: true, value: 's3cret' });
    // A blob not written by this environment is a mismatch, never a throw.
    expect(await decryptSecret('AAAAbbbbCCCC')).toEqual({ ok: false, reason: 'DPAPI_MISMATCH' });
  });

  it('unwraps Electron 45 { shouldReEncrypt, result } from decryptStringAsync', async () => {
    initSecretCipher(null);
    try {
      expect(await decryptSecret(Buffer.from('blob').toString('base64'))).toEqual({
        ok: true,
        value: 'async-secret',
      });
    } finally {
      initSecretCipher(fixtureCipher);
    }
  });
});

describe('SSH password auth (fixture secrets)', () => {
  const PORT = 2291;
  beforeAll(async () => {
    // stable host key first so the fingerprint exists before we compute it
    await startMock(PORT, { MOCK_REQUIRE: 'password' });
  });

  it('connects with the correct password', async () => {
    const password = await decryptSecret(await encryptSecret(PASS));
    expect(password).toEqual({ ok: true, value: PASS });
    const manager = await readyTunnel(
      tunnelOptions(PORT, 12901, { password: password.ok ? password.value : undefined }),
    );
    await manager.stopTunnel();
    expect(manager.getState()).toBe('TUNNEL_STOPPED');
  });

  it('rejects a wrong password as AUTH_FAILED', async () => {
    const manager = new SshTunnelManager();
    await expect(
      manager.startTunnel(tunnelOptions(PORT, 12902, { password: 'wrong-pass' })),
    ).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await manager.stopTunnel();
  });
});

describe('SSH private-key auth (fixture keys)', () => {
  const PORT = 2292;
  let plainKey: string;

  beforeAll(async () => {
    const kp = utils.generateKeyPairSync('ed25519');
    plainKey = kp.private.toString();
    writeFileSync(join(workDir, 'fixture.pub'), kp.public.toString());
    await startMock(PORT, { MOCK_REQUIRE: 'publickey', MOCK_PUBKEY_FILE: join(workDir, 'fixture.pub') });
  });

  it('connects with an inline private key', async () => {
    const key = await decryptSecret(await encryptSecret(plainKey));
    const manager = await readyTunnel(
      tunnelOptions(PORT, 12903, { privateKey: key.ok ? key.value : undefined }),
    );
    await manager.stopTunnel();
  });

  it('rejects an unknown key as AUTH_FAILED', async () => {
    const other = utils.generateKeyPairSync('ed25519');
    const manager = new SshTunnelManager();
    await expect(
      manager.startTunnel(tunnelOptions(PORT, 12904, { privateKey: other.private.toString() })),
    ).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await manager.stopTunnel();
  });
});

describe('SSH private-key + passphrase auth (fixture keys)', () => {
  const PORT = 2293;
  let encKey: string;

  beforeAll(async () => {
    const kp = utils.generateKeyPairSync('ed25519', { passphrase: 'fixture-pass', cipher: 'aes256-cbc', rounds: 100 });
    encKey = kp.private.toString();
    writeFileSync(join(workDir, 'fixture-enc.pub'), kp.public.toString());
    await startMock(PORT, { MOCK_REQUIRE: 'publickey', MOCK_PUBKEY_FILE: join(workDir, 'fixture-enc.pub') });
  });

  it('connects with encrypted key + correct passphrase', async () => {
    const key = await decryptSecret(await encryptSecret(encKey));
    const pass = await decryptSecret(await encryptSecret('fixture-pass'));
    const manager = await readyTunnel(
      tunnelOptions(PORT, 12905, {
        privateKey: key.ok ? key.value : undefined,
        passphrase: pass.ok ? pass.value : undefined,
      }),
    );
    await manager.stopTunnel();
  });

  it('fails cleanly with a wrong passphrase', async () => {
    const manager = new SshTunnelManager();
    try {
      await manager.startTunnel(
        tunnelOptions(PORT, 12906, { privateKey: encKey, passphrase: 'wrong-pass' }),
      );
      expect.unreachable('wrong passphrase must not connect');
    } catch (err) {
      expect(err).toBeInstanceOf(TunnelError);
      expect(['KEY_PARSE_ERROR', 'AUTH_FAILED']).toContain((err as TunnelError).code);
    }
    await manager.stopTunnel();
  });
});
