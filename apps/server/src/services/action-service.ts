import type { Action, Actor } from '@trimtab/core';
import { decideAction, getAction, listActions, proposeAction, type ActionQuery, type Pool, type ProposeActionInput } from '@trimtab/db';
import { evaluate, type Policy } from '@trimtab/policy';

export type ProposeActionCommand = ProposeActionInput;

export interface DecideActionCommand {
  approve: boolean;
  by: Actor;
  comment?: string | null;
}

/**
 * Use cases around actions. Every way an action can enter the system (REST, MCP, CLI, demo)
 * goes through propose(), so the policy is applied the same way everywhere.
 */
export class ActionService {
  readonly #pool: Pool;
  readonly #policy: Policy;

  constructor(pool: Pool, policy: Policy) {
    this.#pool = pool;
    this.#policy = policy;
  }

  get policy(): Policy {
    return this.#policy;
  }

  /** Records the proposal and the policy's decision on it. Nothing is executed. */
  propose(command: ProposeActionCommand): Promise<Action> {
    return proposeAction(this.#pool, command, evaluate(this.#policy, command));
  }

  /** A human approves or rejects a queued action. Throws ConflictError if it isn't queued. */
  decide(id: string, command: DecideActionCommand): Promise<Action> {
    const comment = command.comment?.trim() || null;
    return decideAction(this.#pool, id, { approve: command.approve, by: command.by, comment });
  }

  get(id: string): Promise<Action> {
    return getAction(this.#pool, id);
  }

  /** Oldest first. */
  list(query: ActionQuery = {}): Promise<Action[]> {
    return listActions(this.#pool, query);
  }
}
