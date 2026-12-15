import {
  ConflictError, EXECUTOR, isExternalRunActive, NotFoundError, PermissionError, ValidationError,
  type Action, type ExternalRunStatus, type JsonObject, type SourceObservation, type WorkerCommand,
  type WorkerReceipt, type WorkerRequest,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

const commandFields = `json_strip_nulls(json_build_object(
  'actionId', cmd.action_id, 'runId', cmd.run_id, 'kind', cmd.kind, 'state', cmd.state,
  'changedAt', cmd.changed_at, 'label', cmd.label, 'version', cmd.version))`;

/** Used by the case, the list and the next-start explanation. No worker-supplied diagnostic text. */
export const workerControl = `(SELECT json_strip_nulls(json_build_object(
  'canStop', wc.can_stop, 'lockLabel', wc.lock_label,
  'observation', CASE WHEN wc.source_version IS NOT NULL THEN json_build_object(
     'version', wc.source_version, 'labels', wc.source_labels, 'at', wc.observed_at) END,
  'stop', (SELECT ${commandFields} FROM worker_commands cmd WHERE cmd.run_id = e.id AND cmd.kind = 'stop'
            ORDER BY cmd.changed_at DESC LIMIT 1),
  'release', (SELECT ${commandFields} FROM worker_commands cmd WHERE cmd.run_id = e.id AND cmd.kind = 'release_lock'
            ORDER BY cmd.changed_at DESC LIMIT 1)))
  FROM external_worker_controls wc WHERE wc.run_id = e.id)`;

type Target = {
  status: ExternalRunStatus;
  superseded: boolean;
  reporter_id: string;
  claim_step: string;
  request_revision: number;
  execution_id: string;
  attempt: number;
  can_stop: boolean;
  lock_label: string | null;
  source_version: number | null;
  source_labels: string[] | null;
  held: boolean;
  hold_version: number;
};

async function lockTarget(client: PoolClient, caseId: string, runId: string, reporter?: string) {
  // Keep the claim lock order. Read the joined controls in a fresh statement after waiting
  // for the attempt, or a concurrent handoff or source update can be invisible in that join.
  await client.query('SELECT id FROM cases WHERE id = $1 FOR SHARE', [caseId]);
  await client.query('SELECT id FROM external_runs WHERE id = $1 AND case_id = $2 FOR UPDATE', [runId, caseId]);
  const { rows } = await client.query<Target>(
    `SELECT e.status, e.superseded, e.reporter_id, e.claim_step, e.request_revision, e.execution_id, e.attempt,
       wc.can_stop, wc.lock_label, wc.source_version, wc.source_labels, h.held, h.version AS hold_version
     FROM external_run_activity e
     LEFT JOIN external_worker_controls wc ON wc.run_id = e.id
     LEFT JOIN external_step_controls h ON h.case_id = e.case_id AND h.step = e.claim_step
     WHERE e.case_id = $1 AND e.id = $2 AND e.claim_outcome = 'start'`, [caseId, runId]);
  const row = rows[0];
  if (!row) throw new NotFoundError('Claimed attempt', runId);
  if (reporter && row.reporter_id !== reporter) throw new PermissionError('This attempt belongs to another reporter.');
  if (row.superseded || row.can_stop === null) throw new ConflictError('This attempt no longer accepts commands.');
  return row;
}

export async function activeWorkerCommand(client: PoolClient, runId: string) {
  const { rows } = await client.query<{ command: WorkerCommand }>(
    `SELECT ${commandFields} AS command FROM worker_commands cmd
     WHERE cmd.run_id = $1 AND cmd.state IN ('requested', 'acknowledged')`, [runId]);
  return rows[0]?.command ?? null;
}

/** A terminal report or administrator check ends delivery, without fabricating a worker receipt. */
export async function closeUnconfirmedStop(client: PoolClient, caseId: string, runId: string) {
  const { rows } = await client.query<{ action_id: string; policy_version: string }>(
    `UPDATE worker_commands cmd SET state = 'unconfirmed', changed_at = statement_timestamp()
     FROM actions a WHERE cmd.run_id = $1 AND cmd.action_id = a.id AND cmd.kind = 'stop'
       AND cmd.state IN ('requested', 'acknowledged') RETURNING cmd.action_id, a.policy_version`, [runId]);
  const previous = rows[0];
  if (previous) await appendAudit(client, {
    actor: EXECUTOR, caseId, policyVersion: previous.policy_version,
    subject: { type: 'external_run', id: runId }, eventType: 'worker_command.unconfirmed',
    payload: { kind: 'stop', actionId: previous.action_id, reason: 'Attempt ended without a stop receipt' },
  });
}

export function readWorkerCommand(pool: Pool, caseId: string, runId: string, reporter: string) {
  return withTransaction(pool, async client => {
    const target = await lockTarget(client, caseId, runId, reporter);
    const command = await activeWorkerCommand(client, runId);
    if (command?.kind === 'stop' && !isExternalRunActive(target.status)) return { command: null };
    return { command };
  });
}

/** Only labels named in the immutable selection rule can be observed. Absence of a report is unknown. */
export function observeSource(pool: Pool, caseId: string, runId: string, reporter: string, input: SourceObservation) {
  return withTransaction(pool, async client => {
    const row = await lockTarget(client, caseId, runId, reporter);
    const labels = [...input.labels].sort();
    const allowed = await client.query(
      `SELECT 1 FROM audit_entries WHERE case_id = $1 AND subject_type = 'external_run' AND subject_id = $2
         AND event_type = 'external_run.reported' AND payload->'claim'->'source' IS NOT NULL
         AND $3::text[] <@ array_append(ARRAY(SELECT jsonb_array_elements_text(payload#>'{claim,source,excludedLabels}')),
           payload#>>'{claim,source,requiredLabel}') LIMIT 1`, [caseId, runId, labels]);
    if (!allowed.rowCount) throw new ValidationError('Report only labels in this step’s selection rule.');
    if (row.source_version === input.version && JSON.stringify(labels) === JSON.stringify(row.source_labels)) {
      return { recorded: false };
    }
    if (row.source_version !== null && row.source_version >= input.version) {
      throw new ConflictError('The source version must advance when the labels change.');
    }
    await client.query(`UPDATE external_worker_controls SET source_version = $2, source_labels = $3,
      observed_at = statement_timestamp() WHERE run_id = $1`, [runId, input.version, labels]);
    await appendAudit(client, { actor: { type: 'agent', id: reporter }, caseId,
      subject: { type: 'external_run', id: runId }, eventType: 'external_step.observed',
      payload: { step: row.claim_step, labels, version: input.version } });
    return { recorded: true };
  });
}

async function assertRepairable(client: PoolClient, row: Target, runId: string, version: number) {
  if (!row.held || !row.lock_label || row.source_version !== version || !row.source_labels?.includes(row.lock_label)) {
    throw new ConflictError('Pause new starts and check the current source lock and version.');
  }
  if (row.status !== 'failed' && row.status !== 'cancelled') throw new ConflictError('Verify the worker stopped first.');
  const effects = await client.query(
    `SELECT 1 FROM actions WHERE external_run_id = $1 AND status NOT IN ('rejected', 'compensated')
     AND NOT (status = 'failed' AND reconciliation IS NOT DISTINCT FROM 'absent')`, [runId]);
  if (effects.rowCount) throw new ConflictError('Reconcile linked actions before repairing a lock.');
  const delivered = await client.query(
    "SELECT 1 FROM worker_commands WHERE run_id = $1 AND kind = 'release_lock' AND version = $2 AND state = 'confirmed'",
    [runId, version]);
  if (delivered.rowCount) throw new ConflictError('This source version has already been released.');
}

async function reviewedTarget(client: PoolClient, caseId: string, runId: string, kind: WorkerRequest['kind'], version?: number) {
  const row = await lockTarget(client, caseId, runId);
  if (await activeWorkerCommand(client, runId)) throw new ConflictError('A command is already pending for this attempt.');
  const target = { runId, step: row.claim_step, executionId: row.execution_id, attempt: row.attempt,
    requestRevision: row.request_revision };
  if (kind === 'stop') {
    if (!row.can_stop || !isExternalRunActive(row.status)) throw new ConflictError('This worker cannot accept a stop now.');
    return target;
  }
  if (version === undefined) throw new ValidationError('Review the source version first.');
  await assertRepairable(client, row, runId, version);
  return { ...target, version, label: row.lock_label, holdVersion: row.hold_version };
}

export function prepareWorkerTarget(pool: Pool, caseId: string, runId: string, request: WorkerRequest): Promise<JsonObject> {
  return withTransaction(pool, async client => {
    const target: JsonObject = await reviewedTarget(client, caseId, runId, request.kind,
      request.kind === 'release_lock' ? request.version : undefined);
    if (request.kind === 'release_lock' && target.holdVersion !== request.holdVersion) {
      throw new ConflictError('The hold changed. Review the current step.');
    }
    return target;
  });
}

export async function checkWorkerTarget(client: PoolClient, caseId: string, type: string, target: JsonObject, proposing: boolean) {
  const runId = String(target.runId);
  const kind = type === 'worker.stop' ? 'stop' : 'release_lock';
  const expected = await reviewedTarget(client, caseId, runId, kind, Number(target.version));
  if (Object.entries(expected).some(([key, value]) => target[key] !== value)) {
    throw new ConflictError('The attempt, hold or source changed. Review it again.');
  }
  if (proposing && (await client.query(
    `SELECT 1 FROM actions WHERE case_id = $1 AND type = $2 AND target->>'runId' = $3
       AND status IN ('queued', 'approved', 'executing')`, [caseId, type, runId])).rowCount) {
    throw new ConflictError('This command already awaits a decision or delivery.');
  }
  return { runId, kind };
}

/** Internal effect of the approved action. A worker still has to collect and acknowledge the signal. */
export function authorizeWorkerCommand(pool: Pool, action: Action) {
  return withTransaction(pool, async client => {
    if (action.requestedBy?.type !== 'human' || !action.policyVersion || action.status !== 'executing') {
      throw new PermissionError('An authorized operator command is required.');
    }
    const { runId, kind } = await checkWorkerTarget(client, action.caseId, action.type, action.target, false);
    await client.query(`INSERT INTO worker_commands (action_id, run_id, kind, version, label, state)
      VALUES ($1, $2, $3, $4, $5, 'requested')`,
    [action.id, runId, kind, action.target.version ?? null, action.target.label ?? null]);
    await appendAudit(client, {
      actor: EXECUTOR, caseId: action.caseId, policyVersion: action.policyVersion,
      subject: { type: 'external_run', id: runId }, eventType: 'worker_command.requested',
      payload: { ...action.target, kind, actionId: action.id, requester: action.requestedBy.id, reason: action.reason },
    });
    return { summary: 'Command authorized. Waiting for the worker to acknowledge it.' };
  });
}

export async function workerCommandReceipt(pool: Pool, actionId: string) {
  return (await pool.query('SELECT 1 FROM worker_commands WHERE action_id = $1', [actionId])).rowCount
    ? { summary: 'Command authorization recorded. Check the attempt for the outcome.' } : null;
}

export function recordWorkerReceipt(pool: Pool, caseId: string, runId: string, reporter: string, input: WorkerReceipt) {
  return withTransaction(pool, async client => {
    const row = await lockTarget(client, caseId, runId, reporter);
    const { rows } = await client.query<{ command: WorkerCommand; policy_version: string }>(
      `SELECT ${commandFields} AS command, a.policy_version FROM worker_commands cmd
       JOIN actions a ON a.id = cmd.action_id WHERE cmd.run_id = $1 AND cmd.action_id = $2`, [runId, input.actionId]);
    const current = rows[0];
    if (!current) throw new ConflictError('No matching command on this attempt.');
    const { command } = current;
    const { status, actionId } = input;
    if (command.state === status) return { recorded: false };
    if ((command.state !== 'requested' && command.state !== 'acknowledged') ||
        (status === 'confirmed' && command.state !== 'acknowledged')) {
      throw new ConflictError('This receipt cannot follow the recorded command state.');
    }
    if (command.kind === 'stop') {
      if (!isExternalRunActive(row.status)) throw new ConflictError('The worker has already finished.');
      if (status === 'confirmed') {
        await client.query(`UPDATE external_runs SET status = 'cancelled', reported_agent = NULL,
          stage = 'Stop confirmed by worker', last_confirmed_at = statement_timestamp() WHERE id = $1`, [runId]);
      }
    } else if (status === 'acknowledged') {
      // Check the source before the write. A subsequent receipt describes that exact command,
      // even if another poll has already recorded a replacement lock.
      await assertRepairable(client, row, runId, command.version);
    }
    await client.query('UPDATE worker_commands SET state = $2, changed_at = statement_timestamp() WHERE action_id = $1',
      [actionId, status]);
    await appendAudit(client, { actor: { type: 'agent', id: reporter }, caseId, policyVersion: current.policy_version,
      subject: { type: 'external_run', id: runId }, eventType: 'worker_command.' + status,
      payload: { actionId, kind: command.kind, step: row.claim_step, status,
        ...(command.kind === 'release_lock' && { version: command.version, label: command.label }) } });
    return { recorded: true };
  });
}
