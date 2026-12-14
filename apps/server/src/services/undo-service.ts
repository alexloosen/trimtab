import { ConflictError, TRIMTAB_AGENT_ID, undoneTypeOf, undoTypeOf, ValidationError, type Action, type Actor, type JsonObject } from '@trimtab/core';
import { getAction, listActionsForCase, setCasePipelinePaused, type Pool } from '@trimtab/db';
import { POLICY_CHANGE_UNDO_TYPE } from '@trimtab/policy';
import type { ActionService } from './action-service.ts';
import type { AgentService } from './agent-service.ts';

/** Where undoing an executed action stands. A read changed nothing, so there is nothing to undo. */
export type UndoState = 'possible' | 'in progress' | 'undone' | 'not possible' | 'nothing to undo';

export interface RollbackItem {
  action: Action;
  undo: {
    state: UndoState;
    reason: string | null;
    undoActionId: string | null;
    /** What undoing does, e.g. "Deletes the comment"; null if it can't be undone. */
    how: string | null;
    /** Whether undoing puts things back as they were, or answers with a counter-action (ADR 0027). */
    restores: boolean | null;
    /** What a person may add when undoing it, e.g. `body` for the text of a retraction. */
    accepts: string[];
  };
}

export interface RollbackOptions {
  /** Roll back to before this action: it and every action executed after it. The whole case if absent. */
  from?: string;
  /** Added to every undo that accepts it, e.g. `{ body }` for retractions of sent mail. */
  payload?: JsonObject;
}

const IN_PROGRESS = new Set(['proposed', 'queued', 'approved', 'executing']);

/** When an action took effect; executed actions always have an execution, the fallback only satisfies the types. */
function executedAt(action: Action): string {
  return action.execution?.finishedAt ?? action.updatedAt;
}

/**
 * Undoing actions (ADRs 0017, 0027). An undo is an action of its own, `<type>.undo`, proposed by
 * Trimtab's agent for the person who asked, rated by the policy and carried out by the executor, so
 * nothing is undone outside the gateway. A rollback undoes a case, or the case from one step on,
 * newest first.
 */
export class UndoService {
  readonly #pool: Pool;
  readonly #actions: ActionService;
  readonly #agents: AgentService;

  constructor(pool: Pool, actions: ActionService, agents: AgentService) {
    this.#pool = pool;
    this.#actions = actions;
    this.#agents = agents;
  }

