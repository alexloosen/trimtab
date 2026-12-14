import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Encrypts secrets set in the console (ADR 0031) with AES-256-GCM, under a key the database never
 * sees (`TRIMTAB_SECRET_KEY`, or a key file): a copy of the database alone reveals none.
 * Each secret is bound to its tenant and key, so a value can't be moved to another setting.
 */
export class SecretBox {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('TRIMTAB_SECRET_KEY must be 32 bytes, base64-encoded');
    this.#key = key;
  }

  /**
   * The installation's key: `TRIMTAB_SECRET_KEY` if set, else the one in `file`, which is created
   * with a new key on first start. A provisioned installation must stop if it loses the key.
   */
  static async load(value: string | undefined, file: string, mode: 'create' | 'require' = 'create'): Promise<{ box: SecretBox; created: boolean }> {
    if (value) return { box: new SecretBox(Buffer.from(value, 'base64')), created: false };
    if (existsSync(file)) return { box: new SecretBox(Buffer.from((await readFile(file, 'utf8')).trim(), 'base64')), created: false };
    if (mode === 'require') throw new Error(`Missing ${file}. Restore the settings key before starting the service.`);
    const key = SecretBox.newKey();
    await mkdir(dirname(file), { recursive: true });
    // Readable by the server's account only, where the platform allows it.
    await writeFile(file, `${key}\n`, { mode: 0o600, flag: 'wx' });
    return { box: new SecretBox(Buffer.from(key, 'base64')), created: true };
  }

  /** A new key, base64-encoded, for `TRIMTAB_SECRET_KEY`. */
  static newKey(): string {
    return randomBytes(32).toString('base64');
  }

  encrypt(plain: string, binding: string): Buffer {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key, nonce);
    cipher.setAAD(Buffer.from(binding, 'utf8'));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]);
  }

  /** Throws if the bytes were changed, moved to another setting, or encrypted under another key. */
  decrypt(bytes: Buffer, binding: string): string {
    const decipher = createDecipheriv('aes-256-gcm', this.#key, bytes.subarray(0, NONCE_BYTES));
    decipher.setAAD(Buffer.from(binding, 'utf8'));
    decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  }
}

/** What a secret is bound to: its tenant and its key. */
export function bindingOf(tenantId: string, key: string): string {
  return `${tenantId}:${key}`;
}
