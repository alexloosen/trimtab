import { actorOf, AuthenticationError, ConflictError, NotFoundError, type Actor, type Role, type User, type UserStatus } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface UserRow {
  id: string;
  display_name: string;
  role: Role;
  status: UserStatus;
  password_hash: string;
  failed_logins: number;
  locked_until: Date | null;
  email: string | null;
  notify_by_email: boolean;
  slack_user_id: string | null;
  teams_user_id: string | null;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    email: row.email,
    notifyByEmail: row.notify_by_email,
    slackUserId: row.slack_user_id,
    teamsUserId: row.teams_user_id,
    lastLoginAt: row.last_login_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const UNIQUE_VIOLATION = '23505';

/** Who the audit log records for authentication events that have no authenticated actor yet. */
const AUTH: Actor = { type: 'system', id: 'auth' };

export interface CreateUserInput {
  id: string;
  displayName: string;
  role: Role;
  passwordHash: string;
  by: Actor;
  /** Refuse unless the tenant has no users yet: the first admin of an installation (ADR 0030). */
  onlyIfFirst?: boolean;
}

export async function hasUsers(pool: Pool): Promise<boolean> {
  const result = await pool.query('SELECT 1 FROM users LIMIT 1');
  return (result.rowCount ?? 0) > 0;
}

export async function createUser(pool: Pool, input: CreateUserInput): Promise<User> {
  return withTransaction(pool, async (client) => {
    if (input.onlyIfFirst) {
      // Two people racing for the first account: the lock makes the second one see the first.
      await client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
      const existing = await client.query('SELECT 1 FROM users LIMIT 1');
      if ((existing.rowCount ?? 0) > 0) throw new ConflictError('Trimtab already has users; an admin creates further accounts');
    }
    let row: UserRow | undefined;
    try {
      const inserted = await client.query<UserRow>(
        'INSERT INTO users (id, display_name, role, password_hash) VALUES ($1, $2, $3, $4) RETURNING *',
        [input.id, input.displayName, input.role, input.passwordHash],
      );
      row = inserted.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) throw new ConflictError(`User ${input.id} already exists`);
      throw error;
    }
    const user = toUser(row!);
    await appendAudit(client, {
      actor: input.by,
      eventType: 'user.created',
      subject: { type: 'user', id: user.id },
      payload: { displayName: user.displayName, role: user.role },
    });
    return user;
  });
}

export async function getUser(pool: Pool, id: string): Promise<User> {
  const result = await pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('User', id);
  return toUser(row);
}

export async function listUsers(pool: Pool): Promise<User[]> {
  const result = await pool.query<UserRow>('SELECT * FROM users ORDER BY id');
  return result.rows.map(toUser);
}

export interface UserCredentials {
  user: User;
  passwordHash: string;
  lockedUntil: Date | null;
}

/** For the login check only; never hand this to an adapter. */
export async function getUserCredentials(pool: Pool, id: string): Promise<UserCredentials | null> {
  const result = await pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  const row = result.rows[0];
  return row ? { user: toUser(row), passwordHash: row.password_hash, lockedUntil: row.locked_until } : null;
}

export interface LoginSuccessInput {
  userId: string;
  sessionTokenHash: string;
  assertion?: { identityHash: string; nonceHash: string; expiresAt: Date };
  expiresAt: Date;
}

/** Starts a session, clears failed attempts, sweeps expired sessions and audits the login. */
export async function recordLoginSuccess(pool: Pool, input: LoginSuccessInput): Promise<User> {
  return withTransaction(pool, async (client) => {
    if (input.assertion) {
      await client.query('DELETE FROM login_assertions WHERE expires_at <= now()');
      const consumed = await client.query(
        'INSERT INTO login_assertions SELECT $1, $2::timestamptz WHERE $2::timestamptz > now() ON CONFLICT DO NOTHING',
        [input.assertion.nonceHash, input.assertion.expiresAt],
      );
      if (!consumed.rowCount) throw new AuthenticationError('A fresh sign-in is required');
    }
    const updated = await client.query<UserRow>(
      `UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'active' RETURNING *`,
      [input.userId],
    );
    if (!updated.rows[0]) throw new AuthenticationError('Account unavailable');
    const user = toUser(updated.rows[0]);
    await client.query('DELETE FROM sessions WHERE expires_at <= now()');
    await client.query('INSERT INTO sessions (token_hash, user_id, expires_at, identity_hash) VALUES ($1, $2, $3, $4)', [
      input.sessionTokenHash,
      user.id,
      input.expiresAt,
      input.assertion?.identityHash ?? null,
    ]);
    await appendAudit(client, {
      actor: actorOf(user),
      eventType: 'user.login',
      subject: { type: 'user', id: user.id },
      payload: input.assertion ? { method: 'gateway', mfa: true } : {},
    });
    return user;
  });
}

