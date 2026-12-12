import { isActorId, ROLES, ValidationError, type Actor, type Role, type User } from '@trimtab/core';
import { createUser, getUser, listUsers, setUserContact, setUserPassword, setUserRole, setUserStatus, type Pool } from '@trimtab/db';
import { hashPassword, MIN_PASSWORD_LENGTH, newPassword } from './secrets.ts';

/** A user together with a password that is shown once and never stored in clear. */
export interface UserWithPassword {
  user: User;
  password: string;
}

export function assertPasswordAcceptable(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(`A password needs at least ${MIN_PASSWORD_LENGTH} characters`);
  }
}

/** Managing human accounts. Changes that would leave no active admin are refused by the store. */
export class UserService {
  readonly #pool: Pool;

  readonly #consoleOnly: boolean;

  constructor(pool: Pool, consoleOnly = false) {
    this.#consoleOnly = consoleOnly;
    this.#pool = pool;
  }

  /** Without a password, a random one is generated and returned once. */
  async create(id: string, displayName: string, role: Role, by: Actor, password = newPassword()): Promise<UserWithPassword> {
    if (!isActorId(id)) throw new ValidationError(`"${id}" is not a valid user id: use lower case letters, digits, ".", "_" or "-"`);
    if (!ROLES.includes(role)) throw new ValidationError(`Unknown role "${role}"; use one of ${ROLES.join(', ')}`);
    if (displayName.trim() === '') throw new ValidationError('A display name is required');
    assertPasswordAcceptable(password);
    const user = await createUser(this.#pool, { id, displayName: displayName.trim(), role, passwordHash: await hashPassword(password), by });
    return { user, password };
  }

  get(id: string): Promise<User> {
    return getUser(this.#pool, id);
  }

  list(): Promise<User[]> {
    return listUsers(this.#pool);
  }

  changeRole(id: string, role: Role, by: Actor): Promise<User> {
    if (!ROLES.includes(role)) throw new ValidationError(`Unknown role "${role}"; use one of ${ROLES.join(', ')}`);
    return setUserRole(this.#pool, id, role, by);
  }

  /** Ends all of the user's sessions at once. */
  disable(id: string, by: Actor): Promise<User> {
    return setUserStatus(this.#pool, id, 'disabled', by);
  }

  enable(id: string, by: Actor): Promise<User> {
    return setUserStatus(this.#pool, id, 'active', by);
  }

  /** Sets where a person is reached and whether they are asked by email or chat to decide (ADR 0011, Phase 9.2). */
  setContact(
    id: string,
    contact: { email: string | null; notifyByEmail: boolean; slackUserId?: string | null; teamsUserId?: string | null },
    by: Actor,
  ): Promise<User> {
    if (this.#consoleOnly && (contact.slackUserId || contact.teamsUserId)) {
      throw new ValidationError('External approval identities are disabled. Use console decisions.');
    }
    const email = contact.email?.trim().toLowerCase() || null;
    if (email !== null && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ValidationError(`"${email}" is not an email address`);
    const slackUserId =
      contact.slackUserId === undefined ? undefined : contact.slackUserId?.trim() || null;
    if (slackUserId !== undefined && slackUserId !== null && !/^[A-Za-z0-9._-]{2,64}$/.test(slackUserId)) {
      throw new ValidationError(`"${slackUserId}" is not a valid Slack user ID`);
    }
    const teamsUserId =
      contact.teamsUserId === undefined ? undefined : contact.teamsUserId?.trim() || null;
    if (teamsUserId !== undefined && teamsUserId !== null && teamsUserId.length > 200) {
      throw new ValidationError('Teams user ID is too long');
    }
    return setUserContact(this.#pool, id, {
      email,
      notifyByEmail: contact.notifyByEmail,
      slackUserId,
      teamsUserId,
      by,
    });
  }

  /** An admin sets a new random password; all of the user's sessions end. */
  async resetPassword(id: string, by: Actor): Promise<UserWithPassword> {
    const password = newPassword();
    const user = await setUserPassword(this.#pool, id, { passwordHash: await hashPassword(password), by });
    return { user, password };
  }
}
