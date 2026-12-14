import { actorOf, AuthenticationError, PermissionError, type User } from '@trimtab/core';
import { endSession, findSessionUser, getUserCredentials, recordLoginFailure, recordLoginSuccess, setUserPassword, type Pool } from '@trimtab/db';
import { identityHash, verifyIdentity, type IdentityGateway } from './identity-gateway.ts';
import { assertPasswordAcceptable } from './user-service.ts';
import { dummyPasswordHash, hashPassword, hashToken, newToken, verifyPassword } from './secrets.ts';

const SESSION_PREFIX = 'tts_';
/** Consecutive failed logins before an account is locked, and for how long. */
const LOCK_AFTER = 10;
const LOCK_MINUTES = 15;

export interface Session {
  user: User;
  /** Goes into the cookie; only its hash is stored. */
  token: string;
  expiresAt: Date;
}

export interface AuthOptions {
  sessionHours: number;
  gateway?: IdentityGateway;
  /** The tenant whose people log in here; its session tokens name it (ADR 0022). Default: the default tenant. */
  tenantId?: string;
}

/** Logging humans in and out. Every attempt is audited, successful or not. */
export class AuthService {
  readonly #pool: Pool;
  readonly #options: AuthOptions;

  constructor(pool: Pool, options: AuthOptions) {
    this.#pool = pool;
    this.#options = options;
  }

  get gatewayRequired(): boolean {
    return Boolean(this.#options.gateway);
  }

  assertLocalPasswordChange() {
    if (this.gatewayRequired) throw new PermissionError('Manage passwords through the identity provider');
  }

  async signIn(assertion: string): Promise<Session> {
    if (!this.#options.gateway) throw new AuthenticationError('Identity gateway unavailable');
    const proof = verifyIdentity(this.#options.gateway, this.#options.tenantId ?? 'default', assertion);
    const token = newToken(SESSION_PREFIX, this.#options.tenantId);
    const expiresAt = new Date(Date.now() + this.#options.sessionHours * 3600_000);
    const user = await recordLoginSuccess(this.#pool, { userId: proof.userId, assertion: proof, sessionTokenHash: hashToken(token), expiresAt });
    return { user, token, expiresAt };
  }

  /** Password failures share one response. Only the audit log distinguishes the reason. */
  async login(userId: string, password: string): Promise<Session> {
    if (this.gatewayRequired) throw new AuthenticationError('Use the identity gateway');
    const credentials = await getUserCredentials(this.#pool, userId);
    // Always run the slow hash, so a missing user takes as long as a wrong password.
    const passwordOk = await verifyPassword(password, credentials?.passwordHash ?? (await dummyPasswordHash()));

    const reason = !credentials
      ? 'unknown_user'
      : credentials.user.status !== 'active'
        ? 'disabled'
        : credentials.lockedUntil && credentials.lockedUntil > new Date()
          ? 'locked'
          : !passwordOk
            ? 'wrong_password'
            : null;
    if (reason) {
      await recordLoginFailure(this.#pool, { userId, reason, lockAfter: LOCK_AFTER, lockMinutes: LOCK_MINUTES });
      throw new AuthenticationError('Invalid user id or password');
    }

    const token = newToken(SESSION_PREFIX, this.#options.tenantId);
    const expiresAt = new Date(Date.now() + this.#options.sessionHours * 3600_000);
    const user = await recordLoginSuccess(this.#pool, { userId, sessionTokenHash: hashToken(token), expiresAt });
    return { user, token, expiresAt };
  }

  /** The user behind a session token, or null if it is unknown, expired or the user is disabled. */
  sessionUser(token: string): Promise<User | null> {
    if (!token.startsWith(SESSION_PREFIX)) return Promise.resolve(null);
    const { gateway, tenantId } = this.#options;
    const identities = gateway?.identities.filter(item => item.tenant === (tenantId ?? 'default')).map(item => identityHash(gateway, item));
    return findSessionUser(this.#pool, hashToken(token), identities);
  }

  logout(token: string, user: User): Promise<void> {
    return endSession(this.#pool, hashToken(token), user);
  }

  /** The user changes their own password; their other sessions end, this one stays. */
  async changePassword(user: User, sessionToken: string, currentPassword: string, newPassword: string): Promise<void> {
    this.assertLocalPasswordChange();
    const credentials = await getUserCredentials(this.#pool, user.id);
    if (!credentials || !(await verifyPassword(currentPassword, credentials.passwordHash))) {
      throw new AuthenticationError('The current password is wrong');
    }
    assertPasswordAcceptable(newPassword);
    await setUserPassword(this.#pool, user.id, {
      passwordHash: await hashPassword(newPassword),
      by: actorOf(user),
      keepSessionHash: hashToken(sessionToken),
    });
  }
}
