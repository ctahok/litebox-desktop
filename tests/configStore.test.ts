/**
 * Sub-Phase 6.2: ConfigStore durability suite.
 *
 * Covers atomic write/read roundtrip, schema defaults, and corruption
 * backup/recovery. Electron's app module is mocked so userData points at a
 * fresh tmp directory per test; no OS keystore or real profile is touched.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let userDataDir: string;

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => {
      if (name === 'userData') {
        return userDataDir;
      }
      return userDataDir;
    },
    setPath: () => undefined,
  },
}));

async function freshStore() {
  vi.resetModules();
  const mod = await import('../src/main/configStore');
  return mod;
}

beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'litebox-config-'));
  delete process.env['PORTABLE_EXECUTABLE_DIR'];
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
});

describe('ConfigStore', () => {
  it('writes defaults on first boot and reads them back', async () => {
    const { ConfigStore, defaultConfig } = await freshStore();
    const store = new ConfigStore();
    const filePath = store.getFilePath();
    expect(existsSync(filePath)).toBe(true);
    const onDisk = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    expect(onDisk['version']).toBe(defaultConfig().version);
    // defaultConfig() mints fresh service UUIDs per call; compare structure.
    expect(store.getConfig().services.map((svc) => svc.name)).toEqual(
      defaultConfig().services.map((svc) => svc.name),
    );
    expect(store.getConfig().proxy.enabled).toBe(false);
    expect(store.getConfig().privacy.doNotDisturb).toBe(false);
  });

  it('round-trips an update atomically with no leftover .tmp file', async () => {
    const { ConfigStore } = await freshStore();
    const store = new ConfigStore();
    store.updateConfig({ hibernation: { timeoutMinutes: 17 } });
    const reread = new ConfigStore();
    expect(reread.getConfig().hibernation.timeoutMinutes).toBe(17);
    const leftovers = readdirSync(userDataDir).filter((f) => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('backs up a corrupt file to .corrupt and boots clean defaults', async () => {
    const { ConfigStore, defaultConfig } = await freshStore();
    const first = new ConfigStore();
    writeFileSync(first.getFilePath(), '{"version":1,"services":[{broken', 'utf8');
    const recovered = new ConfigStore();
    expect(recovered.getConfig().services.map((svc) => svc.name)).toEqual(
      defaultConfig().services.map((svc) => svc.name),
    );
    expect(existsSync(`${first.getFilePath()}.corrupt`)).toBe(true);
    // The recovered store persisted a valid file again.
    const onDisk = JSON.parse(readFileSync(first.getFilePath(), 'utf8')) as Record<string, unknown>;
    expect(onDisk['version']).toBe(defaultConfig().version);
  });

  it('falls back to defaults when the schema version mismatches', async () => {
    const { ConfigStore, defaultConfig } = await freshStore();
    const first = new ConfigStore();
    writeFileSync(
      first.getFilePath(),
      JSON.stringify({ ...defaultConfig(), version: 999 }),
      'utf8',
    );
    const store = new ConfigStore();
    expect(store.getConfig().version).toBe(defaultConfig().version);
  });

  it('renderer patches cannot inject secret-bearing fields', async () => {
    const { ConfigStore } = await freshStore();
    const store = new ConfigStore();
    store.updateConfig({
      proxy: {
        profiles: [
          {
            id: 'p1',
            name: 'x',
            type: 'socks5',
            host: 'h',
            port: 1,
            username: 'u',
            encryptedPasswordB64: 'PLAINTEXT-ATTEMPT',
          },
        ],
      },
    } as never);
    const profiles = store.getConfig().proxy.profiles;
    const raw = readFileSync(store.getFilePath(), 'utf8');
    expect(raw).not.toContain('PLAINTEXT-ATTEMPT');
    expect(
      profiles.every(
        (p) => !('encryptedPasswordB64' in p) || p.encryptedPasswordB64 !== 'PLAINTEXT-ATTEMPT',
      ),
    ).toBe(true);
  });

  it('sanitizeConfig strips all DPAPI blobs and sets has* flags', async () => {
    const { ConfigStore, sanitizeConfig } = await freshStore();
    const store = new ConfigStore();
    store.updateTrusted({
      proxy: {
        profiles: [
          {
            id: 'p1',
            name: 'proxy',
            type: 'standard',
            protocol: 'socks5',
            host: '127.0.0.1',
            port: 1080,
            username: 'u',
            encryptedPasswordB64: 'SECRET_BLOB',
            requiresReauth: false,
          },
        ],
        sshHosts: [
          {
            id: 'h1',
            name: 'ssh',
            host: '127.0.0.1',
            port: 22,
            username: 'u',
            authType: 'privateKey',
            encryptedPasswordB64: null,
            keySource: 'inline',
            encryptedPrivateKeyB64: 'KEY_BLOB',
            privateKeyPath: null,
            encryptedPassphraseB64: 'PASS_BLOB',
            jumpHostId: null,
            knownHostFingerprint: null,
            keepaliveIntervalSec: 15,
            requiresReauth: false,
          },
        ],
      },
    });
    const sanitized = sanitizeConfig(store.getConfig());
    const prof = sanitized.proxy.profiles[0];
    expect(prof.type === 'standard' && prof.encryptedPasswordB64).toBeNull();
    expect(prof.type === 'standard' && prof.hasPassword).toBe(true);
    const host = sanitized.proxy.sshHosts[0];
    expect(host.encryptedPasswordB64).toBeNull();
    expect(host.encryptedPrivateKeyB64).toBeNull();
    expect(host.encryptedPassphraseB64).toBeNull();
    expect(host.hasPassword).toBe(false);
    expect(host.hasInlineKey).toBe(true);
    expect(host.hasPassphrase).toBe(true);
  });
});
