import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/**
 * Bearer tokens (agents, sessions): 32 random bytes, so a fast unsalted hash is enough to store
 * them. A prefix makes leaked tokens recognizable, e.g. for secret scanners.
 */
export function newToken(prefix: string): string {
  return prefix + randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A random password for new accounts and resets, shown once: 18 bytes ≈ 24 characters. */
export function newPassword(): string {
  return randomBytes(18).toString('base64url');
}

export const MIN_PASSWORD_LENGTH = 12;

// Passwords are low-entropy, so they get a slow, salted hash: scrypt with OWASP's recommended cost
// (N = 2^17). TRIMTAB_PASSWORD_HASH_COST lowers it for tests only; it never goes below 2^14.
const SCRYPT = { r: 8, p: 1, keyLength: 64, saltLength: 16, defaultCost: 17, minCost: 14 } as const;

function scryptN(): number {
  const configured = Number(process.env.TRIMTAB_PASSWORD_HASH_COST ?? SCRYPT.defaultCost);
  const cost = Number.isInteger(configured) ? Math.max(configured, SCRYPT.minCost) : SCRYPT.defaultCost;
  return 2 ** cost;
}

function scryptAsync(password: string, salt: Buffer, keyLength: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, keyLength, options, (error, key) => (error ? reject(error) : resolve(key))),
  );
}

/** Encodes as `scrypt$N$r$p$salt$hash` (base64url), so the parameters can change without breaking old hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT.saltLength);
  const { r, p, keyLength } = SCRYPT;
  const N = scryptN();
  const key = await scryptAsync(password, salt, keyLength, { N, r, p, maxmem: 256 * N * r });
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = encoded.split('$');
  if (scheme !== 'scrypt' || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const N = Number(n);
  const key = await scryptAsync(password, Buffer.from(salt, 'base64url'), expected.length, {
    N,
    r: Number(r),
    p: Number(p),
    maxmem: 256 * N * Number(r),
  });
  return timingSafeEqual(key, expected);
}

let dummyHash: Promise<string> | undefined;

/** Hash of a random password, compared against when the user doesn't exist, so both cases take as long. */
export function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(newPassword());
  return dummyHash;
}
