import { timingSafeEqual } from 'node:crypto';
import { AuthenticationError, ConflictError, isActorId, ValidationError, type Actor } from '@trimtab/core';
import { createUser, hasUsers, type Pool } from '@trimtab/db';
import type { AuthService, Session } from './auth-service.ts';
import { hashPassword, hashToken, newToken } from './secrets.ts';
import { assertPasswordAcceptable } from './user-service.ts';

/** Who the audit log names for the first admin: whoever held the setup code the server wrote out. */
export const SETUP: Actor = { type: 'system', id: 'setup' };

export interface FirstAdminCommand {
  setupCode: string;
  id: string;
  displayName: string;
  password: string;
}

/**
 * Creating the first admin of a fresh installation in the console (ADR 0030). Nobody can log in
 * yet, so the person proves they run the server: the server writes a one-time setup code to a file
 * only it can read, and the code is asked for here. Once a user exists, this is closed for good.
 */
export class FirstAdminService {
  readonly #pool: Pool;
  readonly #auth: AuthService;
  /** The hash of the code issued at startup; null until one is issued, and again once it is used. */
  #codeHash: string | null = null;
  #onUsed: () => void = () => undefined;

  constructor(pool: Pool, auth: AuthService) {
    this.#pool = pool;
    this.#auth = auth;
  }

  /** Whether the tenant still needs its first admin. */
  async needed(): Promise<boolean> {
    return !(await hasUsers(this.#pool));
  }

  /**
   * Issues a new setup code, replacing any earlier one. `onUsed` runs once the first admin exists,
   * e.g. to delete the file the code was written to.
   */
  issueCode(onUsed: () => void = () => undefined): string {
    const code = newToken('tsc_');
    this.#codeHash = hashToken(code);
    this.#onUsed = onUsed;
    return code;
  }

  /** Creates the first admin and logs them in. */
  async create(command: FirstAdminCommand): Promise<Session> {
    if (!this.#codeMatches(command.setupCode)) throw new AuthenticationError('The setup code is not valid; the server writes a new one when it starts');
    const id = command.id.trim().toLowerCase();
    if (!isActorId(id)) throw new ValidationError(`"${id}" is not a valid user id: use lower case letters, digits, ".", "_" or "-"`);
    if (command.displayName.trim() === '') throw new ValidationError('A display name is required');
    assertPasswordAcceptable(command.password);
    try {
      await createUser(this.#pool, {
        id,
        displayName: command.displayName.trim(),
        role: 'admin',
        passwordHash: await hashPassword(command.password),
        by: SETUP,
        onlyIfFirst: true,
      });
    } catch (error) {
      if (error instanceof ConflictError) this.#close();
      throw error;
    }
    this.#close();
    return this.#auth.login(id, command.password);
  }

  #codeMatches(code: string): boolean {
    if (this.#codeHash === null) return false;
    const given = Buffer.from(hashToken(code.trim()), 'hex');
    return timingSafeEqual(given, Buffer.from(this.#codeHash, 'hex'));
  }

  #close(): void {
    if (this.#codeHash === null) return;
    this.#codeHash = null;
    this.#onUsed();
  }
}
