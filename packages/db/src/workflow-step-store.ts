import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, PermissionError, stepCoverage,
  type Actor, type WorkflowStep, type StepSelectionInput, type DiscoveredNode } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

export interface StepMapping extends StepSelectionInput {
  node: DiscoveredNode;
  workflowName: string;
}

export type WorkflowStepBinding = { linkId: string; version: number };
type StepRow = {
  id: string;
  mapping: StepMapping;
  version: number;
  status: 'draft' | 'tested' | 'active' | 'disconnected';
  tested_at: Date | null;
  invalid_token: boolean;
  last_report: Date | null;
  case_id: string | null;
  action_id: string | null;
  granted: boolean;
};

const query = `SELECT s.id, s.mapping, s.status, s.version, s.tested_at,
    (a.status <> 'active' OR a.token_hash IS NULL OR a.token_created_at > s.tested_at) AS invalid_token,
    latest.last_confirmed_at AS last_report, latest.case_id, latest.granted, latest.action_id
  FROM workflow_steps s JOIN agents a ON a.id = s.reporter_id
  LEFT JOIN LATERAL (
    SELECT r.last_confirmed_at, r.case_id, r.claim_outcome = 'start' AS granted,
      (SELECT p.id FROM actions p JOIN audit_entries e ON e.subject_type = 'action' AND e.subject_id = p.id::text
         AND e.event_type = 'action.evaluated' AND e.policy_version = p.policy_version
       WHERE p.external_run_id = r.id AND p.case_id = r.case_id AND p.agent_id = s.reporter_id
         AND p.type = s.mapping->>'actionType' AND p.status = 'executed' AND p.execution_mode = 'real'
         AND NOT (e.payload @> '{"shadowed":true}') LIMIT 1) AS action_id
    FROM workflow_step_runs w JOIN external_runs r ON r.id = w.run_id
    WHERE w.link_id = s.id AND w.link_version = s.version AND r.reporter_id = s.reporter_id
      AND r.details->>'workflowId' = s.workflow_id
    ORDER BY r.started_at DESC, r.id DESC LIMIT 1
  ) latest ON true`;

function toStep(row: StepRow): WorkflowStep {
  const status = row.status !== 'disconnected' && row.invalid_token ? 'credential_changed' : row.status;
  return { ...row.mapping, id: row.id, status, version: row.version, testedAt: row.tested_at?.toISOString() ?? null,
    caseId: row.case_id, lastReport: row.last_report?.toISOString() ?? null, actionId: row.action_id,
    coverage: stepCoverage(status === 'active', !!row.last_report, !!row.granted, !!row.action_id) };
}

export async function listWorkflowSteps(pool: Pool) {
  const result = await pool.query<StepRow>(query + " WHERE s.status <> 'disconnected' ORDER BY s.created_at DESC");
  return result.rows.map(toStep);
}

export async function getWorkflowStep(pool: Pool | PoolClient, id: string) {
  const row = (await pool.query<StepRow>(query + ' WHERE s.id = $1', [id])).rows[0];
  if (!row) throw new NotFoundError('Workflow step', id);
  return toStep(row);
}

export function createWorkflowStep(pool: Pool, mapping: StepMapping, actor: Actor) {
  return withTransaction(pool, async client => {
    const id = randomUUID();
    const saved = await client.query(
      `INSERT INTO workflow_steps (id, workflow_id, node_id, reporter_id, mapping, status)
       SELECT $1, $2, $3, id, $5, 'draft' FROM agents WHERE id = $4 AND status = 'active' AND token_hash IS NOT NULL
       ON CONFLICT DO NOTHING`, [id, mapping.workflowId, mapping.nodeId, mapping.reporterId, mapping]);
    if (!saved.rowCount) throw new ConflictError('Choose an active reporter and a step without an existing connection.');
    await appendAudit(client, { actor, eventType: 'workflow_step.selected', subject: { type: 'workflow_step', id },
      payload: { ...mapping, node: { ...mapping.node }, version: 1 } });
    return getWorkflowStep(client, id);
  });
}

type StepChange = { kind: 'tested'; credentialAt: string; revision: string; node: DiscoveredNode } | { kind: 'active' | 'disconnected' };