  /** The case's executed actions, newest first, with whether and how each can be undone and how far that got. */
  async plan(caseId: string): Promise<RollbackItem[]> {
    const actions = await listActionsForCase(this.#pool, caseId);
    const undos = actions.filter((action) => undoneTypeOf(action.type) !== null);
    // Newest effect first; actions that took effect in the same millisecond, newest proposal first.
    const executed = actions
      .filter((action) => action.status === 'executed' && undoneTypeOf(action.type) === null)
      .map((action, index) => ({ action, index }))
      .sort((a, b) => executedAt(b.action).localeCompare(executedAt(a.action)) || b.index - a.index)
      .map(({ action }) => action);
    const items: RollbackItem[] = [];
    for (const action of executed) items.push({ action, undo: await this.#state(action, undos) });
    return items;
  }

  /** Proposes undoing one executed action; the policy rates it like any other action. */
  async undo(actionId: string, reason: string, by: Actor, payload: JsonObject = {}): Promise<Action> {
    const why = reason.trim();
    if (why === '') throw new ValidationError('Say why it should be undone');
    const original = await getAction(this.#pool, actionId);
    const undos = (await listActionsForCase(this.#pool, original.caseId)).filter((action) => undoneTypeOf(action.type) !== null);
    const { state, reason: refusal, accepts } = await this.#state(original, undos);
    if (state === 'not possible' || state === 'nothing to undo') throw new ValidationError(refusal ?? 'This action cannot be undone');
    if (state !== 'possible') throw new ConflictError(refusal ?? `This ${original.type} is ${state} already`);
    const unknown = Object.keys(payload).filter((field) => !accepts.includes(field));
    if (unknown.length > 0) throw new ValidationError(`Undoing a ${original.type} takes no ${unknown.join(', ')}`);
    await this.#agents.ensureTrimtab();
    return this.#actions.propose({
      caseId: original.caseId,
      agentId: TRIMTAB_AGENT_ID,
      type: undoTypeOf(original.type),
      target: { actionId: original.id },
      payload,
      reason: why,
      requestedBy: by,
    });
  }

  /**
   * Rolls a case back, or the case from one action on: pauses its pipeline, so no agent builds on
   * what is being undone, and proposes an undo for every executed action in reach that has one,
   * newest first. Returns the plan afterwards, which also names what can't be undone.
   */
  async rollback(caseId: string, reason: string, by: Actor, options: RollbackOptions = {}): Promise<RollbackItem[]> {
    const why = reason.trim();
    if (why === '') throw new ValidationError('Say why the case is rolled back');
    const plan = await this.plan(caseId);
    const from = options.from === undefined ? plan.length : plan.findIndex((item) => item.action.id === options.from) + 1;
    if (from === 0) throw new ValidationError('That action is not an executed action of this case');
    await setCasePipelinePaused(this.#pool, caseId, true, by);
    const scope = options.from === undefined ? 'Rollback of the case' : `Rollback of the case to before ${plan[from - 1]?.action.type}`;
    for (const item of plan.slice(0, from)) {
      if (item.undo.state !== 'possible') continue;
      const payload = Object.fromEntries(Object.entries(options.payload ?? {}).filter(([field]) => item.undo.accepts.includes(field)));
      await this.undo(item.action.id, `${scope}: ${why}`, by, payload);
    }
    return this.plan(caseId);
  }

  async #state(action: Action, undos: Action[]): Promise<RollbackItem['undo']> {
    const { catalog } = this.#actions;
    const method = catalog.undoMethod(action.type);
    const accepts = Object.keys((catalog.specs().find((spec) => spec.type === undoTypeOf(action.type))?.payload.properties as object | undefined) ?? {});
    const base = { how: method?.how ?? null, restores: method?.restores ?? null, accepts };
    const refuse = (state: UndoState, reason: string) => ({ ...base, state, reason, undoActionId: null });
    if (action.status !== 'executed') return refuse('not possible', `It is ${action.status}, not executed`);
    if (undoneTypeOf(action.type) !== null) return refuse('not possible', 'Undoing is not undone in turn');
    if (catalog.isReadOnly(action.type)) return refuse('nothing to undo', 'A read changes nothing');
    const latest = undos.filter((undo) => undo.target.actionId === action.id).at(-1);
    if (latest?.execution?.reconciliation === 'required') {
      return { ...base, state: 'in progress', reason: 'Check the outcome of the previous undo first', undoActionId: latest.id };
    }
    if (latest && (latest.status === 'executed' || latest.execution?.reconciliation === 'observed')) {
      return { ...base, state: 'undone', reason: null, undoActionId: latest.id };
    }
    if (latest && IN_PROGRESS.has(latest.status)) return { ...base, state: 'in progress', reason: null, undoActionId: latest.id };
    if (!method) return refuse('not possible', `Trimtab can't undo a ${action.type}`);
    if (undoTypeOf(action.type) === POLICY_CHANGE_UNDO_TYPE && !(await this.#guardsPolicyUndo())) {
      // A policy written before undoing policy changes existed would let this one through as an ordinary undo.
      return refuse('not possible', `The active policy must rate ${POLICY_CHANGE_UNDO_TYPE} T3 and wait for a person; add that rule first`);
    }
    // A rejected or failed undo can be tried again.
    return { ...base, state: 'possible', reason: latest ? `An earlier undo was ${latest.status}` : null, undoActionId: null };
  }

  async #guardsPolicyUndo(): Promise<boolean> {
    const rating = await this.#actions.rating(POLICY_CHANGE_UNDO_TYPE, TRIMTAB_AGENT_ID);
    return rating.tier === 'T3' && rating.decision !== 'allow';
  }
}
