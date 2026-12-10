import type { Action, Actor, Case, CaseArtifact, CaseSummary, CockpitOverview } from '@trimtab/core';
import {
  deleteCase,
  getCase,
  listActionsForCase,
  listCaseArtifacts,
  listCases,
  openCase,
  readCockpitOverview,
  restartCase,
  updateCaseLink,
  type DeleteCaseResult,
  type OpenedCase,
  type Pool,
  type RestartCaseResult,
} from '@trimtab/db';

export interface OpenCaseCommand {
  title: string;
  source?: string | null;
  /** Finds the case again: a second call with the same reference returns the first call's case. */
  externalRef?: string | null;
  url?: string | null;
  /** Optional initial task brief or issue body stored as the case's opening message. */
  description?: string | null;
  authorName?: string | null;
  briefMessageId?: string | null;
  briefSentAt?: Date | null;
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

  /** Operational overview for the Cockpit home view. */
  cockpit(dailyBudgetUsd: number | null): Promise<CockpitOverview> {
    return readCockpitOverview(this.#pool, dailyBudgetUsd);
  }

  /** Resets a case's workflow state for an admin restart, keeping its brief and audit trail. */
  restart(id: string, by: Actor, options: { clearQueued?: boolean } = {}): Promise<RestartCaseResult> {
    return restartCase(this.#pool, id, by, options);
  }

  /** Deletes a case and its operational rows while leaving the append-only audit log intact. */
  delete(id: string, by: Actor): Promise<DeleteCaseResult> {
    return deleteCase(this.#pool, id, by);
  }

  /** Structured external ticket and Git artifacts linked to a case. */
  artifacts(id: string): Promise<CaseArtifact[]> {
    return listCaseArtifacts(this.#pool, id);
  }

  /** Attaches or updates a case's external ticket reference / URL (e.g. ClickUp or GitHub issue). */
  updateLink(id: string, input: { externalRef?: string | null; url?: string | null }, by: Actor): Promise<Case> {
    return updateCaseLink(this.#pool, id, input, by);
  }
}
