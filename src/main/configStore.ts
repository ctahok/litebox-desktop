import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPathInfo } from './paths';
import type { AppConfig, DeepPartial, ServiceTab } from '../shared/types';

/** Secret blob keys: writable only through dedicated main-process handlers. */
const SECRET_KEYS = new Set([
  'encryptedPasswordB64',
  'encryptedPrivateKeyB64',
  'encryptedPassphraseB64',
]);

export function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripSecrets);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (!SECRET_KEYS.has(key)) {
        out[key] = stripSecrets(inner);
      }
    }
    return out;
  }
  return value;
}

/**
 * Renderer-facing config snapshot: DPAPI blobs removed, replaced by has*
 * flags, so no secret material of any kind crosses the bridge.
 */
export function sanitizeConfig(config: AppConfig): AppConfig {
  return {
    ...config,
    proxy: {
      ...config.proxy,
      profiles: config.proxy.profiles.map((profile) =>
        profile.type === 'standard'
          ? {
              ...profile,
              encryptedPasswordB64: null,
              hasPassword: profile.encryptedPasswordB64 !== null,
            }
          : profile,
      ),
      sshHosts: config.proxy.sshHosts.map((host) => ({
        ...host,
        encryptedPasswordB64: null,
        encryptedPrivateKeyB64: null,
        encryptedPassphraseB64: null,
        hasPassword: host.encryptedPasswordB64 !== null,
        hasInlineKey: host.encryptedPrivateKeyB64 !== null,
        hasPassphrase: host.encryptedPassphraseB64 !== null,
      })),
    },
  };
}

/**
 * Atomic JSON config store with schema validation and corruption recovery.
 *
 * Writes go to config.json.tmp and are renamed into place so a crash
 * mid-write can never leave a half-written config. A config that fails to
 * parse is preserved as config.json.corrupt and defaults are restored.
 */

const CONFIG_VERSION = 1 as const;

function defaultServices(): ServiceTab[] {
  return [
    {
      id: randomUUID(),
      name: 'WhatsApp',
      preset: 'whatsapp',
      url: 'https://web.whatsapp.com',
      muted: false,
      hibernated: false,
      order: 0,
    },
    {
      id: randomUUID(),
      name: 'Telegram',
      preset: 'telegram',
      url: 'https://web.telegram.org/k/',
      muted: false,
      hibernated: false,
      order: 1,
    },
  ];
}

export function defaultConfig(): AppConfig {
  return {
    version: CONFIG_VERSION,
    theme: 'system',
    window: {
      width: 1280,
      height: 840,
      minimizeToTray: true,
      closeToTray: true,
      launchOnStartup: false,
    },
    hibernation: {
      enabled: true,
      timeoutMinutes: 30,
    },
    privacy: {
      blockWebRtcNonProxiedUdp: true,
      doNotDisturb: false,
    },
    updates: {
      autoUpdate: true,
      lastCheckedAt: null,
    },
    proxy: {
      enabled: false,
      activeProfileId: null,
      profiles: [],
      sshHosts: [],
    },
    services: defaultServices(),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merges a stored (possibly partial or older-shape) config over the
 * defaults. Arrays and primitives are replaced, plain objects merged, so a
 * forward-compatible file never loses keys this version does not know.
 */
function mergeWithDefaults(stored: Record<string, unknown>, defaults: AppConfig): AppConfig {
  const out = deepMerge(defaults as unknown as Record<string, unknown>, stored);
  out.version = CONFIG_VERSION;
  return out as unknown as AppConfig;
}

function deepMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const existing = out[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      out[key] = deepMerge(existing, value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export class ConfigStore {
  private config: AppConfig;
  private readonly filePath: string;

  constructor() {
    const { dataPath } = getPathInfo();
    mkdirSync(dataPath, { recursive: true });
    this.filePath = join(dataPath, 'config.json');
    this.config = this.load();
  }

  private load(): AppConfig {
    const defaults = defaultConfig();
    if (!existsSync(this.filePath)) {
      this.persist(defaults);
      return defaults;
    }
    let raw: string;
    try {
      raw = readFileSync(this.filePath, 'utf8');
    } catch {
      return defaults;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Corruption recovery: keep the broken file for forensics, boot clean.
      try {
        renameSync(this.filePath, `${this.filePath}.corrupt`);
      } catch {
        // Non-fatal: if the rename fails we still boot with defaults.
      }
      this.persist(defaults);
      return defaults;
    }
    if (!isPlainObject(parsed) || parsed['version'] !== CONFIG_VERSION) {
      return defaults;
    }
    return mergeWithDefaults(parsed, defaults);
  }

  private persist(config: AppConfig): void {
    const tmpPath = `${this.filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(config, null, 2), 'utf8');
    renameSync(tmpPath, this.filePath);
  }

  getConfig(): AppConfig {
    return this.config;
  }

  updateConfig(patch: DeepPartial<AppConfig>): AppConfig {
    if (!isPlainObject(patch)) {
      return this.config;
    }
    // Renderer-supplied patches can never write secret blobs; those only
    // change through the dedicated upsert handlers below (updateTrusted).
    const safePatch = stripSecrets(patch) as Record<string, unknown>;
    const merged = deepMerge(this.config as unknown as Record<string, unknown>, safePatch);
    merged.version = CONFIG_VERSION;
    this.config = merged as unknown as AppConfig;
    this.persist(this.config);
    return this.config;
  }

  /** Main-process-only write path that may carry DPAPI blobs. */
  updateTrusted(patch: DeepPartial<AppConfig>): AppConfig {
    if (!isPlainObject(patch)) {
      return this.config;
    }
    const merged = deepMerge(
      this.config as unknown as Record<string, unknown>,
      patch as Record<string, unknown>,
    );
    merged.version = CONFIG_VERSION;
    this.config = merged as unknown as AppConfig;
    this.persist(this.config);
    return this.config;
  }

  /** Test/diagnostic handle: absolute path of the live config file. */
  getFilePath(): string {
    return this.filePath;
  }
}

let store: ConfigStore | null = null;

export function getConfigStore(): ConfigStore {
  if (!store) {
    store = new ConfigStore();
  }
  return store;
}
