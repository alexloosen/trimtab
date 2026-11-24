import type { Action, Actor } from '@trimtab/core';
import type { ConnectorCatalog } from '@trimtab/connectors';
import {
  countRecentProposals,
  decideAction,
  getAction,
  listActions,
  proposeAction,
  type ActionQuery,
  type Pool,
  type ProposeActionInput,
} from '@trimtab/db';
import { evaluate, type Policy } from '@trimtab/policy';

export type ProposeActionCommand = ProposeActionInput;

export interface DecideActionCommand {
  approve: boolean;
  by: Actor;
  comment?: string | null;
}

/**
 * Use cases around actions. Every way an action can enter the system (REST, MCP, CLI, demo)
 * goes through propose(), so the catalog and the policy apply the same way everywhere.
 */
export class ActionService {
  readonly #pool: Pool;
  readonly #policy: Policy;
  readonly #catalog: ConnectorCatalog;
  readonly #onApproved: () => void;

  /** `onApproved` runs after an action becomes approved, by the policy or a human (it kicks the executor). */
  constructor(pool: Pool, policy: Policy, catalog: ConnectorCatalog, onApproved: () => void = () => {}) {
    this.#pool = pool;
    this.#policy = policy;
    this.#catalog = catalog;
    this.#onApproved = onApproved;
  }

  get policy(): Policy {
    return this.#policy;
  }

  get catalog(): ConnectorCatalog {
    return this.#catalog;
  }

  /**
   * Checks the proposal against the catalog (ValidationError if no connector handles it in this
   * shape), then records it with the policy's decision: rule, the agent's capabilities and budgets.
   *
   * Budgets are a soft limit: usage is counted before the proposal's transaction, so proposals
   * arriving at the same moment can exceed a budget by a few. Hard limits are phase 3's circuit breaker.
   */
  async propose(command: ProposeActionCommand): Promise<Action> {
    this.#catalog.validate(command);
    const usage = this.#policy.budgets.length > 0 ? await countRecentProposals(this.#pool, command.agentId) : undefined;
    const action = await proposeAction(this.#pool, command, evaluate(this.#policy, command, usage));
    if (action.status === 'approved') this.#onApproved();
    return action;
  }

  /** A human approves or rejects a queued action. Throws ConflictError if it isn't queued. */
  async decide(id: string, command: DecideActionCommand): Promise<Action> {
    const comment = command.comment?.trim() || null;
    const action = await decideAction(this.#pool, id, { approve: command.approve, by: command.by, comment });
    if (action.status === 'approved') this.#onApproved();
    return action;
  }

  get(id: string): Promise<Action> {
    return getAction(this.#pool, id);
  }

  /** Oldest first. */
  list(query: ActionQuery = {}): Promise<Action[]> {
    return listActions(this.#pool, query);
  }
}
