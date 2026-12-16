import { randomUUID } from 'node:crypto';
import { caseAcceptsWork } from './case-resolution-store.ts';
import {
  NotFoundError,
  PIPELINE,
  type Actor,
  type ActorType,
  type AuditEntry,
  type CasePipeline,
  type PipelineTrigger,
  type TriggerStatus,
} from '@trimtab/core';
import { appendAudit, getAuditHead, readAudit } from './audit-store.ts';
import { getSwitches } from './switch-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface TriggerRow {
  id: string;
  case_id: string;
  pipeline_version: string;
  rule: string;
  stage: string;
  agent_id: string;
  task: string;
  event: string;
  event_seq: string;
  status: TriggerStatus;
  reason: string | null;
  run_id: string | null;
  propose_type: string | null;
  reviewed_pull: PipelineTrigger['reviewedPull'] | null;
  action_id: string | null;
  created_at: Date;
  updated_at: Date;
}

function toTrigger(row: TriggerRow): PipelineTrigger {
  return {
    id: row.id,
    caseId: row.case_id,
    pipelineVersion: row.pipeline_version,
    rule: row.rule,
    stage: row.stage,
    agentId: row.agent_id,
    task: row.task,
    event: row.event,
    eventSeq: Number(row.event_seq),
    status: row.status,
    reason: row.reason,
    runId: row.run_id,
    ...(row.reviewed_pull ? { reviewedPull: row.reviewed_pull } : {}),
    ...(row.propose_type ? { proposeType: row.propose_type } : {}),
    ...(row.action_id ? { actionId: row.action_id } : {}),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** A rule that fired, before it is stored. */
export interface FiredRule {
  caseId: string;
  pipelineVersion: string;
  rule: string;
  stage: string;
  agentId: string;
  task: string;
  event: string;
  eventSeq: number;
  proposeType?: string | null;
  reviewedPull?: PipelineTrigger['reviewedPull'];
}

const PAUSED = "The case's pipeline is paused";
export const HALTED = 'Trimtab is halted';
export const PIPELINE_PAUSED = 'The pipeline is paused';
const ALREADY_WAITING = 'The same rule is already waiting to start a run on this case';

async function audit(client: PoolClient, eventType: string, trigger: PipelineTrigger, by: Actor = PIPELINE): Promise<void> {
  await appendAudit(client, {
    actor: by,
    eventType,
    subject: { type: 'pipeline_trigger', id: trigger.id },
    caseId: trigger.caseId,
    payload: {
      pipelineVersion: trigger.pipelineVersion,
      rule: trigger.rule,
      event: trigger.event,
      eventSeq: trigger.eventSeq,
      ...(trigger.reviewedPull ? { reviewedPull: trigger.reviewedPull } : {}),
      reason: trigger.reason,
    },
  });
}

async function insertTrigger(client: PoolClient, fired: FiredRule): Promise<void> {
  const state = await client.query<{ paused: boolean; waiting: boolean }>(
    `SELECT c.pipeline_paused_at IS NOT NULL AS paused,
            EXISTS (SELECT 1 FROM pipeline_triggers t WHERE t.case_id = c.id AND t.rule = $2 AND t.status = 'pending') AS waiting
     FROM cases c WHERE c.id = $1 FOR KEY SHARE`,
    [fired.caseId, fired.rule],
  );
  const { paused, waiting } = state.rows[0] ?? { paused: false, waiting: false };
  const switches = await getSwitches(client);
  const reason = !await caseAcceptsWork(client, fired.caseId) ? 'Case closed or awaiting closure'
    : switches.halt ? HALTED : switches.pipeline ? PIPELINE_PAUSED : paused ? PAUSED : waiting && !fired.proposeType ? ALREADY_WAITING : null;
  const inserted = await client.query<TriggerRow>(
    `INSERT INTO pipeline_triggers (id, case_id, pipeline_version, rule, stage, agent_id, task, event, event_seq, status, reason, propose_type, reviewed_pull)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (event_seq, rule) DO NOTHING
     RETURNING *`,
    [
      randomUUID(),
      fired.caseId,
      fired.pipelineVersion,
      fired.rule,
      fired.stage,
      fired.agentId,
      fired.task,
      fired.event,
      fired.eventSeq,
      reason ? 'skipped' : 'pending',
      reason,
      fired.proposeType ?? null,
      fired.reviewedPull ?? null,
    ],
  );
  const row = inserted.rows[0];
  // Pending triggers are audited when they start a run (agent.run_requested names the rule).
  if (row && reason) await audit(client, 'pipeline.trigger_skipped', toTrigger(row));
}

/**
 * Reads the audit entries after the pipeline's cursor, lets `fire` turn them into fired rules, and
 * stores those as triggers, moving the cursor in the same transaction. The cursor row is locked, so
 * two servers never read the same entries. A pipeline starts at the end of the log: history from
 * before it existed is not replayed. Returns how many entries were read.
 */
export async function advancePipeline(
  pool: Pool,
  pipelineId: string,
  fire: (entries: AuditEntry[]) => Promise<FiredRule[]>,
  batchSize = 200,
): Promise<number> {
  const head = (await getAuditHead(pool))?.seq ?? 0;
  await pool.query('INSERT INTO audit_cursors (reader, last_seq) VALUES ($1, $2) ON CONFLICT (reader) DO NOTHING', [pipelineId, head]);
  return withTransaction(pool, async (client) => {
    const cursor = await client.query<{ last_seq: string }>('SELECT last_seq FROM audit_cursors WHERE reader = $1 FOR UPDATE', [pipelineId]);
    const lastSeq = Number(cursor.rows[0]?.last_seq ?? head);
    const entries = await readAudit(client, { afterSeq: lastSeq, limit: batchSize });
    if (entries.length === 0) return 0;
    for (const fired of await fire(entries)) await insertTrigger(client, fired);
    await client.query('UPDATE audit_cursors SET last_seq = $2, updated_at = now() WHERE reader = $1', [
      pipelineId,
      entries.at(-1)?.seq ?? lastSeq,
    ]);
    return entries.length;
  });
}

/** Triggers waiting to start a run, oldest first. */
export async function listPendingTriggers(pool: Pool): Promise<PipelineTrigger[]> {
  const result = await pool.query<TriggerRow>(`SELECT * FROM pipeline_triggers WHERE status = 'pending' ORDER BY created_at, event_seq, id`);
  return result.rows.map(toTrigger);
}

export async function markTriggerStarted(pool: Pool, id: string, runId: string): Promise<void> {
  await pool.query(`UPDATE pipeline_triggers SET status = 'started', run_id = $2, updated_at = now() WHERE id = $1 AND status = 'pending'`, [
    id,
    runId,
  ]);
}

/** Marks a deterministic action-proposing trigger as started once it has proposed its governed action. */
export async function markTriggerProposed(pool: Pool, id: string, actionId: string): Promise<void> {
  await pool.query(`UPDATE pipeline_triggers SET status = 'started', action_id = $2, updated_at = now() WHERE id = $1 AND status = 'pending'`, [
    id,
    actionId,
  ]);
}

/** Gives up on a pending trigger, audited as `pipeline.trigger_skipped` with the reason. */
export async function skipTrigger(pool: Pool, id: string, reason: string): Promise<void> {
  await withTransaction(pool, async (client) => {
    const updated = await client.query<TriggerRow>(
      `UPDATE pipeline_triggers SET status = 'skipped', reason = $2, updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING *`,
      [id, reason],
    );
    const row = updated.rows[0];
    if (row) await audit(client, 'pipeline.trigger_skipped', toTrigger(row));
  });
}

/**
 * Pauses or resumes a case's pipeline, audited as `pipeline.paused` / `pipeline.resumed`. Pausing
 * also skips the case's pending triggers: resuming doesn't replay what happened in between.
 */
export async function setCasePipelinePaused(pool: Pool, caseId: string, paused: boolean, by: Actor): Promise<void> {
  await withTransaction(pool, async (client) => {
    const current = await client.query<{ paused: boolean }>('SELECT pipeline_paused_at IS NOT NULL AS paused FROM cases WHERE id = $1 FOR UPDATE', [
      caseId,
    ]);
    if (!current.rows[0]) throw new NotFoundError('Case', caseId);
    if (current.rows[0].paused === paused) return;
    await client.query(
      `UPDATE cases SET pipeline_paused_at = CASE WHEN $2 THEN now() END,
                        pipeline_paused_by_type = CASE WHEN $2 THEN $3 END,
                        pipeline_paused_by_id = CASE WHEN $2 THEN $4 END
       WHERE id = $1`,
      [caseId, paused, by.type, by.id],
    );
    if (paused) {
      const skipped = await client.query<TriggerRow>(
        `UPDATE pipeline_triggers SET status = 'skipped', reason = $2, updated_at = now()
         WHERE case_id = $1 AND status = 'pending' RETURNING *`,
        [caseId, PAUSED],
      );
      for (const row of skipped.rows) await audit(client, 'pipeline.trigger_skipped', toTrigger(row), by);
    }
    await appendAudit(client, {
      actor: by,
      eventType: paused ? 'pipeline.paused' : 'pipeline.resumed',
      subject: { type: 'case', id: caseId },
      caseId,
      payload: {},
    });
  });
}

/** The case's stage, whether its pipeline is paused, and its triggers, newest first. */
export async function getCasePipeline(pool: Pool, caseId: string): Promise<CasePipeline> {
  const caseRow = await pool.query<{
    pipeline_paused_at: Date | null;
    pipeline_paused_by_type: ActorType | null;
    pipeline_paused_by_id: string | null;
  }>('SELECT pipeline_paused_at, pipeline_paused_by_type, pipeline_paused_by_id FROM cases WHERE id = $1', [caseId]);
  const state = caseRow.rows[0];
  if (!state) throw new NotFoundError('Case', caseId);
  const triggers = (
    await pool.query<TriggerRow>('SELECT * FROM pipeline_triggers WHERE case_id = $1 ORDER BY created_at DESC, event_seq DESC, id', [caseId])
  ).rows.map(toTrigger);
  return {
    stage: triggers.find((trigger) => trigger.status === 'started')?.stage ?? null,
    paused:
      state.pipeline_paused_at && state.pipeline_paused_by_type && state.pipeline_paused_by_id
        ? { by: { type: state.pipeline_paused_by_type, id: state.pipeline_paused_by_id }, at: state.pipeline_paused_at.toISOString() }
        : null,
    triggers,
  };
}