export function changeWorkflowStep(pool: Pool, id: string, version: number, change: StepChange, actor: Actor) {
  return withTransaction(pool, async client => {
    await client.query('SELECT id FROM workflow_steps WHERE id = $1 FOR UPDATE', [id]);
    const current = await getWorkflowStep(client, id);
    if (version !== current.version || current.status === 'disconnected') {
      throw new ConflictError('This step changed. Review the current connection.');
    }
    const testing = change.kind === 'tested';
    if (testing && (actor.type !== 'agent' || actor.id !== current.reporterId)) throw new PermissionError('Wrong reporter.');
    if (testing && current.status === 'active' && current.revision === change.revision) {
      throw new ConflictError('This revision is already active.');
    }
    if (change.kind === 'active' && current.status !== 'tested') throw new ConflictError('Test this connection before activation.');
    const revision = testing ? change.revision : current.revision;
    if (change.kind !== 'disconnected') {
      const credential = await client.query(
        `SELECT 1 FROM agents a JOIN workflow_steps s ON a.id = s.reporter_id
         WHERE s.id = $1 AND a.status = 'active' AND a.token_hash IS NOT NULL AND
           CASE WHEN $2::timestamptz IS NULL THEN a.token_created_at <= s.tested_at
                ELSE date_trunc('milliseconds', a.token_created_at) = $2 END FOR SHARE OF a`,
        [id, testing ? change.credentialAt : null]);
      if (!credential.rowCount) throw new ConflictError('Check the reporting credential again.');
    }
    await client.query(
      `UPDATE workflow_steps SET status = $2, version = version + 1,
        tested_at = CASE WHEN $2 = 'tested' THEN statement_timestamp() ELSE tested_at END,
        mapping = mapping || $3::jsonb WHERE id = $1`,
      [id, change.kind, testing ? { revision, node: change.node } : {}]);
    await appendAudit(client, { actor, eventType: 'workflow_step.' + change.kind, subject: { type: 'workflow_step', id },
      payload: { version: version + 1, revision, step: current.step, mode: current.mode,
        ...(testing && { nodeDisabled: change.node.disabled }) } });
    return getWorkflowStep(client, id);
  });
}

/** Check the exact activation again in the report transaction so a stale start cannot race a disconnect. */
export async function bindWorkflowStep(client: PoolClient, runId: string, reporter: string, binding: WorkflowStepBinding) {
  const valid = await client.query(
    `SELECT 1 FROM workflow_steps s JOIN agents a ON a.id = s.reporter_id JOIN external_runs r ON r.id = $1
     WHERE s.id = $2 AND s.version = $3 AND s.status = 'active' AND s.reporter_id = $4
       AND a.status = 'active' AND a.token_hash IS NOT NULL AND a.token_created_at <= s.tested_at
       AND r.reporter_id = a.id AND r.details->>'workflowId' = s.workflow_id
       AND ((s.mapping->>'mode' = 'observe' AND r.claim_step IS NULL)
         OR (s.mapping->>'mode' <> 'observe' AND r.claim_step = s.mapping->>'step' AND r.claim_outcome = 'start'))
     FOR SHARE OF s, a`, [runId, binding.linkId, binding.version, reporter]);
  if (!valid.rowCount) throw new ConflictError('The workflow connection changed before the start.');
  await client.query('INSERT INTO workflow_step_runs (run_id, link_id, link_version) VALUES ($1,$2,$3)',
    [runId, binding.linkId, binding.version]);
}

export async function assertStepWrite(client: PoolClient, runId: string, type: string, keyed: boolean, shadow: boolean) {
  const result = await client.query<{ allowed: boolean }>(
    `SELECT s.status = 'active' AND w.link_version = s.version AND s.mapping->>'mode' = 'govern'
       AND s.mapping->>'actionType' = $2 AND a.token_created_at <= s.tested_at AS allowed
     FROM workflow_step_runs w JOIN workflow_steps s ON s.id = w.link_id JOIN agents a ON a.id = s.reporter_id
     WHERE w.run_id = $1 FOR SHARE OF s`, [runId, type]);
  if (!result.rows.length) return;
  if (!result.rows[0]?.allowed || !keyed || shadow) {
    throw new PermissionError('Use the active write mapping with its selected type and a stable proposal key outside Shadow Mode.');
  }
  // Keyed proposals already hold the attempt lock. A different key cannot repeat the same mapped write.
  if ((await client.query('SELECT 1 FROM actions WHERE external_run_id = $1', [runId])).rowCount) {
    throw new ConflictError('This step already proposed its write. Reuse the original key.');
  }
}
