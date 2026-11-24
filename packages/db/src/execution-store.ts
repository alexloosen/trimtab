import { assertTransition, ConflictError, EXECUTOR, NotFoundError, type Action, type JsonObject, type OutboxEntry } from '@trimtab/core';
import { toAction, type ActionRow } from './action-row.ts';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

/**
 * Claims the oldest approved action for execution, or one whose execution started more than
 * `staleAfterSeconds` ago without finishing (the executor crashed mid-way; it is retried).
 * SKIP LOCKED lets several executors run side by side without claiming the same action.
 */
export async function claimNextAction(pool: Pool, staleAfterSeconds: number): Promise<Action | null> {
  return withTransaction(pool, async (client) => {
    const candidate = await client.query<ActionRow>(
      // Kill switches (ADR 0014): nothing runs while Trimtab is halted, and a paused agent's actions wait.
      `SELECT * FROM actions
       WHERE (status = 'approved'
              OR (status = 'executing' AND execution_started_at < now() - make_interval(secs => $1)))
         AND agent_id IN (SELECT id FROM agents WHERE status = 'active')
         AND NOT EXISTS (SELECT 1 FROM switches WHERE name = 'halt' AND engaged)
       ORDER BY updated_at, id
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      [staleAfterSeconds],
    );
    const row = candidate.rows[0];
    if (!row) return null;
    const retry = row.status === 'executing';
    if (!retry) assertTransition(row.status, 'executing');

    const updated = await client.query<ActionRow>(
      `UPDATE actions
       SET status = 'executing', execution_started_at = now(), execution_attempts = execution_attempts + 1, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [row.id],
    );
    const action = toAction(updated.rows[0]!);
    await appendAudit(client, {
      actor: EXECUTOR,
      eventType: 'action.executing',
      subject: { type: 'action', id: action.id },
      caseId: action.caseId,
      payload: { attempt: action.execution?.attempts ?? 1, retry },
    });
    return action;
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
export async function completeAction(pool: Pool, id: string, result: JsonObject): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const row = await lockExecuting(client, id);
    assertTransition(row.status, 'executed');
    const updated = await client.query<ActionRow>(
      `UPDATE actions
       SET status = 'executed', execution_finished_at = now(), execution_result = $2, execution_error = NULL, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(result)],
    );
    const action = toAction(updated.rows[0]!);
    await appendAudit(client, {
      actor: EXECUTOR,
      eventType: 'action.executed',
      subject: { type: 'action', id },
      caseId: action.caseId,
      payload: { result },
    });
    return action;
  });
}

/** Records why execution failed and moves the action to failed. */
export async function failAction(pool: Pool, id: string, error: string): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const row = await lockExecuting(client, id);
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
  });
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
