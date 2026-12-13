import { randomUUID } from 'node:crypto';
import {
  ConflictError, NotFoundError, PermissionError, SERVER, WORKFLOW_WRITE, type Actor, type WorkflowConnection,
  type WorkflowMapping, type WorkflowInput,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface ConnectionRow {
  id: string;
  mapping: WorkflowMapping;
  last_probe: Date | null;
  executor_origin: string | null;
  issue: string | null;
  disconnected: boolean;
  invalid_token: boolean;
  last_report: Date | null;
  open_runs: number;
  pending_actions: number;
  coverage: string[];
}

function connection(row: ConnectionRow): WorkflowConnection {
  return {
    ...row.mapping, id: row.id,
    status: row.disconnected ? 'disconnected' : row.invalid_token ? 'credential_changed'
      : !row.last_probe ? 'unverified' : !row.mapping.write ? 'observing' : row.executor_origin ? 'enabled' : 'awaiting_executor',
    lastProbe: row.last_probe?.toISOString() ?? null, executorOrigin: row.executor_origin, issue: row.issue,
    lastReport: row.last_report?.toISOString() ?? null, openRuns: row.open_runs, pendingActions: row.pending_actions,
    coverage: row.coverage,
  };
}

const query = `SELECT c.*, (a.status <> 'active' OR a.token_hash IS NULL OR a.token_created_at > c.last_probe) AS invalid_token,
  (SELECT max(last_confirmed_at) FROM workflow_attempts w JOIN external_runs r ON r.id = w.run_id
   WHERE w.connection_id = c.id) AS last_report,
  (SELECT count(*)::int FROM workflow_attempts w JOIN external_runs r ON r.id = w.run_id
   WHERE w.connection_id = c.id AND r.status IN ('running','waiting')) AS open_runs,
  (SELECT count(*)::int FROM workflow_attempts w JOIN actions x ON x.external_run_id = w.run_id
   WHERE w.connection_id = c.id AND x.status IN ('approved','queued','executing')) AS pending_actions,
  ARRAY(SELECT DISTINCT unnest(w.coverage) FROM workflow_attempts w WHERE w.connection_id = c.id ORDER BY 1) AS coverage
  FROM workflow_connections c JOIN agents a ON a.id = c.reporter_id`;

export async function listWorkflows(pool: Pool) {
  return (await pool.query<ConnectionRow>(query + " ORDER BY c.mapping->>'name'")).rows.map(connection);
}

export async function getWorkflow(pool: Pool | PoolClient, id: string) {
  const row = (await pool.query<ConnectionRow>(query + ' WHERE c.id = $1', [id])).rows[0];
  if (!row) throw new NotFoundError('Workflow', id);
  return connection(row);
}

export function createWorkflow(pool: Pool, mapping: WorkflowMapping, actor: Actor) {
  return withTransaction(pool, async client => {
    const id = randomUUID();
    const saved = await client.query(
      `INSERT INTO workflow_connections (id, reporter_id, mapping)
       SELECT $1, id, $3 FROM agents WHERE id = $2 AND status = 'active' AND token_hash IS NOT NULL
       ON CONFLICT DO NOTHING`, [id, mapping.reporterId, mapping],
    );
    if (!saved.rowCount) throw new ConflictError('Choose an active reporter with a token and a unique workflow name.');
    await appendAudit(client, { actor, eventType: 'workflow.created', subject: { type: 'workflow', id },
      payload: { ...mapping, ...(mapping.write && { write: { ...mapping.write } }) } });
    return getWorkflow(client, id);
  });
}

export type WorkflowChange = { kind: 'verified' | 'disconnected' | 'reconnected' } |
  { kind: 'approval_added'; write: NonNullable<WorkflowMapping['write']> } |
  { kind: 'enabled'; origin: string } | { kind: 'issue' | 'executor_failed'; message: string };

export function changeWorkflow(pool: Pool, id: string, change: WorkflowChange, actor: Actor) {
  return withTransaction(pool, async client => {
    await client.query('SELECT id FROM workflow_connections WHERE id = $1 FOR UPDATE', [id]);
    const current = await getWorkflow(client, id);
    if ((current.status === 'disconnected') !== (change.kind === 'reconnected')) {
      throw new ConflictError('Refresh the workflow status before changing this connection.');
    }
    if (change.kind === 'approval_added' && current.status !== 'observing') {
      throw new ConflictError('Only a verified Observe connection can add a write.');
    }
    if (['approval_added', 'disconnected'].includes(change.kind) && (current.pendingActions || current.openRuns)) {
      throw new ConflictError('Stop new triggers, resolve pending actions and reconcile all open executions first.');
    }
    if (change.kind === 'enabled' && (!current.write || !['awaiting_executor', 'enabled'].includes(current.status))) {
      throw new ConflictError('Run the authenticated delivery check first.');
    }
    await client.query(
      `UPDATE workflow_connections SET
        disconnected = ($2 = 'disconnected'),
        mapping = CASE WHEN $2 = 'approval_added' THEN jsonb_set(mapping, '{write}', $6::jsonb) ELSE mapping END,
        issue = $3,
        last_probe = CASE WHEN $2 = 'verified' THEN statement_timestamp()
                          WHEN $2 = 'disconnected' THEN NULL ELSE last_probe END,
        executor_origin = CASE WHEN $2 = 'enabled' THEN $4 WHEN $2 IN ('disconnected', 'executor_failed') OR $5 THEN NULL ELSE executor_origin END
       WHERE id = $1`,
      [id, change.kind, 'message' in change ? change.message : null, change.kind === 'enabled' ? change.origin : null,
        current.status === 'credential_changed', change.kind === 'approval_added' ? change.write : null],
    );
    await appendAudit(client, { actor, eventType: 'workflow.' + change.kind, subject: { type: 'workflow', id }, payload: { ...change } });
    return getWorkflow(client, id);
  });
}

export interface WorkflowBinding {
  connectionId: string;
  input: WorkflowInput;
}

export async function bindWorkflow(client: PoolClient, runId: string, reporter: string, binding: WorkflowBinding) {
  await client.query('SELECT id FROM workflow_connections WHERE id = $1 FOR SHARE', [binding.connectionId]);
  const workflow = await getWorkflow(client, binding.connectionId);
  if (workflow.reporterId !== reporter || !!workflow.write !== !!binding.input.revision ||
      !['observing', 'enabled'].includes(workflow.status)) {
    throw new ConflictError('Check the workflow connection before starting.');
  }
  await client.query('INSERT INTO workflow_attempts (run_id, connection_id, input) VALUES ($1,$2,$3)',
    [runId, binding.connectionId, binding.input]);
}

export async function workflowAttempt(pool: Pool, connectionId: string, id: string) {
  const result = await pool.query<{ input: WorkflowInput; case_id: string; execution_id: string; details: { workflowId: string };
    action_id: string | null; status: string | null; receipt: boolean }>(
    `SELECT w.input, r.case_id, r.execution_id, r.details, a.id AS action_id, a.status, p.action_id IS NOT NULL AS receipt
     FROM workflow_attempts w JOIN external_runs r ON r.id = w.run_id
     LEFT JOIN actions a ON a.external_run_id = w.run_id AND a.type = 'workflow.write'
     LEFT JOIN workflow_receipts p ON p.action_id = a.id
     WHERE w.connection_id = $1 AND w.run_id = $2`, [connectionId, id],
  );
  if (!result.rows[0]) throw new NotFoundError('Workflow attempt', id);
  return result.rows[0];
}

export async function assertWorkflowProposal(client: PoolClient, id: string, runId: string) {
  const allowed = await client.query(
    `SELECT 1 FROM workflow_attempts w JOIN workflow_connections c ON w.connection_id = c.id
       JOIN agents a ON c.reporter_id = a.id
     WHERE c.id = $1 AND w.run_id = $2 AND NOT c.disconnected AND c.executor_origin IS NOT NULL
       AND c.last_probe >= a.token_created_at AND a.token_hash IS NOT NULL FOR SHARE OF c`, [id, runId],
  );
  if (!allowed.rowCount) throw new ConflictError('Check the workflow connection and token.');
  if ((await client.query("SELECT 1 FROM actions WHERE external_run_id = $1 AND type = 'workflow.write'", [runId])).rowCount) {
    throw new ConflictError('The workflow already proposed this write. Read the original outcome.');
  }
}

export function recordWorkflowReceipt(pool: Pool, actionId: string, reporter: string) {
  return withTransaction(pool, async client => {
    const action = (await client.query<{ status: string; case_id: string; policy_version: string; expired: boolean }>(
      `SELECT status, case_id, policy_version, (payload->>'expiresAt')::timestamptz <= clock_timestamp() AS expired
       FROM actions WHERE id = $1 AND type = $2 AND agent_id = $3 FOR UPDATE`,
      [actionId, WORKFLOW_WRITE, reporter],
    )).rows[0];
    if (!action) throw new PermissionError('This write belongs to another connection.');
    if (await workflowReceipt(client, actionId)) return { actionId, recorded: false };
    if (action.status !== 'executing' || action.expired) throw new ConflictError('No unexpired execution for this action.');
    await client.query('INSERT INTO workflow_receipts (action_id) VALUES ($1)', [actionId]);
    await appendAudit(client, { actor: { type: 'agent', id: reporter }, eventType: 'workflow.written',
      subject: { type: 'action', id: actionId }, caseId: action.case_id, policyVersion: action.policy_version,
      payload: { actionId } });
    return { actionId, recorded: true };
  });
}

export async function workflowReceipt(pool: Pool | PoolClient, actionId: string) {
  return !!(await pool.query('SELECT 1 FROM workflow_receipts WHERE action_id = $1', [actionId])).rowCount;
}

/** Enforce the approval deadline even if n8n stopped polling or the service restarted. */
export async function expireWorkflowApprovals(pool: Pool) {
  const due = `type = 'workflow.write' AND status = 'queued' AND (payload->>'expiresAt')::timestamptz <= clock_timestamp()`;
  if (!(await pool.query('SELECT 1 FROM actions WHERE ' + due + ' LIMIT 1')).rowCount) return;
  await withTransaction(pool, async client => {
    const expired = await client.query<{ id: string; case_id: string; policy_version: string; revision: number }>(
      `UPDATE actions SET status = 'rejected', decided_by_type = $1, decided_by_id = $2, decided_at = now(),
        decision_comment = 'Workflow approval timed out', updated_at = now() WHERE ${due}
        RETURNING id, case_id, policy_version, revision`, [SERVER.type, SERVER.id],
    );
    for (const row of expired.rows) {
      await appendAudit(client, { actor: SERVER, eventType: 'action.rejected', subject: { type: 'action', id: row.id },
        caseId: row.case_id, policyVersion: row.policy_version, payload: { revision: row.revision, comment: 'Workflow approval timed out' } });
    }
  });
}
