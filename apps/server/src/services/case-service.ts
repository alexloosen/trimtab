import type { Action, Actor, Case, CaseSummary } from '@trimtab/core';
import { getCase, listActionsForCase, listCases, openCase, type Pool } from '@trimtab/db';

export interface OpenCaseCommand {
  title: string;
  source?: string | null;
  openedBy: Actor;
}

/** Use cases around cases: the customer requests that actions and decisions belong to. */
export class CaseService {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  open(command: OpenCaseCommand): Promise<Case> {
    return openCase(this.#pool, command);
  }

  get(id: string): Promise<Case> {
    return getCase(this.#pool, id);
  }

  /** Most recently active first, with action counts. */
  list(): Promise<CaseSummary[]> {
    return listCases(this.#pool);
  }

  /** Throws NotFoundError for an unknown case instead of returning an empty list. */
  async actionsOf(id: string): Promise<Action[]> {
    await getCase(this.#pool, id);
    return listActionsForCase(this.#pool, id);
  }
}
