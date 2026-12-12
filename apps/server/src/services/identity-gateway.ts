import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { AuthenticationError, isActorId, isTenantId } from '@trimtab/core';
import { hashToken } from './secrets.ts';

interface Identity {
  tenant: string;
  subject: string;
  userId: string;
}

export interface IdentityGateway {
  publicKey: KeyObject;
  identities: Identity[];
}

/** A dedicated public key pins the issuer. Tenant roles remain under local administration. */
export function identityGateway(env: NodeJS.ProcessEnv): IdentityGateway | undefined {
  const key = env.TRIMTAB_IDENTITY_PUBLIC_KEY;
  const bindings = env.TRIMTAB_IDENTITY_BINDINGS;
  if (key === undefined && bindings === undefined) return undefined;
  if (!key || !bindings) throw new Error('Both identity gateway settings are required');
  const publicKey = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
  const identities: unknown = JSON.parse(bindings);
  if (publicKey.asymmetricKeyType !== 'ed25519' || !Array.isArray(identities) || !identities.length) {
    throw new Error('Expected an Ed25519 public key and identity mappings');
  }
  const seen = new Set<string>();
  for (const binding of identities) {
    if (!binding || typeof binding.tenant !== 'string' || !isTenantId(binding.tenant) ||
        typeof binding.userId !== 'string' || !isActorId(binding.userId) ||
        typeof binding.subject !== 'string' || !binding.subject.trim()) throw new Error('Invalid gateway mapping');
    for (const id of ['user/' + binding.userId, 'subject/' + binding.subject]) {
      const qualified = binding.tenant + '/' + id;
      if (seen.has(qualified)) throw new Error('Duplicate gateway mapping');
      seen.add(qualified);
    }
  }
  return { publicKey, identities };
}

export function identityHash(gateway: IdentityGateway, identity: Identity): string {
  return hashToken(JSON.stringify([gateway.publicKey.export({ format: 'pem', type: 'spki' }), identity.tenant, identity.subject, identity.userId]));
}

export function verifyIdentity(gateway: IdentityGateway, tenant: string, assertion: string) {
  const denied = new AuthenticationError('A fresh verified sign-in with MFA is required');
  const [body, signature, extra] = assertion.split('.');
  if (!body || !signature || extra !== undefined || !verify(null, Buffer.from(body), gateway.publicKey, Buffer.from(signature, 'base64url'))) throw denied;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw denied;
  }
  if (!claims || typeof claims !== 'object') throw denied;
  const { audience, mfa, subject, expires, nonce, tenant: destination } = claims as Record<string, unknown>;
  const identity = gateway.identities.find(item => item.tenant === tenant && item.subject === subject);
  const now = Date.now();
  if (!identity || destination !== tenant || audience !== 'trimtab' || mfa !== true ||
      typeof nonce !== 'string' || nonce.length < 16 || !Number.isSafeInteger(expires) ||
      typeof expires !== 'number' || expires <= now || expires > now + 60_000) throw denied;
  return { userId: identity.userId, identityHash: identityHash(gateway, identity), nonceHash: hashToken(nonce), expiresAt: new Date(expires) };
}
