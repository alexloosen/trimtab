import { ConflictError, NotFoundError, TRIMTAB_AGENT_ID, undoneTypeOf, undoTypeOf, ValidationError, type Action, type Actor } from '@trimtab/core';
import { getAction, listActionsForCase, setCasePipelinePaused, type Pool } from '@trimtab/db';
import type { ActionService } from './action-service.ts';
import type { AgentService } from './agent-service.ts';

/** Where undoing an executed action stands. */
export type UndoState = 'possible' | 'in progress' | 'undone' | 'not possible';

export interface RollbackItem {
  action: Action;
  undo: { state: UndoState; reason: string | null; undoActionId: string | null };
}

const IN_PROGRESS = new Set(['proposed', 'queued', 'approved', 'executing']);

/**
 * Undoing actions (ADR 0017). An undo is an action of its own, \`<type>.undo\`, proposed by Trimtab's
 * agent for the person who asked, rated by the policy and carried out by the executor, so nothing is
 * undone outside the gateway. A rollback undoes a whole case, newest first.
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

  /** The case's executed actions, newest first, with whether each can be undone and how far that got. */
  async plan(caseId: string): Promise<RollbackItem[]> {
    const actions = await listActionsForCase(this.#pool, caseId);
    const undos = actions.filter((action) => undoneTypeOf(action.type) !== null);
    return actions
      .filter((action) => action.status === 'executed' && undoneTypeOf(action.type) === null)
      .reverse()
      .map((action) => ({ action, undo: this.#state(action, undos) }));
  }

  /** Proposes undoing one executed action; the policy rates it like any other action. */
  async undo(actionId: string, reason: string, by: Actor): Promise<Action> {
    const why = reason.trim();
    if (why === '') throw new ValidationError('Say why it should be undone');
    const original = await getAction(this.#pool, actionId);
    const undos = (await listActionsForCase(this.#pool, original.caseId)).filter((action) => undoneTypeOf(action.type) !== null);
    const { state, reason: refusal } = this.#state(original, undos);
    if (state === 'not possible') throw new ValidationError(refusal ?? 'This action cannot be undone');
    if (state !== 'possible') throw new ConflictError(`This ${original.type} is ${state} already`);
    await this.#ensureTrimtabAgent();
    return this.#actions.propose({
      caseId: original.caseId,
      agentId: TRIMTAB_AGENT_ID,
      type: undoTypeOf(original.type),
      target: { actionId: original.id },
      payload: {},
      reason: why,
      requestedBy: by,
    });
  }

  /**
   * Rolls a case back: pauses its pipeline, so no agent builds on what is being undone, and proposes
   * an undo for every executed action that has one, newest first. Returns the plan afterwards, which
   * also names what can't be undone.
   */
  async rollback(caseId: string, reason: string, by: Actor): Promise<RollbackItem[]> {
    const why = reason.trim();
    if (why === '') throw new ValidationError('Say why the case is rolled back');
    await setCasePipelinePaused(this.#pool, caseId, true, by);
    for (const item of await this.plan(caseId)) {
      if (item.undo.state === 'possible') await this.undo(item.action.id, `Rollback of the case: ${why}`, by);
    }
    return this.plan(caseId);
  }

  #state(action: Action, undos: Action[]): RollbackItem['undo'] {
    if (action.status !== 'executed') return { state: 'not possible', reason: `It is ${action.status}, not executed`, undoActionId: null };
    if (undoneTypeOf(action.type) !== null) return { state: 'not possible', reason: 'Undoing is not undone in turn', undoActionId: null };
    const latest = undos.filter((undo) => undo.target.actionId === action.id).at(-1);
    if (latest?.status === 'executed') return { state: 'undone', reason: null, undoActionId: latest.id };
    if (latest && IN_PROGRESS.has(latest.status)) return { state: 'in progress', reason: null, undoActionId: latest.id };
    if (!this.#actions.catalog.canUndo(action.type)) {
      return { state: 'not possible', reason: `Trimtab can't undo a ${action.type}`, undoActionId: null };
    }
    // A rejected or failed undo can be tried again.
    return { state: 'possible', reason: latest ? `An earlier undo was ${latest.status}` : null, undoActionId: null };
  }

  /** Trimtab's own agent is registered the first time it is needed, with an audit entry like any agent. */
  async #ensureTrimtabAgent(): Promise<void> {
    try {
      await this.#agents.get(TRIMTAB_AGENT_ID);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      // Its token is never shown: nobody authenticates as Trimtab.
      await this.#agents
        .register(TRIMTAB_AGENT_ID, 'Trimtab itself: undoes actions when a person asks for it.', { type: 'system', id: 'trimtab' })
        .catch((race: unknown) => {
          if (!(race instanceof ConflictError)) throw race;
        });
    }
  }
}
