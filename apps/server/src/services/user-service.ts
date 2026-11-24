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

  constructor(pool: Pool) {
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

  /** Sets where a person is reached and whether they are asked by email to decide (ADR 0011). */
  setContact(id: string, contact: { email: string | null; notifyByEmail: boolean }, by: Actor): Promise<User> {
    const email = contact.email?.trim().toLowerCase() || null;
    if (email !== null && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ValidationError(`"${email}" is not an email address`);
    return setUserContact(this.#pool, id, { email, notifyByEmail: contact.notifyByEmail, by });
  }

  /** An admin sets a new random password; all of the user's sessions end. */
  async resetPassword(id: string, by: Actor): Promise<UserWithPassword> {
    const password = newPassword();
    const user = await setUserPassword(this.#pool, id, { passwordHash: await hashPassword(password), by });
    return { user, password };
  }
}
