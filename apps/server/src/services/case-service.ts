import type { Action, Actor, Case, CaseSummary } from '@trimtab/core';
import { getCase, listActionsForCase, listCases, openCase, type OpenedCase, type Pool } from '@trimtab/db';

export interface OpenCaseCommand {
  title: string;
  source?: string | null;
  /** Finds the case again: a second call with the same reference returns the first call's case. */
  externalRef?: string | null;
  url?: string | null;
  openedBy: Actor;
}

/** Use cases around cases: the customer requests that actions and decisions belong to. */
export class CaseService {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** Opens a case, or returns the one with the same external reference (`created: false`). */
  open(command: OpenCaseCommand): Promise<OpenedCase> {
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