export interface LoginFailureInput {
  /** The user id that was tried; it may not exist. */
  userId: string;
  reason: 'unknown_user' | 'wrong_password' | 'locked' | 'disabled';
  /** Lock the account after this many consecutive failures… */
  lockAfter: number;
  /** …for this many minutes. */
  lockMinutes: number;
}

/** Counts a failed attempt against an existing user (locking it at the threshold) and audits it. */
export async function recordLoginFailure(pool: Pool, input: LoginFailureInput): Promise<void> {
  await withTransaction(pool, async (client) => {
    let locked = false;
    if (input.reason === 'wrong_password') {
      const updated = await client.query<{ locked_until: Date | null }>(
        `UPDATE users
         SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END,
             updated_at = now()
         WHERE id = $1
         RETURNING locked_until`,
        [input.userId, input.lockAfter, input.lockMinutes],
      );
      locked = updated.rows[0]?.locked_until != null;
    }
    await appendAudit(client, {
      actor: AUTH,
      eventType: 'user.login_failed',
      subject: { type: 'user', id: input.userId },
      payload: { reason: input.reason, nowLocked: locked },
    });
  });
}

/** The user behind an unexpired session, or null. Disabled users have no sessions (see setUserStatus). */
export async function findSessionUser(pool: Pool, tokenHash: string, identities?: string[]): Promise<User | null> {
  const result = await pool.query<UserRow>(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.status = 'active'
       AND (CASE WHEN $2::text[] IS NULL THEN s.identity_hash IS NULL ELSE s.identity_hash = ANY($2) END)`,
    [tokenHash, identities ?? null],
  );
  const row = result.rows[0];
  return row ? toUser(row) : null;
}

export async function endSession(pool: Pool, tokenHash: string, user: User): Promise<void> {
  await withTransaction(pool, async (client) => {
    await client.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    await appendAudit(client, {
      actor: actorOf(user),
      eventType: 'user.logout',
      subject: { type: 'user', id: user.id },
      payload: {},
    });
  });
}

/**
 * Called after changing a role or status, inside the same transaction: if no active admin is left,
 * the change is refused, because nobody could manage users any more.
 */
async function assertAdminRemains(client: PoolClient): Promise<void> {
  // Locks the admin rows, so two concurrent demotions can't both pass this check.
  const admins = await client.query(`SELECT id FROM users WHERE role = 'admin' AND status = 'active' FOR UPDATE`);
  if (admins.rowCount === 0) throw new ConflictError('This would leave no active admin');
}

async function lockUser(client: PoolClient, id: string): Promise<UserRow> {
  const result = await client.query<UserRow>('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('User', id);
  return row;
}

export async function setUserRole(pool: Pool, id: string, role: Role, by: Actor): Promise<User> {
  return withTransaction(pool, async (client) => {
    const current = await lockUser(client, id);
    if (current.role === role) throw new ConflictError(`User ${id} already has the role ${role}`);
    const updated = await client.query<UserRow>('UPDATE users SET role = $2, updated_at = now() WHERE id = $1 RETURNING *', [id, role]);
    await assertAdminRemains(client);
    await appendAudit(client, {
      actor: by,
      eventType: 'user.role_changed',
      subject: { type: 'user', id },
      payload: { from: current.role, to: role },
    });
    return toUser(updated.rows[0]!);
  });
}

/** Disabling ends all of the user's sessions at once. */
export async function setUserStatus(pool: Pool, id: string, status: UserStatus, by: Actor): Promise<User> {
  return withTransaction(pool, async (client) => {
    const current = await lockUser(client, id);
    if (current.status === status) throw new ConflictError(`User ${id} is already ${status}`);
    const updated = await client.query<UserRow>(
      'UPDATE users SET status = $2, failed_logins = 0, locked_until = NULL, updated_at = now() WHERE id = $1 RETURNING *',
      [id, status],
    );
    await assertAdminRemains(client);
    if (status === 'disabled') await client.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    await appendAudit(client, {
      actor: by,
      eventType: status === 'disabled' ? 'user.disabled' : 'user.enabled',
      subject: { type: 'user', id },
      payload: {},
    });
    return toUser(updated.rows[0]!);
  });
}

export interface SetPasswordInput {
  passwordHash: string;
  by: Actor;
  /** Keep this session (the one changing its own password); every other session of the user ends. */
  keepSessionHash?: string;
}

export async function setUserPassword(pool: Pool, id: string, input: SetPasswordInput): Promise<User> {
  return withTransaction(pool, async (client) => {
    await lockUser(client, id);
    const updated = await client.query<UserRow>(
      'UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL, updated_at = now() WHERE id = $1 RETURNING *',
      [id, input.passwordHash],
    );
    await client.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash IS DISTINCT FROM $2', [id, input.keepSessionHash ?? null]);
    await appendAudit(client, {
      actor: input.by,
      eventType: input.by.type === 'human' && input.by.id === id ? 'user.password_changed' : 'user.password_reset',
      subject: { type: 'user', id },
      payload: {},
    });
    return toUser(updated.rows[0]!);
  });
}

export interface ContactInput {
  /** null removes the address. */
  email: string | null;
  notifyByEmail: boolean;
  /** Optional Slack member ID (undefined keeps existing, null clears). */
  slackUserId?: string | null;
  /** Optional Microsoft Teams user ID (undefined keeps existing, null clears). */
  teamsUserId?: string | null;
  by: Actor;
}

/** Sets where a person is reached and whether they are asked by email; audited without the address itself. */
export async function setUserContact(pool: Pool, id: string, input: ContactInput): Promise<User> {
  return withTransaction(pool, async (client) => {
    const current = await lockUser(client, id);
    const nextSlack = input.slackUserId === undefined ? current.slack_user_id : input.slackUserId;
    const nextTeams = input.teamsUserId === undefined ? current.teams_user_id : input.teamsUserId;
    let row: UserRow | undefined;
    try {
      const updated = await client.query<UserRow>(
        'UPDATE users SET email = $2, notify_by_email = $3, slack_user_id = $4, teams_user_id = $5, updated_at = now() WHERE id = $1 RETURNING *',
        [id, input.email, input.notifyByEmail && input.email !== null, nextSlack, nextTeams],
      );
      row = updated.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        const constraint = (error as { constraint?: string }).constraint ?? '';
        if (constraint.includes('slack_user_id')) throw new ConflictError('Another user already has this Slack user ID');
        if (constraint.includes('teams_user_id')) throw new ConflictError('Another user already has this Teams user ID');
        throw new ConflictError('Another user already has this email address');
      }
      throw error;
    }
    const user = toUser(row!);
    await appendAudit(client, {
      actor: input.by,
      eventType: 'user.contact_changed',
      subject: { type: 'user', id },
      payload: {
        hasEmail: user.email !== null,
        notifyByEmail: user.notifyByEmail,
        hasSlackUserId: user.slackUserId !== null,
        hasTeamsUserId: user.teamsUserId !== null,
      },
    });
    return user;
  });
}

/** Active people who may approve and want to be asked by email. */
export async function listEmailApprovers(pool: Pool): Promise<User[]> {
  const result = await pool.query<UserRow>(
    `SELECT * FROM users
     WHERE status = 'active' AND role IN ('approver', 'admin') AND email IS NOT NULL AND notify_by_email
     ORDER BY id`,
  );
  return result.rows.map(toUser);
}

export async function findUserByEmail(pool: Pool, email: string): Promise<User | null> {
  const result = await pool.query<UserRow>('SELECT * FROM users WHERE lower(email) = lower($1)', [email]);
  const row = result.rows[0];
  return row ? toUser(row) : null;
}

export async function findUserBySlackId(pool: Pool, slackUserId: string): Promise<User | null> {
  const result = await pool.query<UserRow>('SELECT * FROM users WHERE slack_user_id = $1', [slackUserId]);
  const row = result.rows[0];
  return row ? toUser(row) : null;
}

export async function findUserByTeamsId(pool: Pool, teamsUserId: string): Promise<User | null> {
  const result = await pool.query<UserRow>('SELECT * FROM users WHERE lower(teams_user_id) = lower($1)', [teamsUserId]);
  const row = result.rows[0];
  return row ? toUser(row) : null;
}

/** Active admin count for solo-admin vs. multi-admin four-eyes governance checks. */
export async function countActiveAdmins(pool: Pool): Promise<number> {
  const result = await pool.query<{ count: string }>("SELECT count(*) AS count FROM users WHERE role = 'admin' AND status = 'active'");
  return Number(result.rows[0]?.count ?? 0);
}
