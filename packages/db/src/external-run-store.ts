import { randomUUID } from 'node:crypto';
import {
  acceptsExternalReport, ConflictError, isExternalRunActive, NotFoundError, PermissionError, stepClaimOutcome,
  type ActionStatus, type Actor, type ExternalRun, type ExternalRunDetails, type ExternalRunReport, type ExternalRunStatus,
  type ChangeStepControl, type PreviousStep, type StepClaim, type StepClaimRequest, type StepClaimResult, type StepSelection,
  type StepOutlook, type WorkerControl,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { assertCaseAvailable } from './case-resolution-store.ts';
import { externalRunOrigin } from './external-run-origin.ts';
import { activeWorkerCommand, closeUnconfirmedStop, workerControl } from './worker-command-store.ts';
import { reconcileGuidedWrite } from './execution-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';
import { getSwitches } from './switch-store.ts';
import { confirmedMerge } from './release-status.ts';
import { bindWorkflow, type WorkflowBinding } from './workflow-store.ts';
import { bindWorkflowStep, type WorkflowStepBinding } from './workflow-step-store.ts';

type RunBinding = WorkflowBinding | WorkflowStepBinding;

interface ExternalRunRow {
  id: string;
  case_id: string;
  reporter_id: string;
  execution_id: string;
  attempt: number;
  sequence: number;
  status: ExternalRunStatus;
  reported_agent: string | null;
  stage: string | null;
  skip_reason: string | null;
  claim_step: string | null;
  request_revision: number | null;
  claim_outcome: StepClaim['outcome'] | null;
  origin?: ExternalRun['origin'] | null;
  control?: WorkerControl | null;
  superseded?: boolean;
  details: ExternalRunDetails | null;
  action_ids?: string[];
  verification_ids?: string[];
  started_at: Date | null;
  last_confirmed_at: Date;
}

function toExternalRun(row: ExternalRunRow): ExternalRun {
  return {
    id: row.id, caseId: row.case_id, reporterId: row.reporter_id,
    executionId: row.execution_id, attempt: row.attempt, sequence: row.sequence,
    status: row.status, reportedAgent: row.reported_agent, stage: row.stage, skipReason: row.skip_reason,
    ...(row.claim_step && row.request_revision && row.claim_outcome && {
      claim: { step: row.claim_step, requestRevision: row.request_revision, outcome: row.claim_outcome },
    }),
    ...(row.details && { details: row.details }),
    ...(row.origin && { origin: row.origin }),
    ...(row.control && { control: row.control }),
    ...(row.superseded && { superseded: true }),
    actionIds: row.action_ids ?? [], verificationIds: row.verification_ids ?? [],
    startedAt: row.started_at?.toISOString() ?? null, lastConfirmedAt: row.last_confirmed_at.toISOString(),
  };
}

/** Frequent polling must not read the whole history or let recent outcomes crowd out active work. */
export async function listExternalRuns(pool: Pool, caseId: string): Promise<ExternalRun[]> {
  const result = await pool.query<ExternalRunRow>(
    `SELECT e.*, ${externalRunOrigin} AS origin, ${workerControl} AS control,
       ARRAY(SELECT id FROM actions WHERE external_run_id = e.id ORDER BY created_at, id) AS action_ids,
       ARRAY(SELECT id FROM verification_artifacts WHERE external_run_id = e.id ORDER BY created_at, id) AS verification_ids
     FROM (SELECT * FROM external_run_activity WHERE case_id = $1 AND status IN ('running', 'waiting')
     UNION
     (SELECT * FROM external_run_activity WHERE case_id = $1 AND status NOT IN ('running', 'waiting')
        ORDER BY last_confirmed_at DESC, id LIMIT 10)
     UNION
     (SELECT * FROM external_run_activity WHERE case_id = $1 AND NOT superseded AND status IN ('succeeded', 'failed', 'cancelled')
        ORDER BY last_confirmed_at DESC, id LIMIT 1)) e
     ORDER BY last_confirmed_at DESC, id`,
    [caseId],
  );
  return result.rows.map(toExternalRun);
}

/** Hold the shared lock through the insert so completion cannot race a late attachment. */
export async function assertExternalRunOwner(
  client: PoolClient, id: string, caseId: string, actor: Actor, managedRunId?: string | null,
) {
  if (managedRunId || actor.type !== 'agent') throw new PermissionError('A registered reporting agent is required');
  const result = await client.query<{ status: ExternalRunStatus }>(
    'SELECT status FROM external_run_activity WHERE id = $1 AND case_id = $2 AND reporter_id = $3 AND NOT superseded FOR SHARE',
    [id, caseId, actor.id],
  );
  const run = result.rows[0];
  if (!run) throw new PermissionError('This attempt does not belong to this reporter and case');
  if (!isExternalRunActive(run.status)) throw new ConflictError('This attempt has already ended');
}

async function lockExecution(
  client: PoolClient, caseId: string, reporterId: string, executionId: string, operation: 'claim' | 'report',
) {
  // Claims serialize on the case even when neither execution exists yet. Ordinary confirmations
  // can still run concurrently and only need to prevent deletion of their parent.
  const parent = await client.query<{ id: string }>(
    operation === 'claim' ? 'SELECT id FROM cases WHERE id = $1 FOR NO KEY UPDATE' : 'SELECT id FROM cases WHERE id = $1 FOR KEY SHARE',
    [caseId],
  );
  if (!parent.rows[0]) throw new NotFoundError('Case', caseId);
  await client.query("SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':external-run:' || $1))", [executionId]);
  const latest = await client.query<ExternalRunRow>(
    'SELECT * FROM external_runs WHERE execution_id = $1 ORDER BY attempt DESC LIMIT 1 FOR UPDATE', [executionId],
  );
  const previous = latest.rows[0] && toExternalRun(latest.rows[0]);
  if (previous && previous.reporterId !== reporterId) throw new PermissionError('This execution belongs to another reporter');
  if (previous && previous.caseId !== parent.rows[0].id) throw new ConflictError('This execution belongs to another case');
  return previous;
}

export async function recordExternalRun(pool: Pool, caseId: string, reporterId: string, report: ExternalRunReport,
  binding?: RunBinding, coverage?: string) {
  return withTransaction(pool, async client => {
    const previous = await lockExecution(client, caseId, reporterId, report.executionId, 'report');
    const command = previous?.attempt === report.attempt && previous.claim?.outcome === 'start' && isExternalRunActive(previous.status)
      ? await activeWorkerCommand(client, previous.id) : null;
    if (!acceptsExternalReport(previous, report)) {
      return { recorded: false, id: previous?.attempt === report.attempt ? previous.id : null, ...(command && { command }) };
    }
    if (isExternalRunActive(report.status) && previous?.attempt !== report.attempt) await assertCaseAvailable(client, caseId);
    // Whichever acquires the attempt first wins. A late stop cannot follow the job into the proposal stage.
    if (report.handoff && !command) {
      if (!previous || previous.attempt !== report.attempt || report.status !== 'running' ||
          !(await client.query('UPDATE external_worker_controls SET can_stop = false WHERE run_id = $1 AND can_stop',
            [previous.id])).rowCount) throw new ConflictError('No active worker checkpoint to close.');
    }
    const id = await saveReport(client, caseId, reporterId, report, undefined, binding);
    if (command && !isExternalRunActive(report.status)) await closeUnconfirmedStop(client, caseId, id);
    if (coverage) {
      await client.query('UPDATE workflow_attempts SET coverage = array_append(coverage, $2) WHERE run_id = $1 AND NOT ($2 = ANY(coverage))',
        [id, coverage]);
    }
    return { recorded: true, id, ...(command && isExternalRunActive(report.status) && { command }) };
  });
}

async function saveReport(
  client: PoolClient, caseId: string, reporterId: string, report: ExternalRunReport,
  claim?: StepClaim & Pick<StepClaimRequest, 'source' | 'controls'>, binding?: RunBinding,
) {
  const result = await client.query<ExternalRunRow>(
    `INSERT INTO external_runs (id, case_id, reporter_id, execution_id, attempt, sequence, status,
                                reported_agent, stage, skip_reason, started_at, last_confirmed_at, details,
                                claim_step, request_revision, claim_outcome)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             CASE WHEN $7 = 'skipped' THEN NULL ELSE statement_timestamp() END, statement_timestamp(), $11, $12, $13, $14)
     ON CONFLICT (execution_id, attempt) DO UPDATE SET
       sequence = excluded.sequence, status = excluded.status, reported_agent = excluded.reported_agent, details = excluded.details,
       stage = excluded.stage, skip_reason = excluded.skip_reason, last_confirmed_at = excluded.last_confirmed_at
     RETURNING *`,
    [randomUUID(), caseId, reporterId, report.executionId, report.attempt, report.sequence, report.status,
      report.reportedAgent ?? null, report.stage ?? null, report.skipReason ?? null, report.details ?? null,
      claim?.step ?? null, claim?.requestRevision ?? null, claim?.outcome ?? null],
  );
  const row = result.rows[0];
  if (!row) throw new Error('External run was not saved');
  if (binding && 'linkId' in binding) await bindWorkflowStep(client, row.id, reporterId, binding);
  else if (binding) await bindWorkflow(client, row.id, reporterId, binding);
  if (claim?.outcome === 'start' && claim.controls) {
    await client.query('INSERT INTO external_worker_controls (run_id, can_stop, lock_label) VALUES ($1, $2, $3)',
      [row.id, claim.controls.stop ?? false, claim.controls.lockLabel ?? null]);
  }
  await appendAudit(client, {
    actor: { type: 'agent', id: reporterId }, eventType: 'external_run.reported',
    subject: { type: 'external_run', id: row.id }, caseId: row.case_id,
    payload: { ...report, ...(claim && { claim }),
      ...(binding && ('linkId' in binding ? { workflowStepId: binding.linkId, linkVersion: binding.version }
        : { connectionId: binding.connectionId, input: { ...binding.input } })),
      lastConfirmedAt: row.last_confirmed_at.toISOString() },
  });
  return row.id;
}

interface Grant {
  id: string;
  reporter_id: string;
  request_revision: number;
  status: ExternalRunStatus;
}

/** Look up the exact revision first, otherwise check the latest owner before advancing the request. */
async function previousStep(
  client: PoolClient, caseId: string, reporterId: string, request: StepClaimRequest,
): Promise<PreviousStep | undefined> {
  const grants = await client.query<Grant>(
    `SELECT id, reporter_id, request_revision, status FROM external_runs
      WHERE case_id = $1 AND claim_step = $2 AND claim_outcome = 'start'
      ORDER BY (request_revision = $3) DESC, request_revision DESC LIMIT 1 FOR SHARE`,
    [caseId, request.step, request.requestRevision],
  );
  const owner = grants.rows[0];
  if (!owner) return undefined;
  if (owner.reporter_id !== reporterId && request.requestRevision > owner.request_revision) {
    throw new PermissionError('Only the original reporter can advance this step');
  }
  return stepEvidence(client, caseId, owner);
}

async function stepEvidence(client: Pool | PoolClient, caseId: string, owner: Grant): Promise<PreviousStep> {
  // A review can move the merge to a later execution. Follow the PR opened by the original
  // attempt, never a case-wide merge, a workflow summary or an unconfirmed executor response.
  const actions = await client.query<{ status: ActionStatus; merged: boolean; written: boolean; cleared: boolean }>(
    `SELECT a.status, p.id IS NOT NULL AND ${confirmedMerge} AS merged,
       a.status = 'executed' AND a.execution_mode = 'real' AND receipt.action_id IS NOT NULL AS written,
       a.status = 'failed' AND CASE WHEN a.type = 'workflow.write' THEN w.reconciled_at IS NOT NULL
         ELSE a.reconciliation IS NOT DISTINCT FROM 'absent' END AS cleared
     FROM actions a
     LEFT JOIN workflow_attempts w ON w.run_id = a.external_run_id
     LEFT JOIN workflow_receipts receipt ON receipt.action_id = a.id
     LEFT JOIN pull_requests p ON p.opened_by_action_id = a.id AND p.case_id = a.case_id
       AND a.status = 'executed' AND a.execution_mode = 'real'
       AND (a.target->>'repo' IS NULL OR a.target->>'repo' = p.repo)
       AND COALESCE(a.target->>'head', a.target->>'branch', p.head) = p.head
     WHERE a.case_id = $1 AND a.external_run_id = $2`,
    [caseId, owner.id],
  );
  return {
    requestRevision: owner.request_revision, status: owner.status,
    merged: actions.rows.some(row => row.merged),
    written: actions.rows.some(row => row.written),
    hasUnresolvedAction: actions.rows.some(row => !row.cleared && row.status !== 'rejected' && row.status !== 'compensated'),
  };
}

/** Use the same evidence and repeat protection as a real claim. Neither projection grants permission. */
export async function stepOutlook(pool: Pool, caseId: string): Promise<StepOutlook[]> {
  const { rows } = await pool.query<Grant & { claim_step: string; control: WorkerControl | null }>(
    `SELECT DISTINCT ON (claim_step) e.*, ${workerControl} AS control FROM external_runs e
     WHERE case_id = $1 AND claim_outcome = 'start' ORDER BY claim_step, request_revision DESC`, [caseId]);
  return Promise.all(rows.map(async row => {
    const evidence = await stepEvidence(pool, caseId, row);
    return {
      runId: row.id, step: row.claim_step, revision: row.request_revision, status: row.status,
      same: stepClaimOutcome(row.request_revision, evidence), next: stepClaimOutcome(row.request_revision + 1, evidence),
      unresolved: evidence.hasUnresolvedAction && !evidence.merged && !evidence.written,
      ...(row.control && { control: row.control }),
    };
  }));
}

/** Advisory only. A scheduled poll can pass over held or already claimed work without creating
 * a case or consuming its one execution ID. Only claimExternalStep under lock grants a start. */
export async function selectExternalStep(pool: Pool, reporterId: string, request: StepSelection, repository?: string) {
  const { step, candidates } = request;
  const { rows } = await pool.query<{
    external_ref: string; case_id: string; held: boolean; owner: Grant | null; resolution_revision: number;
  }>(
    `SELECT c.external_ref, c.id AS case_id, c.resolution_revision, row_to_json(g) AS owner,
       (COALESCE(s.held, false) OR c.status='closed' OR EXISTS (SELECT 1 FROM actions WHERE case_id=c.id
          AND type='clickup.triage.close' AND (status IN ('queued','approved','executing') OR reconciliation='required'))) AS held
     FROM cases c
     LEFT JOIN external_step_controls s ON s.case_id = c.id AND s.step = $3
     LEFT JOIN LATERAL (
       SELECT id, reporter_id, request_revision, status FROM external_runs
       WHERE case_id = c.id AND claim_step = $3 AND claim_outcome = 'start'
       ORDER BY request_revision DESC LIMIT 1
     ) g ON true
     WHERE c.external_ref = ANY($1::text[]) AND c.repository IS NOT DISTINCT FROM $2`,
    [candidates.map(entry => entry.externalRef), repository ?? null, step],
  );
  const cases = new Map(rows.map(row => [row.external_ref, row]));
  for (const [index, candidate] of candidates.entries()) {
    const row = cases.get(candidate.externalRef);
    if (row?.held || (row && candidate.requestRevision < row.resolution_revision)) continue;
    if (!row?.owner) return index;
    const { requestRevision } = candidate;
    if (requestRevision <= row.owner.request_revision || row.owner.reporter_id !== reporterId) continue;
    const evidence = await stepEvidence(pool, row.case_id, row.owner);
    if (stepClaimOutcome(requestRevision, evidence) === 'start') return index;
  }
  return null;
}

async function assertCanStart(client: PoolClient, reporterId: string) {
  // A claim can queue behind a concurrent request after authentication.
  const active = await client.query("SELECT 1 FROM agents WHERE id = $1 AND status = 'active' FOR SHARE", [reporterId]);
  if (!active.rowCount) throw new PermissionError('This reporter is no longer active');
  if ((await getSwitches(client)).halt) throw new ConflictError('Trimtab is halted. No new work can start.');
}

/** Take the same case lock as a claim. A hold affects future grants only, never work already granted. */
export async function changeStepControl(pool: Pool, caseId: string, command: ChangeStepControl, by: Actor) {
  const { step, held, reason, version } = command;
  return withTransaction(pool, async client => {
    const parent = await client.query('SELECT id FROM cases WHERE id = $1 FOR NO KEY UPDATE', [caseId]);
    if (!parent.rowCount) throw new NotFoundError('Case', caseId);
    const grant = await client.query(
      "SELECT 1 FROM external_runs WHERE case_id = $1 AND claim_step = $2 AND claim_outcome = 'start' LIMIT 1",
      [caseId, step],
    );
    if (!grant.rowCount) throw new ConflictError('Only a step that uses claims on this case can be held.');
    const current = await client.query<{ held: boolean; version: number }>(
      'SELECT held, version FROM external_step_controls WHERE case_id = $1 AND step = $2', [caseId, step],
    );
    const prior = current.rows[0] ?? { held: false, version: 0 };
    if (version !== prior.version || held === prior.held) {
      throw new ConflictError('The step changed. Review the current state before trying again.');
    }
    if (!held && (await client.query(
      `SELECT 1 FROM worker_commands cmd JOIN external_runs r ON r.id = cmd.run_id
       WHERE r.case_id = $1 AND r.claim_step = $2 AND cmd.kind = 'release_lock'
         AND cmd.state IN ('requested', 'acknowledged')`, [caseId, step])).rowCount) {
      throw new ConflictError('Wait for the source lock repair outcome before resuming.');
    }
    await client.query(
      `INSERT INTO external_step_controls (case_id, step, held, reason, version) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (case_id, step) DO UPDATE SET held = excluded.held, reason = excluded.reason, version = excluded.version`,
      [caseId, step, held, reason, version + 1],
    );
    const updated = { step, held, reason, version: version + 1 };
    await appendAudit(client, {
      actor: by, eventType: held ? 'external_step.held' : 'external_step.resumed',
      caseId, subject: { type: 'case', id: caseId }, payload: updated,
    });
    return updated;
  });
}

export async function claimExternalStep(
  pool: Pool, caseId: string, reporterId: string, request: StepClaimRequest, binding?: RunBinding,
): Promise<StepClaimResult> {
  return withTransaction(pool, async client => {
    const { executionId, attempt, workflowId, step, requestRevision } = request;
    const previous = await lockExecution(client, caseId, reporterId, executionId, 'claim');
    if (previous && attempt < previous.attempt) throw new ConflictError('This attempt was superseded');
    if (previous?.attempt === attempt) {
      if (previous.claim?.step !== step || previous.claim.requestRevision !== requestRevision ||
          (workflowId && previous.details?.workflowId !== workflowId)) {
        throw new ConflictError('This attempt already exists with different inputs');
      }
      // Only the original grant or refusal carries the observation. Heartbeats cannot change it.
      if (request.source) {
        const same = await client.query(
          `SELECT 1 FROM audit_entries WHERE case_id = $1 AND subject_id = $2 AND event_type = 'external_run.reported'
           AND payload->'claim'->'source' = $3::jsonb LIMIT 1`, [caseId, previous.id, request.source],
        );
        if (!same.rowCount) throw new ConflictError('This attempt already exists with a different source');
      }
      if (previous.claim.outcome !== 'start') return { outcome: previous.claim.outcome };
    }

    const owner = await previousStep(client, caseId, reporterId, request);
    const eligible = stepClaimOutcome(requestRevision, owner);
    if (previous?.attempt === attempt) {
      // Replaying the winning request must never hand out permission to call the worker twice.
      return { outcome: eligible === 'start' ? 'needs_reconciliation' : eligible };
    }
    // Older clients already stop on needs_reconciliation. Keep the specific reason in the report.
    const held = eligible === 'start' && (await client.query(
      'SELECT 1 FROM external_step_controls WHERE case_id = $1 AND step = $2 AND held', [caseId, step],
    )).rowCount !== 0;
    const outcome = held ? 'needs_reconciliation' : eligible;
    if (outcome === 'start') {
      await assertCaseAvailable(client, caseId, requestRevision);
      await assertCanStart(client, reporterId);
    }
    const report: ExternalRunReport = {
      executionId, attempt, sequence: 1, ...(workflowId && { details: { workflowId } }),
      ...(outcome === 'start' ? { status: 'running', stage: binding ? 'Workflow started' : 'Preparing worker' }
        : { status: 'skipped', skipReason: outcome, ...(held && { stage: 'Held by operator' }) }),
    };
    acceptsExternalReport(previous, report);
    const claim = { step, requestRevision, outcome, ...(request.source && { source: request.source }),
      ...(request.controls && { controls: request.controls }) };
    const externalRunId = await saveReport(client, caseId, reporterId, report, claim,
      outcome === 'start' ? binding : undefined);
    return outcome === 'start' ? { outcome, externalRunId } : { outcome };
  });
}

/** A person has checked the worker and the destination. Never free an unresolved effect or reuse a revision. */
export function confirmStopped(pool: Pool, caseId: string, id: string, sequence: number, evidence: string, actor: Actor) {
  return withTransaction(pool, async client => {
    await client.query('SELECT id FROM cases WHERE id = $1 FOR NO KEY UPDATE', [caseId]);
    const current = await client.query<ExternalRunRow>(
      'SELECT * FROM external_run_activity WHERE id = $1 AND case_id = $2 FOR UPDATE', [id, caseId],
    );
    const run = current.rows[0];
    if (!run) throw new NotFoundError('External run', id);
    const guided = await client.query('SELECT 1 FROM workflow_attempts WHERE run_id = $1 AND reconciled_at IS NULL', [id]);
    if (run.sequence !== sequence || run.superseded || !(isExternalRunActive(run.status) || (guided.rowCount && run.status === 'failed'))) {
      throw new ConflictError('The attempt changed. Review the current report before reconciling.');
    }
    const effects = await client.query(
      `SELECT 1 FROM actions WHERE external_run_id = $1 AND status <> 'rejected'
       AND reconciliation IS DISTINCT FROM 'absent'
       AND NOT (type = 'workflow.write' AND status = 'failed' AND
         NOT EXISTS (SELECT 1 FROM workflow_receipts WHERE action_id = actions.id))`, [id]);
    if (effects.rowCount) throw new ConflictError('Reconcile linked actions first. A write might still take effect.');
    if (guided.rowCount) await reconcileGuidedWrite(client, id, actor, evidence);
    await closeUnconfirmedStop(client, caseId, id);
    await client.query('UPDATE workflow_attempts SET reconciled_at = statement_timestamp() WHERE run_id = $1', [id]);
    await client.query("UPDATE external_runs SET status = 'cancelled', stage = 'Confirmed stopped by administrator' WHERE id = $1", [id]);
    await appendAudit(client, {
      actor, eventType: 'external_run.reconciled', caseId, subject: { type: 'external_run', id },
      payload: { evidence, sequence, outcome: 'stopped_without_effect' },
    });
    return { status: 'cancelled' };
  });
}
