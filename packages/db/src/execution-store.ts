import {
  assertTransition, ConflictError, DOCKER_STAGING, evidenceHash, EXECUTOR, NotFoundError, redactSensitiveData, redactSensitiveText,
  TRIAGE_CLOSE, type Action, type Actor, type JsonObject, type OutboxEntry,
} from '@trimtab/core';
import { workflowReceipt } from './workflow-store.ts';
import { toAction, type ActionRow } from './action-row.ts';
import { appendAudit } from './audit-store.ts';
import { closeAnsweredCase } from './case-resolution-store.ts';
import { recordDockerDelivery } from './delivery-store.ts';
import { enqueueFollowup } from './followup-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

/**
 * Retry only a known simulation going back to the same idempotent outbox.
 * A remote may have committed even if the worker never saved its response.
 * SKIP LOCKED lets several executors run side by side without claiming the same action.
 */
export async function claimNextAction(
  pool: Pool, staleAfterSeconds: number, heldTypes: readonly string[] = [], simulated: readonly string[] = [],
  connectors: ReadonlyMap<string, string> = new Map(),
): Promise<{ action: Action; reconcile: boolean } | null> {
  return withTransaction(pool, async (client) => {
    const candidate = await client.query<ActionRow>(
      // Kill switches (ADR 0014): nothing runs while Trimtab is halted, and a paused agent's actions wait.
      `SELECT * FROM actions
       WHERE (status = 'approved'
              OR (status = 'executing' AND coalesce(recovery_started_at, execution_started_at) < now() - make_interval(secs => $1)))
         AND (status = 'executing' OR NOT (type = ANY($2::text[])))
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
    const connector = connectors.get(row.type) ?? null;
    if (retry && (row.execution_mode !== 'simulated' || connector !== 'outbox' || !simulated.includes(row.type) ||
        (row.execution_connector && row.execution_connector !== connector))) {
      await client.query('UPDATE actions SET recovery_started_at=now() WHERE id=$1', [row.id]);
      await appendAudit(client, {
        actor: EXECUTOR, eventType: 'action.reconciling', subject: { type: 'action', id: row.id },
        caseId: row.case_id, payload: attemptDetails(toAction(row)),
      });
      return { action: toAction(row), reconcile: true };
    }
    if (!retry) assertTransition(row.status, 'executing');

    const updated = await client.query<ActionRow>(
      `UPDATE actions
       SET status = 'executing', execution_started_at = now(), recovery_started_at = NULL, execution_mode = $2, execution_connector = $3,
           execution_attempts = execution_attempts + 1, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [row.id, simulated.includes(row.type) ? 'simulated' : 'pending', connector],
    );
    const action = toAction(updated.rows[0]!);
    await appendAudit(client, {
      actor: EXECUTOR,
      eventType: 'action.executing',
      subject: { type: 'action', id: action.id },
      caseId: action.caseId,
      payload: { ...attemptDetails(action), retry },
    });
    return { action, reconcile: false };
  });
}

/** A new proposal may already be approved when a matching delivery loses its reply. */
export async function unconfirmedCopy(pool: Pool, action: Action): Promise<string | null> {
  const result = await pool.query<{ id: string }>(
    `SELECT id FROM actions WHERE case_id=$1 AND id<>$2 AND type=$3
       AND (reconciliation='required' OR status='executing') AND target=$4 AND payload=$5
     ORDER BY created_at, id LIMIT 1`,
    [action.caseId, action.id, action.type, JSON.stringify(action.target), JSON.stringify(action.payload)],
  );
  return result.rows[0]?.id ?? null;
}

function attemptDetails(action: Action) {
  if (!action.execution) throw new ConflictError('No attempt is recorded for this action');
  return { effectId: action.id, attempt: action.execution.attempts, attemptId: action.execution.attemptId, connectorId: action.execution.connectorId };
}

async function lockExecuting(client: PoolClient, id: string): Promise<ActionRow> {
  const result = await client.query<ActionRow>('SELECT * FROM actions WHERE id = $1 FOR UPDATE', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Action', id);
  if (row.status !== 'executing') throw new ConflictError(`Action ${id} is ${row.status}, not executing`);
  return row;
}

/** Records the connector's result and moves the action to executed. */
export async function completeAction(pool: Pool, id: string, result: JsonObject, mode: 'real' | 'internal' | 'simulated', reconciled = false): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const row = await lockExecuting(client, id);
    return recordSuccess(client, row, result, mode, reconciled);
  });
}

/** Lock the action against the executor's receipt before classifying a missing response. */
export function settleWorkflowWrite(pool: Pool, id: string, reconciled = false): Promise<Action> {
  return withTransaction(pool, async client => {
    const row = await lockExecuting(client, id);
    if (row.type !== 'workflow.write') throw new ConflictError('Expected a guided workflow write');
    return await workflowReceipt(client, id)
      ? recordSuccess(client, row, { actionId: id, summary: 'Test ledger entry recorded' }, 'real', reconciled)
      : recordFailure(client, row, 'No confirmed test receipt. Reconcile this attempt before requesting a new revision.', true);
  });
}

