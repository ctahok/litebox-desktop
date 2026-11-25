import { safeStorage } from 'electron';

/**
 * DPAPI-backed secret store (Sub-Phase 3.2).
 *
 * Every secret LiteBox stores - proxy passwords, SSH passwords, inline
 * private keys, key passphrases - passes through here. Only base64 DPAPI
 * blobs ever reach config.json; plaintext never touches disk or logs.
 * Decrypted values are never sent to the renderer.
 *
 * Zero-plaintext rule: when OS encryption is unavailable, encryptSecret
 * THROWS and nothing is persisted. There is no runtime fallback, no
 * environment switch, no reversible encoding.
 *
 * Test seam: initSecretCipher lets unit tests (Phase 6.2, vitest) inject a
 * fixture cipher from the test harness. Application runtime code never
 * calls it; the default is always safeStorage.
 */

export type DecryptResult =
  | { ok: true; value: string }
  | { ok: false; reason: 'DPAPI_MISMATCH' };

export interface SecretCipher {
  encrypt(plainText: string): Promise<string>;
  decrypt(b64: string): Promise<DecryptResult>;
}

const safeStorageCipher: SecretCipher = {
  async encrypt(plainText) {
    const encrypted = await safeStorage.encryptStringAsync(plainText);
    return encrypted.toString('base64');
  },
  async decrypt(b64) {
    try {
      const result = await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'));
      // Electron 45: async decrypt signals an undecryptable blob with { error }.
      if (typeof result === 'object' && result !== null && 'error' in result) {
        return { ok: false, reason: 'DPAPI_MISMATCH' };
      }
      return { ok: true, value: result as unknown as string };
    } catch {
      return { ok: false, reason: 'DPAPI_MISMATCH' };
    }
  },
};

let activeCipher: SecretCipher | null = null;

/** Test-fixture injection point; never called from application code. */
export function initSecretCipher(cipher: SecretCipher | null): void {
  activeCipher = cipher;
}

export async function encryptSecret(plainText: string): Promise<string> {
  if (activeCipher) {
    return activeCipher.encrypt(plainText);
  }
  if (!safeStorage.isEncryptionAvailable()) {
    // Fail closed: never persist a secret we cannot encrypt.
    throw new Error('OS secret encryption is unavailable; refusing to store the secret.');
  }
  return safeStorageCipher.encrypt(plainText);
}

/**
 * Decrypts a base64 DPAPI blob. A portable folder copied to another PC or
 * Windows user cannot be decrypted; that failure is reported, never thrown,
 * so callers can set requiresReauth and lock the kill switch instead of
 * crashing.
 */
export async function decryptSecret(b64: string): Promise<DecryptResult> {
  if (activeCipher) {
    return activeCipher.decrypt(b64);
  }
  return safeStorageCipher.decrypt(b64);
}
