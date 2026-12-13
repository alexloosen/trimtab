import { assertTransition, ConflictError, EXECUTOR, NotFoundError, type Action, type JsonObject, type OutboxEntry } from '@trimtab/core';
import { workflowReceipt } from './workflow-store.ts';
import { toAction, type ActionRow } from './action-row.ts';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

/**
 * Retry only a known simulation going back to the same idempotent outbox.
 * A remote may have committed even if the worker never saved its response.
 * SKIP LOCKED lets several executors run side by side without claiming the same action.
 */
export async function claimNextAction(pool: Pool, staleAfterSeconds: number, heldTypes: readonly string[] = [], simulated: readonly string[] = []): Promise<{ action: Action; reconcile: boolean } | null> {
  return withTransaction(pool, async (client) => {
    const candidate = await client.query<ActionRow>(
      // Kill switches (ADR 0014): nothing runs while Trimtab is halted, and a paused agent's actions wait.
      `SELECT * FROM actions
       WHERE (status = 'approved'
              OR (status = 'executing' AND execution_started_at < now() - make_interval(secs => $1)))
         AND NOT (type = ANY($2::text[]))
         AND agent_id IN (SELECT id FROM agents WHERE status = 'active')
         AND NOT EXISTS (SELECT 1 FROM switches WHERE name = 'halt' AND engaged)
       ORDER BY updated_at, id
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      [staleAfterSeconds, heldTypes],
    );
    const row = candidate.rows[0];
    if (!row) return null;
    const retry = row.status === 'executing';
    if (retry && (row.execution_mode !== 'simulated' || !simulated.includes(row.type))) {
      await client.query('UPDATE actions SET execution_started_at=now() WHERE id=$1', [row.id]);
      await appendAudit(client, {
        actor: EXECUTOR, eventType: 'action.reconciling', subject: { type: 'action', id: row.id },
        caseId: row.case_id, payload: { effectId: row.id, attempt: row.execution_attempts },
      });
      return { action: toAction(row), reconcile: true };
    }
    if (!retry) assertTransition(row.status, 'executing');

    const updated = await client.query<ActionRow>(
      `UPDATE actions
       SET status = 'executing', execution_started_at = now(), execution_mode = $2, execution_attempts = execution_attempts + 1, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [row.id, simulated.includes(row.type) ? 'simulated' : 'pending'],
    );
    const action = toAction(updated.rows[0]!);
    await appendAudit(client, {
      actor: EXECUTOR,
      eventType: 'action.executing',
      subject: { type: 'action', id: action.id },
      caseId: action.caseId,
      payload: { effectId: action.id, attempt: action.execution?.attempts ?? 1, retry },
    });
    return { action, reconcile: false };
  });
}

async function lockExecuting(client: PoolClient, id: string): Promise<ActionRow> {
  const result = await client.query<ActionRow>('SELECT * FROM actions WHERE id = $1 FOR UPDATE', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Action', id);
  if (row.status !== 'executing') throw new ConflictError(`Action ${id} is ${row.status}, not executing`);
  return row;
}

/** Records the connector's result and moves the action to executed. */
export async function completeAction(pool: Pool, id: string, result: JsonObject, mode: 'real' | 'internal' | 'simulated'): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const row = await lockExecuting(client, id);
    return recordSuccess(client, row, result, mode);
  });
}

/** Lock the action against the executor's receipt before classifying a missing response. */
export function settleWorkflowWrite(pool: Pool, id: string): Promise<Action> {
  return withTransaction(pool, async client => {
    const row = await lockExecuting(client, id);
    if (row.type !== 'workflow.write') throw new ConflictError('Expected a guided workflow write');
    return await workflowReceipt(client, id)
      ? recordSuccess(client, row, { actionId: id, summary: 'Test ledger entry recorded' }, 'real')
      : recordFailure(client, row, 'No confirmed test receipt. Reconcile this attempt before requesting a new revision.');
  });
}

async function recordSuccess(client: PoolClient, row: ActionRow, result: JsonObject, mode: 'real' | 'internal' | 'simulated') {
  const id = row.id;
  assertTransition(row.status, 'executed');
  const updated = await client.query<ActionRow>(
    `UPDATE actions
     SET status = 'executed', execution_finished_at = now(), execution_result = $2, execution_mode = $3, execution_error = NULL, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [id, JSON.stringify(result), mode],
  );
  const action = toAction(updated.rows[0]!);
  await appendAudit(client, {
    actor: EXECUTOR,
    eventType: 'action.executed',
    subject: { type: 'action', id },
    caseId: action.caseId,
    payload: { result, mode },
  });
  return action;
}

/** Records why execution failed and moves the action to failed. */
export async function failAction(pool: Pool, id: string, error: string): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const row = await lockExecuting(client, id);
    return recordFailure(client, row, error);
  });
}

async function recordFailure(client: PoolClient, row: ActionRow, error: string): Promise<Action> {
  const id = row.id;
  assertTransition(row.status, 'failed');
  const updated = await client.query<ActionRow>(
    `UPDATE actions
     SET status = 'failed', execution_finished_at = now(), execution_error = $2, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [id, error],
  );
  const action = toAction(updated.rows[0]!);
  await appendAudit(client, {
    actor: EXECUTOR,
    eventType: 'action.failed',
    subject: { type: 'action', id },
    caseId: action.caseId,
    payload: { error },
  });
  return action;
}

/** Idempotent per action: a retried execution keeps the first entry. */
export async function recordOutboxEntry(pool: Pool, action: Action, connector: string, summary: string): Promise<void> {
  await pool.query(
    `INSERT INTO outbox (action_id, case_id, connector, type, target, payload, summary)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (action_id) DO NOTHING`,
    [action.id, action.caseId, connector, action.type, JSON.stringify(action.target), JSON.stringify(action.payload), summary],
  );
}

interface OutboxRow {
  action_id: string;
  case_id: string;
  connector: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  summary: string;
  recorded_at: Date;
}

/** Newest first. */
export async function listOutbox(pool: Pool, limit = 200): Promise<OutboxEntry[]> {
  const result = await pool.query<OutboxRow>('SELECT * FROM outbox ORDER BY recorded_at DESC, action_id LIMIT $1', [limit]);
  return result.rows.map((row) => ({
    actionId: row.action_id,
    caseId: row.case_id,
    connector: row.connector,
    type: row.type,
    target: row.target,
    payload: row.payload,
    summary: row.summary,
    recordedAt: row.recorded_at.toISOString(),
  }));
}