async function recordSuccess(client: PoolClient, row: ActionRow, result: JsonObject, mode: 'real' | 'internal' | 'simulated', reconciled: boolean) {
  const id = row.id;
  assertTransition(row.status, 'executed');
  const updated = await client.query<ActionRow>(
    `UPDATE actions
     SET status = 'executed', execution_finished_at = now(), execution_result = $2, execution_mode = $3, execution_error = NULL, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [id, JSON.stringify(redactSensitiveData(result)), mode],
  );
  const action = toAction(updated.rows[0]!);
  await appendAudit(client, {
    actor: EXECUTOR,
    eventType: 'action.executed',
    subject: { type: 'action', id },
    caseId: action.caseId,
    payload: { ...attemptDetails(action), resultSha256: evidenceHash(action.execution?.result ?? {}), mode, reconciled },
  });
  if (mode === 'real' && action.execution?.connectorId === DOCKER_STAGING) await recordDockerDelivery(client, action, result);
  if (mode === 'real' && action.type === TRIAGE_CLOSE && action.execution?.connectorId === 'n8n') {
    await closeAnsweredCase(client, action, result);
  }
  if (action.target.repo || result.repo || result.url || result.ticketUrl || result.commits) {
    await enqueueFollowup(client, action, { kind: 'artifacts', recipient: '' });
  }
  return action;
}

/** Records why execution failed and moves the action to failed. */
export async function failAction(pool: Pool, id: string, error: string, uncertain = false): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const row = await lockExecuting(client, id);
    return recordFailure(client, row, error, uncertain);
  });
}

async function recordFailure(client: PoolClient, row: ActionRow, error: string, uncertain: boolean): Promise<Action> {
  const id = row.id;
  assertTransition(row.status, 'failed');
  const updated = await client.query<ActionRow>(
    `UPDATE actions
     SET status = 'failed', execution_finished_at = now(), execution_error = $2, reconciliation = $3, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [id, redactSensitiveText(error), uncertain ? 'required' : null],
  );
  const action = toAction(updated.rows[0]!);
  await appendAudit(client, {
    actor: EXECUTOR,
    eventType: 'action.failed',
    subject: { type: 'action', id },
    caseId: action.caseId,
    payload: { ...attemptDetails(action), errorSha256: evidenceHash({ error: action.execution?.error ?? null }), uncertain },
  });
  return action;
}

async function auditReconciliation(client: PoolClient, action: Action, by: Actor, note: string) {
  await appendAudit(client, {
    actor: by, eventType: 'action.reconciled', subject: { type: 'action', id: action.id }, caseId: action.caseId,
    policyVersion: action.policyVersion,
    payload: { ...attemptDetails(action), outcome: action.execution?.reconciliation ?? null, note },
  });
}

/** Only the stopped-workflow transaction can clear a missing guided receipt. */
export async function reconcileGuidedWrite(client: PoolClient, runId: string, by: Actor, evidence: string) {
  const updated = await client.query<ActionRow>(
    `UPDATE actions SET reconciliation='absent', updated_at=now()
     WHERE external_run_id=$1 AND type='workflow.write' AND status='failed' AND reconciliation='required'
       AND NOT EXISTS (SELECT 1 FROM workflow_receipts WHERE action_id=actions.id)
     RETURNING *`, [runId],
  );
  for (const row of updated.rows) await auditReconciliation(client, toAction(row), by, evidence);
}

/** A human observation cannot mint an execution receipt or advance a pipeline. */
export async function reconcileEffect(pool: Pool, id: string, input: {
  by: Actor; attemptId: string; outcome: 'observed' | 'absent'; note: string;
}): Promise<Action> {
  return withTransaction(pool, async client => {
    const result = await client.query<ActionRow>(
      `UPDATE actions SET reconciliation=$3, updated_at=now()
       WHERE id=$1 AND type<>'workflow.write' AND status='failed' AND reconciliation='required'
         AND id::text || ':' || execution_attempts::text = $2
       RETURNING *`, [id, input.attemptId, input.outcome],
    );
    const row = result.rows[0];
    if (!row) throw new ConflictError('Refresh the attempt. Guided writes require the stopped workflow check.');
    const action = toAction(row);
    await auditReconciliation(client, action, input.by, input.note);
    return action;
  });
}

/** Idempotent per action: a retried execution keeps the first entry. */
export async function recordOutboxEntry(pool: Pool, action: Action, connector: string, summary: string): Promise<void> {
  await pool.query(
    `INSERT INTO outbox (action_id, case_id, connector, type, target, payload, summary)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (action_id) DO NOTHING`,
    [action.id, action.caseId, connector, action.type, JSON.stringify(redactSensitiveData(action.target)),
      JSON.stringify(redactSensitiveData(action.payload)), redactSensitiveText(summary)],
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
