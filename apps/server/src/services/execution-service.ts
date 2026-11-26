import { caseReference, EXECUTOR, undoneTypeOf, type Action, type OutboxEntry } from '@trimtab/core';
import type { Connector, ConnectorCatalog, ConnectorResult, ExecutionContext, OpenedPullRequest } from '@trimtab/connectors';
import {
  claimNextAction,
  completeAction,
  failAction,
  getAction,
  getCase,
  listMessages,
  listOutbox,
  recordOutboxEntry,
  recordOutgoingMessage,
  trackPullRequest,
  type Pool,
} from '@trimtab/db';

export interface ExecutionOptions {
  /** How often to look for approved actions, on top of being kicked after every approval. */
  pollMs: number;
  /** An execution that started this long ago without finishing is assumed crashed and retried. */
  staleAfterSeconds: number;
  /** Where to report unexpected errors of the background loop. */
  onError: (error: unknown) => void;
}

export const DEFAULT_EXECUTION_OPTIONS: ExecutionOptions = {
  pollMs: 2000,
  staleAfterSeconds: 300,
  onError: (error) => console.error('Executor error:', error),
};

/**
 * Carries out approved actions through their connectors (ADR 0006): approved → executing →
 * executed | failed, each step audited. Execution is at-least-once; connectors are idempotent.
 */
/** What other services hear about from execution. */
export interface ExecutionHooks {
  /** An action opened a pull request that is new to Trimtab, e.g. to tell people it waits for review. */
  pullRequestTracked?: (action: Action, pullRequest: OpenedPullRequest) => void;
}

export class ExecutionService {
  readonly #pool: Pool;
  readonly #catalog: ConnectorCatalog;
  readonly #options: ExecutionOptions;
  readonly #hooks: ExecutionHooks;
  #timer: ReturnType<typeof setInterval> | undefined;
  #draining: Promise<void> | undefined;
  #kickedWhileDraining = false;

  constructor(pool: Pool, catalog: ConnectorCatalog, options: ExecutionOptions = DEFAULT_EXECUTION_OPTIONS, hooks: ExecutionHooks = {}) {
    this.#pool = pool;
    this.#catalog = catalog;
    this.#options = options;
    this.#hooks = hooks;
  }

  /** Executes the next due action, if any. Returns it in its final state. */
  async runOnce(): Promise<Action | null> {
    const action = await claimNextAction(this.#pool, this.#options.staleAfterSeconds);
    if (!action) return null;
    try {
      const connector = this.#catalog.connectorFor(action.type);
      const context = await this.#contextFor(action, connector.id);
      const result = undoneTypeOf(action.type) === null ? await connector.execute(action, context) : await this.#compensate(connector, action, context);
      return await completeAction(this.#pool, action.id, result);
    } catch (error) {
      return failAction(this.#pool, action.id, error instanceof Error ? error.message : String(error));
    }
  }

  /** Carries out an undo action (ADR 0017): the connector undoes the original from what it recorded. */
  async #compensate(connector: Connector, undo: Action, context: ExecutionContext): Promise<ConnectorResult> {
    if (!connector.compensate) throw new Error(`${connector.id} can't undo ${undo.type}`);
    return connector.compensate(await getAction(this.#pool, String(undo.target.actionId)), context, undo);
  }

  /** What a connector may use: the case, its conversation, and places to record what it did. */
  async #contextFor(action: Action, connectorId: string): Promise<ExecutionContext> {
    const pool = this.#pool;
    const caseOfAction = await getCase(pool, action.caseId);
    return {
      case: {
        id: caseOfAction.id,
        reference: caseReference(caseOfAction.number),
        messages: () => listMessages(pool, caseOfAction.id),
      },
      recordInOutbox: (summary) => recordOutboxEntry(pool, action, connectorId, summary),
      recordSentMessage: (message) => recordOutgoingMessage(pool, caseOfAction.id, message, EXECUTOR),
      recordPullRequest: async (pullRequest) => {
        if (await trackPullRequest(pool, caseOfAction.id, action.id, pullRequest, EXECUTOR)) this.#hooks.pullRequestTracked?.(action, pullRequest);
      },
    };
  }

  /** Executes due actions until none is left. Returns how many it executed. */
  async drain(): Promise<number> {
    let count = 0;
    while (await this.runOnce()) count += 1;
    return count;
  }

  /** Starts the background loop: a poll every `pollMs`, plus a run whenever kick() is called. */
  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.kick(), this.#options.pollMs);
    this.kick();
  }

  /** Asks the background loop to run now. Does nothing unless start() was called. */
  kick(): void {
    if (!this.#timer) return;
    if (this.#draining) {
      this.#kickedWhileDraining = true;
      return;
    }
    this.#draining = (async () => {
      try {
        do {
          this.#kickedWhileDraining = false;
          await this.drain();
        } while (this.#kickedWhileDraining);
      } catch (error) {
        this.#options.onError(error);
      } finally {
        this.#draining = undefined;
      }
    })();
  }

  /** Stops the loop and waits for a run in progress to finish. */
  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#draining;
  }

  /** What the simulated outbox connector has done, newest first. */
  outbox(): Promise<OutboxEntry[]> {
    return listOutbox(this.#pool);
  }
}
