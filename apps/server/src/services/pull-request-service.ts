import type { Actor, PullRequest, PullRequestEvent, PullRequestWithEvents } from '@trimtab/core';
import {
  getCase,
  listOpenPullRequests,
  listPullRequestsOfCase,
  recordPullRequestEvents,
  type ObservedPullRequestEvent,
  type Pool,
} from '@trimtab/db';

/** Who the audit log records for what happens on GitHub. */
export const GITHUB_INGRESS: Actor = { type: 'system', id: 'github' };

/** The pull requests of cases and what happened to them (ADR 0013). */
export class PullRequestService {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** Throws NotFoundError for an unknown case. */
  async ofCase(caseId: string): Promise<PullRequestWithEvents[]> {
    await getCase(this.#pool, caseId);
    return listPullRequestsOfCase(this.#pool, caseId);
  }

  /** The pull requests still worth watching. */
  open(): Promise<PullRequest[]> {
    return listOpenPullRequests(this.#pool);
  }

  /** Files what the watcher saw; returns only what was new. */
  record(pull: PullRequest, events: readonly ObservedPullRequestEvent[]): Promise<PullRequestEvent[]> {
    return recordPullRequestEvents(this.#pool, pull, events, GITHUB_INGRESS);
  }
}
