import { createHash, randomUUID } from 'node:crypto';
import {
  assertTransition,
  caseReference,
  ConflictError,
  evidenceHash,
  EXECUTOR,
  NotFoundError,
  PermissionError,
  POLICY_ENGINE,
  TRIAGE_CLOSE,
  redactSensitiveText,
  stricterTier,
  type Action,
  type ActionStatus,
  type Actor,
  type Case,
  type CaseStatus,
  type CaseSummary,
  type DecisionChannel,
  type GuardrailFinding,
  type JsonObject,
  type RiskTier,
  type Role,
} from '@trimtab/core';
import { toAction, type ActionRow } from './action-row.ts';
import { appendAudit } from './audit-store.ts';
import { assertCaseAvailable, checkCloseTarget } from './case-resolution-store.ts';
import { enqueueNotices, type NoticeTargets } from './followup-store.ts';
import { assertExternalRunOwner } from './external-run-store.ts';
import { externalRunOrigin } from './external-run-origin.ts';
import { workerControl } from './worker-command-store.ts';
import { assertStepWrite } from './workflow-step-store.ts';
import { caseDelivery, releaseFields, type ReleaseRow } from './release-status.ts';
import { getSwitches } from './switch-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface CaseRow {
  repository: string | null;
  id: string;
  number: string;
  title: string;
  source: string | null;
  external_ref: string | null;
  url: string | null;
  status: CaseStatus;
  ticket_observation: Case['ticket'] | null;
  ticket_issue: string | null;
  unconfirmed_callback?: Case['unconfirmedCallback'] | null;
  resolution: Case['resolution'] | null;
  resolution_revision: number;
  created_at: Date;
}

const UNCONFIRMED_CALLBACK_SQL = `(SELECT json_build_object('actionId', cb.subject_id, 'actionType', coalesce(a.type, 'action'), 'at', cb.occurred_at)
  FROM audit_entries cb
  LEFT JOIN actions a ON a.id::text = cb.subject_id
  WHERE cb.case_id = c.id
    AND cb.event_type = 'callback.unconfirmed'
    AND c.status = 'open'
    AND NOT EXISTS (
      SELECT 1 FROM audit_entries later
      WHERE later.case_id = c.id AND later.seq > cb.seq
        AND (
          (later.event_type = 'callback.sent' AND later.subject_id = cb.subject_id)
          OR later.event_type IN ('pull_request.updated', 'pull_request.merged', 'pull_request.closed', 'agent.run_requested', 'agent.run_started')
        )
    )
  ORDER BY cb.seq DESC LIMIT 1)`;

function toCase(row: CaseRow): Case {
  return {
    ...(row.repository && { repository: row.repository }),
    id: row.id,
    number: Number(row.number),
    title: row.title,
    source: row.source,
    externalRef: row.external_ref,
    url: row.url,
    status: row.status,
    ...(row.ticket_observation && { ticket: row.ticket_observation }),
    ...(row.ticket_issue && { ticketIssue: row.ticket_issue }),
    ...(row.unconfirmed_callback && {
      unconfirmedCallback: {
        ...row.unconfirmed_callback,
        at: new Date(row.unconfirmed_callback.at).toISOString(),
      },
    }),
    ...(row.resolution && { resolution: row.resolution }),
    ...(row.resolution_revision > 1 && { requestRevision: row.resolution_revision }),
    createdAt: row.created_at.toISOString(),
  };
}

export interface OpenCaseInput {
  repository?: string;
  title: string;
  source?: string | null;
  externalRef?: string | null;
  url?: string | null;
  /** Optional initial task brief or issue body stored as the case's opening message. */
  description?: string | null;
  /** Display name or external login for the opening brief author. */
  authorName?: string | null;
  /** Deterministic message ID for idempotent ingress (e.g. a GitHub issue). */
  briefMessageId?: string | null;
  briefSentAt?: Date | null;
  openedBy: Actor;
}

/** A case and whether this call opened it or found it by its external reference. */
export interface OpenedCase {
  case: Case;
  created: boolean;
}

/** Inserts and audits a case inside a running transaction, for callers that store more with it. */
export async function insertCase(client: PoolClient, input: OpenCaseInput): Promise<Case> {
  const inserted = await client.query<CaseRow>(
    'INSERT INTO cases (id, title, source, external_ref, url, repository) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [randomUUID(), redactSensitiveText(input.title), input.source ?? null, input.externalRef ?? null, input.url ?? null, input.repository ?? null],
  );
  const created = toCase(inserted.rows[0]!);
  const description = redactSensitiveText(input.description?.trim() ?? '');
  const descriptionSha256 = description ? createHash('sha256').update(description, 'utf8').digest('hex') : null;
  if (description) {
    await client.query(
      `INSERT INTO messages (id, case_id, direction, message_id, in_reply_to, "references", from_address, from_name,
                             to_addresses, subject, text_body, sent_at)
       VALUES ($1, $2, 'in', $3, NULL, '{}', $4, $5, '{}', $6, $7, $8)
       ON CONFLICT (message_id) DO NOTHING`,
      [
        randomUUID(),
        created.id,
        input.briefMessageId ?? `case:${created.id}:brief`,
        input.authorName ? redactSensitiveText(input.authorName) : input.openedBy.id,
        input.authorName ? redactSensitiveText(input.authorName) : null,
        created.title,
        description,
        input.briefSentAt ?? new Date(created.createdAt),
      ],
    );
  }
  await appendAudit(client, {
    actor: input.openedBy,
    eventType: 'case.opened',
    subject: { type: 'case', id: created.id },
    caseId: created.id,
    payload: {
      title: created.title,
      ...(created.repository && { repository: created.repository }),
      source: created.source,
      number: created.number,
      externalRef: created.externalRef,
      url: created.url,
      ...(descriptionSha256 ? { descriptionSha256 } : {}),
    },
  });
  return created;
}

/**
 * Opens a case, or with an external reference returns the case that already has it. Finding one
 * changes nothing and writes no audit entry. Two callers with the same new reference at once are
 * serialized by a lock on that reference, so only one case is opened.
 */
export async function openCase(pool: Pool, input: OpenCaseInput): Promise<OpenedCase> {
  return withTransaction(pool, async (client) => {
    if (input.externalRef) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':case:' || $1))",
        [JSON.stringify([input.repository, input.externalRef])]);
      const found = await client.query<CaseRow>('SELECT * FROM cases WHERE external_ref = $1 AND repository IS NOT DISTINCT FROM $2',
        [input.externalRef, input.repository ?? null]);
      if (found.rows[0]) return { case: toCase(found.rows[0]), created: false };
    }
    return { case: await insertCase(client, input), created: true };
  });
}

export async function findCaseByNumber(pool: Pool | PoolClient, number: number): Promise<Case | null> {
  const result = await pool.query<CaseRow>('SELECT * FROM cases WHERE number = $1', [number]);
  const row = result.rows[0];
  return row ? toCase(row) : null;
}

export async function getCase(pool: Pool | PoolClient, id: string): Promise<Case> {
  const result = await pool.query<CaseRow>(
    `SELECT c.*, ${UNCONFIRMED_CALLBACK_SQL} AS unconfirmed_callback FROM cases c WHERE c.id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Case', id);
  return toCase(row);
}

/** The external reference and the grant must outlive a workflow retry. Lock the parent before checking. */
async function assertNoClaims(client: PoolClient, id: string) {
  const grants = await client.query("SELECT 1 FROM external_runs WHERE case_id = $1 AND claim_outcome = 'start' LIMIT 1", [id]);
  if (grants.rowCount) throw new ConflictError('Keep this case and its reference for repeat protection and reconciliation.');
}

/** Updates a case's external ticket reference and/or web URL, audited as `case.updated`. */
export async function updateCaseLink(
  pool: Pool,
  id: string,
  input: { externalRef?: string | null; url?: string | null },
  by: Actor,
): Promise<Case> {
  return withTransaction(pool, async (client) => {
    const existing = await client.query<CaseRow>('SELECT * FROM cases WHERE id = $1 FOR UPDATE', [id]);
    const current = existing.rows[0];
    if (!current) throw new NotFoundError('Case', id);
    const nextRef = input.externalRef !== undefined ? (input.externalRef?.trim() || null) : current.external_ref;
    if (nextRef !== current.external_ref && current.external_ref) await assertNoClaims(client, id);
    const nextUrl = input.url !== undefined ? (input.url?.trim() || null) : current.url;
    await assertCaseAvailable(client, id);
    const updated = await client.query<CaseRow>(
      `UPDATE cases SET external_ref = $2, url = $3,
        ticket_observation=CASE WHEN external_ref IS NOT DISTINCT FROM $2 THEN ticket_observation END,
        ticket_issue=CASE WHEN external_ref IS NOT DISTINCT FROM $2 THEN ticket_issue END,
        revision_started_at=CASE WHEN external_ref IS DISTINCT FROM $2 THEN clock_timestamp() ELSE revision_started_at END
        WHERE id = $1 RETURNING *`,
      [id, nextRef, nextUrl],
    );
    const result = toCase(updated.rows[0]!);
    await appendAudit(client, {
      actor: by,
      eventType: 'case.updated',
      subject: { type: 'case', id },
      caseId: id,
      payload: {
        externalRef: result.externalRef,
        url: result.url,
      },
    });
    return result;
  });
}

export interface RestartCaseResult {
  case: Case;
  rejectedQueuedCount: number;
  skippedTriggersCount: number;
}

/**
 * Resets a case's operational workflow state for a clean restart: clears any case pipeline pause,
 * skips pending pipeline triggers, optionally rejects queued actions (invalidating emailed codes),
 * and records `case.restarted` in the audit log.
 */
export async function restartCase(
  pool: Pool,
  id: string,
  by: Actor,
  options: { clearQueued?: boolean } = {},
): Promise<RestartCaseResult> {
  const clearQueued = options.clearQueued !== false;
  return withTransaction(pool, async (client) => {
    await client.query('SELECT id FROM cases WHERE id = $1 FOR UPDATE', [id]);
    const found = await getCase(client, id);
    await assertCaseAvailable(client, id);

    await client.query(
      'UPDATE cases SET pipeline_paused_at = NULL, pipeline_paused_by_type = NULL, pipeline_paused_by_id = NULL WHERE id = $1',
      [id],
    );

    const skipped = await client.query<{ id: string }>(
      `UPDATE pipeline_triggers
          SET status = 'skipped', reason = 'Case restarted by admin', updated_at = now()
        WHERE case_id = $1 AND status = 'pending'
        RETURNING id`,
      [id],
    );

    let rejectedQueuedCount = 0;
    if (clearQueued) {
      const queued = await client.query<ActionRow>(
        `UPDATE actions
            SET status = 'rejected',
                decided_by_type = $2,
                decided_by_id = $3,
                decided_at = now(),
                decision_comment = 'Case restarted by admin',
                updated_at = now()
          WHERE case_id = $1 AND status = 'queued'
          RETURNING *`,
        [id, by.type, by.id],
      );
      if (queued.rows.length > 0) {
        const ids = queued.rows.map((row) => row.id);
        await client.query('DELETE FROM approval_requests WHERE action_id = ANY($1::uuid[])', [ids]);
        for (const row of queued.rows) {
          await appendAudit(client, {
            actor: by,
            eventType: 'action.rejected',
            subject: { type: 'action', id: row.id },
            caseId: id,
            policyVersion: row.policy_version,
            payload: { type: row.type, agentId: row.agent_id, comment: 'Case restarted by admin', channel: 'console' },
          });
        }
        rejectedQueuedCount = queued.rows.length;
      }
    }

    await appendAudit(client, {
      actor: by,
      eventType: 'case.restarted',
      subject: { type: 'case', id },
      caseId: id,
      payload: {
        number: found.number,
        title: found.title,
        rejectedQueuedCount,
        skippedTriggersCount: skipped.rows.length,
      },
    });

    return { case: found, rejectedQueuedCount, skippedTriggersCount: skipped.rows.length };
  });
}

export interface DeleteCaseOptions {
  /**
   * Explicitly discard external step claims for CLI recovery or discarding test cases after
   * removing the ticket from external pollers. Recorded in the `case.deleted` audit entry.
   */
  forceReason?: string;
}

export interface DeleteCaseResult {
  id: string;
  number: number;
  title: string;
  deletedActions: number;
  deletedRuns: number;
  deletedMessages: number;
  discardedClaims?: number;
}

/**
 * Deletes a case and its operational rows (actions, runs, messages, pull requests, triggers, outbox)
 * while preserving the append-only audit log and recording a `case.deleted` entry in the same transaction.
 * Refuses cases that activated a policy version.
 */
export async function deleteCase(
  pool: Pool,
  id: string,
  by: Actor,
  options: DeleteCaseOptions = {},
): Promise<DeleteCaseResult> {
  return withTransaction(pool, async (client) => {
    await client.query('SELECT id FROM cases WHERE id = $1 FOR UPDATE', [id]);
    const found = await getCase(client, id);
    const pendingClosure = await client.query(
      `SELECT 1 FROM actions WHERE case_id = $1 AND type = $2
         AND (status IN ('queued', 'approved', 'executing') OR reconciliation = 'required') LIMIT 1`,
      [id, TRIAGE_CLOSE],
    );
    if (pendingClosure.rowCount) {
      throw new ConflictError('A ticket closure is still in flight or unconfirmed for this case.');
    }
    const policyLink = await client.query(
      `SELECT 1 FROM policy_versions pv JOIN actions a ON a.id = pv.action_id WHERE a.case_id = $1 LIMIT 1`,
      [id],
    );
    if (policyLink.rowCount) {
      throw new ConflictError('This case activated a policy version and cannot be deleted');
    }
    const forceReason = options.forceReason?.trim();
    let discardedClaims = 0;
    if (forceReason) {
      const claimed = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM external_runs WHERE case_id = $1 AND claim_outcome = 'start'",
        [id],
      );
      discardedClaims = claimed.rows[0]?.count ?? 0;
    } else {
      await assertNoClaims(client, id);
    }

    await client.query('DELETE FROM outbox WHERE case_id = $1', [id]);
    await client.query('DELETE FROM approval_requests WHERE action_id IN (SELECT id FROM actions WHERE case_id = $1)', [id]);
    await client.query('DELETE FROM pull_request_events WHERE pull_request_id IN (SELECT id FROM pull_requests WHERE case_id = $1)', [id]);
    await client.query('DELETE FROM pull_requests WHERE case_id = $1', [id]);
    await client.query('DELETE FROM pipeline_triggers WHERE case_id = $1', [id]);
    const deletedActions = (await client.query('DELETE FROM actions WHERE case_id = $1', [id])).rowCount ?? 0;
    const deletedRuns = (await client.query('DELETE FROM agent_runs WHERE case_id = $1', [id])).rowCount ?? 0;
    const deletedMessages = (await client.query('DELETE FROM messages WHERE case_id = $1', [id])).rowCount ?? 0;
    await client.query('DELETE FROM cases WHERE id = $1', [id]);

    await appendAudit(client, {
      actor: by,
      eventType: 'case.deleted',
      subject: { type: 'case', id },
      caseId: id,
      payload: {
        number: found.number,
        title: found.title,
        source: found.source,
        externalRef: found.externalRef,
        deletedActions,
        deletedRuns,
        deletedMessages,
        ...(forceReason ? { forced: true, reason: forceReason, discardedClaims } : {}),
      },
    });

    return {
      id,
      number: found.number,
      title: found.title,
      deletedActions,
      deletedRuns,
      deletedMessages,
      ...(forceReason ? { discardedClaims } : {}),
    };
  });
}

interface CaseSummaryRow extends CaseRow, ReleaseRow {
  changes_requested: boolean;
  ticket_close: CaseSummary['ticketClose'] | null;
  attention: NonNullable<CaseSummary['attention']>;
  action_count: string;
  failed_count: string;
  latest_run: CaseSummary['latestRun'];
  external_runs: CaseSummary['externalRuns'];
  queued_count: string;
  last_activity_at: Date;
  stage: string | null;
  pipeline_paused_at: Date | null;
  held_steps: string[];
}

/** Rank before expanding the summaries. A long approval wait must survive a busy day on other cases. */
export async function listCases(pool: Pool, limit = 100, releaseRepo?: string, repositories?: readonly string[]): Promise<CaseSummary[]> {
  const result = await pool.query<CaseSummaryRow>(
    `WITH activity AS (
       SELECT c.id, count(a.id) AS action_count,
              count(a.id) FILTER (WHERE a.status = 'failed') AS failed_count,
              count(a.id) FILTER (WHERE a.status = 'queued') AS queued_count,
              greatest(c.created_at, c.revision_started_at, max(a.updated_at),
                (SELECT max(last_confirmed_at) FROM external_run_activity WHERE case_id = c.id AND NOT superseded AND status <> 'skipped'),
                (SELECT coalesce(finished_at, started_at, created_at) FROM agent_runs
                   WHERE case_id = c.id ORDER BY created_at DESC, id LIMIT 1),
                (SELECT max(updated_at) FROM pull_requests WHERE case_id = c.id)) AS last_activity_at
       FROM cases c LEFT JOIN actions a ON a.case_id = c.id
       WHERE $3::text[] IS NULL OR c.repository = ANY($3)
       GROUP BY c.id
     ), ranked AS (
       SELECT activity.*, row_number() OVER (ORDER BY last_activity_at DESC, id) AS position,
         (SELECT count(*) FROM (
            SELECT DISTINCT ON (v.recorded_by_type, v.recorded_by_id, v.kind, v.external_run_id, v.run_id) v.status
            FROM verification_artifacts v
            WHERE v.case_id = activity.id AND v.status IN ('passed', 'failed')
              AND (v.external_run_id IS NULL OR EXISTS (SELECT 1 FROM external_run_activity r
                WHERE r.id = v.external_run_id AND NOT r.superseded))
              AND (v.run_id IS NULL OR v.run_id = (SELECT id FROM agent_runs WHERE case_id = activity.id
                ORDER BY created_at DESC, id LIMIT 1))
            ORDER BY v.recorded_by_type, v.recorded_by_id, v.kind, v.external_run_id, v.run_id, v.created_at DESC, v.id DESC
          ) checks WHERE checks.status = 'failed') AS failed_checks
       FROM activity
     )
     SELECT c.*, ${UNCONFIRMED_CALLBACK_SQL} AS unconfirmed_callback,
       ranked.action_count, ranked.failed_count, ranked.queued_count, ranked.last_activity_at,
       (EXISTS (SELECT 1 FROM pull_request_changes WHERE case_id=c.id) OR
        EXISTS (SELECT 1 FROM pull_requests WHERE case_id=c.id AND state='open' AND review_status='changes_requested')) AS changes_requested,
       (SELECT json_build_object('status', status, 'updatedAt', updated_at,
          'uncertain', coalesce(reconciliation='required', false)) FROM actions
          WHERE case_id=c.id AND type='clickup.triage.close' AND created_at>=c.revision_started_at
          ORDER BY created_at DESC LIMIT 1) AS ticket_close,
       json_build_object('failedChecks', ranked.failed_checks,
         'nextDecisionId', (SELECT id FROM actions WHERE case_id = c.id AND status = 'queued' ORDER BY created_at, id LIMIT 1),
         'cost', (SELECT json_build_object('usd', COALESCE(sum(cost), 0), 'measured', count(cost),
             'attempts', count(*), 'incomplete', count(cost) < count(*) OR COALESCE(bool_or(active), false))
           FROM (SELECT cost_usd AS cost, status = 'running' AS active FROM agent_runs
                   WHERE case_id = c.id AND started_at IS NOT NULL
                 UNION ALL
                 SELECT (details->>'costUsd')::numeric, status IN ('running','waiting') FROM external_runs
                   WHERE case_id = c.id AND started_at IS NOT NULL) measured)) AS attention,
       ARRAY(SELECT step FROM external_step_controls WHERE case_id = c.id AND held ORDER BY step) AS held_steps,
       (SELECT json_build_object('id', r.id, 'agentId', r.agent_id, 'status', r.status,
                 'startedBy', json_build_object('type', r.started_by_type, 'id', r.started_by_id),
                 'runtime', r.runtime, 'model', r.model,
                 'trigger', CASE WHEN r.trigger_rule IS NOT NULL THEN
                   json_build_object('rule', r.trigger_rule, 'pipelineVersion', r.pipeline_version) END,
                 'createdAt', r.created_at, 'startedAt', r.started_at, 'finishedAt', r.finished_at, 'stage', t.stage)
          FROM agent_runs r LEFT JOIN pipeline_triggers t ON t.case_id = r.case_id AND t.run_id = r.id
          WHERE r.case_id = c.id ORDER BY r.created_at DESC, r.id LIMIT 1) AS latest_run,
       ARRAY(SELECT json_build_object('id', e.id, 'reporterId', e.reporter_id, 'reportedAgent', e.reported_agent,
                 'claim', CASE WHEN e.claim_step IS NOT NULL THEN json_build_object('step', e.claim_step,
                   'requestRevision', e.request_revision, 'outcome', e.claim_outcome) END,
                 'origin', ${externalRunOrigin},
                 'control', ${workerControl},
                 'executionId', e.execution_id, 'attempt', e.attempt, 'status', e.status, 'stage', e.stage,
                 'startedAt', e.started_at, 'lastConfirmedAt', e.last_confirmed_at,
                 'details', json_strip_nulls(json_build_object('workflowId', e.details->>'workflowId',
                   'runtime', e.details->>'runtime', 'model', e.details->>'model')))
               FROM (SELECT * FROM external_run_activity WHERE case_id = c.id AND NOT superseded AND status IN ('running', 'waiting')
                     UNION ALL
                     (SELECT * FROM external_run_activity WHERE case_id = c.id AND NOT superseded AND status IN ('succeeded', 'failed', 'cancelled')
                       ORDER BY last_confirmed_at DESC, id LIMIT 1)) e
               ORDER BY e.last_confirmed_at DESC, e.id) AS external_runs,
       (SELECT t.stage FROM pipeline_triggers t
          WHERE t.case_id = c.id AND t.status = 'started' ORDER BY t.created_at DESC, t.event_seq DESC, t.id LIMIT 1) AS stage,
       ${releaseFields}
     FROM ranked JOIN cases c ON c.id = ranked.id
     WHERE ranked.position <= $1
        OR c.ticket_issue IS NOT NULL OR ((c.ticket_observation->>'terminal')::boolean <> (c.status='closed'))
        OR ranked.queued_count > 0
        OR (c.status <> 'closed' AND (ranked.failed_checks > 0 OR ranked.failed_count > 0))
        OR c.pipeline_paused_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM external_step_controls WHERE case_id = c.id AND held)
        OR EXISTS (SELECT 1 FROM agent_runs WHERE case_id = c.id AND status IN ('queued', 'running'))
        OR EXISTS (SELECT 1 FROM external_run_activity WHERE case_id = c.id AND NOT superseded AND status IN ('running', 'waiting'))
     ORDER BY ranked.position`,
    [limit, releaseRepo, repositories],
  );
  return result.rows.map((row) => ({
    ...toCase(row),
    ...(row.changes_requested && { changesRequested: true }),
    ...(row.ticket_close && { ticketClose: row.ticket_close }),
    attention: row.attention,
    actionCount: Number(row.action_count),
    latestRun: row.latest_run && {
      ...row.latest_run,
      createdAt: new Date(row.latest_run.createdAt).toISOString(),
      startedAt: row.latest_run.startedAt && new Date(row.latest_run.startedAt).toISOString(),
      finishedAt: row.latest_run.finishedAt && new Date(row.latest_run.finishedAt).toISOString(),
    },
    externalRuns: row.external_runs.map(run => ({
      ...run, claim: run.claim ?? undefined, origin: run.origin ?? undefined, control: run.control ?? undefined,
      startedAt: run.startedAt && new Date(run.startedAt).toISOString(),
      lastConfirmedAt: new Date(run.lastConfirmedAt).toISOString(),
    })),
    delivery: caseDelivery(row, releaseRepo),
    failedCount: Number(row.failed_count),
    queuedCount: Number(row.queued_count),
    lastActivityAt: row.last_activity_at.toISOString(),
    stage: row.stage,
    pipelinePaused: row.pipeline_paused_at !== null,
    heldSteps: row.held_steps,
  }));
}

/** A deterministic trigger can be retried after a crash between proposal and acknowledgement. */
export async function existingMerge(pool: Pool, triggerId: string, caseId: string, target: JsonObject): Promise<string | null> {
  const result = await pool.query<{ id: string }>(
    `SELECT id FROM actions WHERE proposal_trigger_id = $1 OR
      (case_id = $2 AND type = 'pr.merge' AND status IN ('queued', 'approved', 'executing', 'executed')
       AND target->>'repo' = $3 AND target->>'pr' = $4 AND target->>'base' = $5 AND target->>'headSha' = $6)
      OR (case_id=$2 AND type='github.pr.merge' AND status IN ('queued','approved','executing','executed')
        AND target->>'repo'=$3 AND target->>'pr'=$4 AND payload->>'commit'=$6)
     LIMIT 1`,
    [triggerId, caseId, target.repo, target.pr, target.base, target.headSha],
  );
  return result.rows[0]?.id ?? null;
}

/** Whether a merge for this exact PR commit is already queued, authorized, running, or completed. */
export async function existingMergeForPull(
  pool: Pool,
  caseId: string,
  target: { repo: string; pr: number; base: string; headSha: string },
): Promise<string | null> {
  const result = await pool.query<{ id: string }>(
    `SELECT id FROM actions WHERE
      (case_id = $1 AND type = 'pr.merge' AND status IN ('queued', 'approved', 'executing', 'executed')
       AND target->>'repo' = $2 AND target->>'pr' = $3 AND target->>'base' = $4 AND target->>'headSha' = $5)
      OR (case_id = $1 AND type = 'github.pr.merge' AND status IN ('queued', 'approved', 'executing', 'executed')
       AND target->>'repo' = $2 AND target->>'pr' = $3 AND payload->>'commit' = $5)
     LIMIT 1`,
    [caseId, target.repo, String(target.pr), target.base, target.headSha],
  );
  return result.rows[0]?.id ?? null;
}

export interface ProposeActionInput {
  /** Internal deterministic pipeline proposals only. */
  proposalTriggerId?: string;
  caseId: string;
  agentId: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  /** The run the agent proposes from (ADR 0010): the action must belong to that run's case. */
  runId?: string | null;
  /** The person Trimtab proposes it for (undoing, ADR 0017); recorded as the proposal's actor. */
  requestedBy?: Actor | null;
  /** Where to report back once it is decided and carried out (ADR 0024); kept out of the action itself. */
  callbackUrl?: string | null;
  externalRunId?: string;
  retry?: { keyHash: string; inputHash: string };
}

/** A `repeat` circuit breaker that applies to the proposal's type (ADR 0015). */
export interface RepeatBreaker {
  name: string;
  /** Trips when the same action is proposed this many times... */
  count: number;
  /** ...within this many minutes. */
  minutes: number;
  reason: string;
}

export interface ProposalResult {
  action: Action;
  replayed?: true;
  /** The repeat breaker this proposal tripped; the action is then held for a person. */
  tripped: RepeatBreaker | null;
}

/** What the policy engine decided. Structurally the same as @trimtab/policy's Evaluation. */
export interface ActionEvaluation {
  tier: RiskTier;
  decision: 'allow' | 'queue' | 'deny';
  reason: string;
  rule: string;
  /** What made the decision stricter than the rule's: a missing capability, an exceeded budget, a halt, a breaker, or a guardrail. */
  limitedBy: 'capability' | 'budget' | 'halt' | 'breaker' | 'guardrail' | null;
  policyVersion: string;
  /** Redacted secret/PII guardrail findings recorded on action.evaluated (never contains raw secrets). */
  guardrailFindings?: GuardrailFinding[];
  /** Only blocked proposals substitute filtered input. Never rewrite a target that can execute. */
  redactedInput?: { target: JsonObject; payload: JsonObject };
}

/**
 * How the policy rates one proposal. Built inside the proposal's transaction, so the caller rates
 * with the policy that is active there (ADR 0018).
 */
export interface ProposalRating {
  notices?: NoticeTargets;
  /** Free text filtered using the same policy version that rates the action. */
  rationale: { reason: string; compensation: JsonObject | null };
  requiresTwo?: boolean;
  evidence?: ReplayFacts['evidence'];
  /** The policy's decision, given the agent's recent usage (counted under its lock). */
  rate(usage: RecentUsage): ActionEvaluation;
  /** The policy's repeat breakers that apply to the proposal's type. */
  repeatBreakers: readonly RepeatBreaker[];
  /**
   * When true (Shadow Mode, Phase 9.3), actions that would be queued or denied still proceed
   * (unless Trimtab is halted) while recording the would-be decision and breaker trip in the audit log.
   */
  shadow?: boolean;
}

const STATUS_FOR_DECISION: Record<ActionEvaluation['decision'], ActionStatus> = {
  allow: 'approved',
  queue: 'queued',
  deny: 'rejected',
};

/** While Trimtab is halted (ADR 0014), what the policy would allow waits for a person instead. */
async function heldWhileHalted(client: PoolClient, evaluation: ActionEvaluation): Promise<ActionEvaluation> {
  if (evaluation.decision !== 'allow') return evaluation;
  const halt = (await getSwitches(client)).halt;
  if (!halt) return evaluation;
  return { ...evaluation, decision: 'queue', limitedBy: 'halt', reason: `Trimtab is halted (${halt.reason}); ${evaluation.reason}` };
}

/**
 * Counts how often the agent proposed this very action (type, target and payload; jsonb compares
 * content, not formatting) within each repeat breaker's window. The first breaker this proposal
 * reaches holds it for a person. Runs under the agent's lock, so concurrent proposals count each other.
 */
async function checkRepeats(
  client: PoolClient,
  input: ProposeActionInput,
  breakers: readonly RepeatBreaker[],
  evaluation: ActionEvaluation,
): Promise<{ evaluation: ActionEvaluation; tripped: RepeatBreaker | null }> {
  for (const breaker of breakers) {
    const earlier = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM actions
       WHERE agent_id = $1 AND type = $2 AND target = $3::jsonb AND payload = $4::jsonb
         AND created_at > now() - make_interval(mins => $5)`,
      [input.agentId, input.type, JSON.stringify(input.target), JSON.stringify(input.payload), breaker.minutes],
    );
    if (Number(earlier.rows[0]?.count ?? 0) + 1 < breaker.count) continue;
    const held: ActionEvaluation = {
      ...evaluation,
      decision: evaluation.decision === 'deny' ? 'deny' : 'queue',
      limitedBy: 'breaker',
      reason: `Circuit breaker ${breaker.name}: ${breaker.reason}`,
    };
    return { evaluation: held, tripped: breaker };
  }
  return { evaluation, tripped: null };
}

/** A run token only works for its own case, and only while the run is running. */
async function assertRunMayPropose(client: PoolClient, runId: string, agentId: string, caseId: string): Promise<void> {
  const result = await client.query<{ case_id: string; agent_id: string; status: string; number: string }>(
    `SELECT r.case_id, r.agent_id, r.status, c.number FROM agent_runs r JOIN cases c ON c.id = r.case_id WHERE r.id = $1 FOR SHARE OF r`,
    [runId],
  );
  const run = result.rows[0];
  if (!run || run.agent_id !== agentId) throw new PermissionError(`Run ${runId} is not a run of agent ${agentId}`);
  if (run.status !== 'running') throw new PermissionError(`Run ${runId} has ended (${run.status})`);
  if (run.case_id !== caseId) throw new PermissionError(`This run works on case ${caseReference(Number(run.number))} only`);
}

/** Serialize keyed retries on the attempt. Its original proposal stays immutable across amendments. */
async function earlierProposal(client: PoolClient, input: ProposeActionInput) {
  if (!input.retry || !input.externalRunId) return;
  const { agentId, caseId, externalRunId, retry } = input;
  const owner = await client.query(
    'SELECT 1 FROM external_runs WHERE id = $1 AND case_id = $2 AND reporter_id = $3 FOR UPDATE',
    [externalRunId, caseId, agentId]);
  if (!owner.rowCount || input.runId || input.requestedBy) throw new PermissionError('This attempt belongs to another worker.');
  const { rows } = await client.query<ActionRow & { original_hash: string }>(
    `SELECT a.*, e.payload->>'proposalInputHash' AS original_hash
     FROM actions a JOIN audit_entries e ON e.subject_id = a.id::text AND e.subject_type = 'action'
     WHERE a.external_run_id = $1 AND a.case_id = $2 AND a.agent_id = $3 AND e.event_type = 'action.proposed'
       AND e.payload->>'proposalKeyHash' = $4`, [externalRunId, caseId, agentId, retry.keyHash]);
  const prior = rows[0];
  if (!prior) return;
  if (prior.original_hash !== retry.inputHash) throw new ConflictError('This proposal key was already used with different inputs.');
  return toAction(prior);
}

/**
 * Records what an agent wants to do together with the policy's decision on it, in one transaction:
 * `action.proposed` by the agent, then `action.evaluated` by the policy engine. Nothing is executed.
 * While Trimtab is halted, an action the policy would allow is queued for a person instead.
 * `rating` is called inside the transaction once the agent's lock is taken.
 */
export async function proposeAction(
  pool: Pool,
  input: ProposeActionInput,
  rating: (client: PoolClient) => Promise<ProposalRating>,
): Promise<ProposalResult> {
  return withTransaction(pool, async (client) => {
    const parent = await client.query(input.type === TRIAGE_CLOSE ? 'SELECT 1 FROM cases WHERE id = $1 FOR UPDATE'
      : 'SELECT 1 FROM cases WHERE id = $1 FOR SHARE', [input.caseId]);
    if (parent.rowCount === 0) throw new NotFoundError('Case', input.caseId);
    // Checked inside the transaction, so pausing an agent takes effect even for proposals already in flight.
    const agent = await client.query<{ status: string }>('SELECT status FROM agents WHERE id = $1 FOR SHARE', [input.agentId]);
    if (!agent.rows[0]) throw new NotFoundError('Agent', input.agentId);
    if (agent.rows[0].status !== 'active') throw new PermissionError(`Agent ${input.agentId} is ${agent.rows[0].status}`);
    const prior = await earlierProposal(client, input);
    if (prior) return { action: prior, tripped: null, replayed: true };
    if (input.type === TRIAGE_CLOSE) await checkCloseTarget(client, input.caseId, input.target, input.requestedBy?.type === 'system');
    else await assertCaseAvailable(client, input.caseId);
    if (input.type === 'plan.review') {
      const plan = await client.query(
        `SELECT 1 FROM actions WHERE id = $1 AND case_id = $2 AND type = 'plan.propose'
          AND status = 'queued' AND revision = $3 FOR SHARE`,
        [input.target.planActionId, input.caseId, input.target.planRevision],
      );
      if (!plan.rowCount) throw new ConflictError('Plan changed or no longer queued. Refresh before reviewing.');
    }
    if (input.runId) await assertRunMayPropose(client, input.runId, input.agentId, input.caseId);
    if (input.externalRunId) {
      await assertExternalRunOwner(client, input.externalRunId, input.caseId,
        input.requestedBy ?? { type: 'agent', id: input.agentId }, input.runId);
    }
    // One proposal per agent at a time, so budgets and breakers count every earlier one (ADR 0016).
    await client.query("SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':agent:' || $1))", [input.agentId]);
    const { rate, rationale, repeatBreakers, shadow = false, evidence, requiresTwo = false, notices } = await rating(client);
    if (input.externalRunId) await assertStepWrite(client, input.externalRunId, input.type, !!input.retry, shadow);
    const usage = await countRecentProposals(client, input.agentId);
    const rated = rate(usage);
    const replayFacts: ReplayFacts = { usage, evidence, redacted: Boolean(rated.redactedInput) };
    const storedTarget = rated.redactedInput?.target ?? input.target;
    const storedPayload = rated.redactedInput?.payload ?? input.payload;
    const repeated = await checkRepeats(client, { ...input, target: storedTarget, payload: storedPayload }, repeatBreakers, rated);
    const halted = (await getSwitches(client)).halt;

    let evaluation: ActionEvaluation;
    let tripped: RepeatBreaker | null;
    let shadowInfo: {
      wouldHaveDecided: 'queue' | 'deny';
      wouldHaveTier: RiskTier;
      wouldHaveReason: string;
      wouldHaveRule: string;
      wouldHaveLimitedBy: ActionEvaluation['limitedBy'];
      wouldHaveTripped: string | null;
    } | null = null;

    if (shadow && !halted && rated.limitedBy !== 'guardrail' && repeated.evaluation.decision !== 'allow') {
      shadowInfo = {
        wouldHaveDecided: repeated.evaluation.decision,
        wouldHaveTier: repeated.evaluation.tier,
        wouldHaveReason: repeated.evaluation.reason,
        wouldHaveRule: repeated.evaluation.rule,
        wouldHaveLimitedBy: repeated.evaluation.limitedBy,
        wouldHaveTripped: repeated.tripped?.name ?? null,
      };
      evaluation = {
        ...repeated.evaluation,
        decision: 'allow',
        limitedBy: null,
        reason: `[Shadow mode] Would have ${repeated.evaluation.decision === 'deny' ? 'denied' : 'queued'} (${repeated.evaluation.tier}): ${repeated.evaluation.reason}`,
      };
      tripped = null;
    } else {
      evaluation = await heldWhileHalted(client, repeated.evaluation);
      tripped = repeated.tripped;
    }

    const status = STATUS_FOR_DECISION[evaluation.decision];
    assertTransition('proposed', status);
    const decidedByEngine = evaluation.decision !== 'queue';
    const inserted = await client.query<ActionRow>(
      `INSERT INTO actions
         (id, case_id, agent_id, type, target, payload, reason, compensation,
          risk_tier, risk_reason, status, policy_version, decided_by_type, decided_by_id, decided_at, run_id,
          requested_by_type, requested_by_id, callback_url, replay_facts, proposal_trigger_id, external_run_id, requires_two)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CASE WHEN $15 THEN now() END, $16, $17, $18, $19, $20, $21, $22, $23)
       RETURNING *`,
      [
        randomUUID(),
        input.caseId,
        input.agentId,
        input.type,
        JSON.stringify(storedTarget),
        JSON.stringify(storedPayload),
        rationale.reason,
        rationale.compensation == null ? null : JSON.stringify(rationale.compensation),
        evaluation.tier,
        evaluation.reason,
        status,
        evaluation.policyVersion,
        decidedByEngine ? POLICY_ENGINE.type : null,
        decidedByEngine ? POLICY_ENGINE.id : null,
        decidedByEngine,
        input.runId ?? null,
        input.requestedBy?.type ?? null,
        input.requestedBy?.id ?? null,
        input.callbackUrl ?? null,
        JSON.stringify(replayFacts),
        input.proposalTriggerId ?? null,
        input.externalRunId ?? null,
        requiresTwo,
      ],
    );
    const action = toAction(inserted.rows[0]!);

    await appendAudit(client, {
      actor: input.requestedBy ?? { type: 'agent', id: action.agentId },
      eventType: 'action.proposed',
      subject: { type: 'action', id: action.id },
      caseId: action.caseId,
      payload: {
        ...(input.externalRunId && { externalRunId: input.externalRunId }),
        ...(input.retry && { proposalKeyHash: input.retry.keyHash, proposalInputHash: input.retry.inputHash }),
        ...(requiresTwo && { requiredHumanApprovals: 2 }),
        type: action.type,
        contentSha256: evidenceHash({ target: action.target, payload: action.payload }),
        rationaleSha256: evidenceHash({ reason: action.reason, compensation: action.compensation }),
      },
    });
    await appendAudit(client, {
      actor: POLICY_ENGINE,
      eventType: 'action.evaluated',
      subject: { type: 'action', id: action.id },
      caseId: action.caseId,
      policyVersion: evaluation.policyVersion,
      payload: {
        tier: evaluation.tier,
        decision: evaluation.decision,
        reason: evaluation.reason,
        rule: evaluation.rule,
        limitedBy: evaluation.limitedBy,
        ...(evaluation.guardrailFindings && evaluation.guardrailFindings.length > 0
          ? {
              guardrailFindings: evaluation.guardrailFindings.map((finding) => ({
                kind: finding.kind,
                rule: finding.rule,
                fieldPath: finding.fieldPath,
                redacted: finding.redacted,
              })),
            }
          : {}),
        ...(shadowInfo
          ? {
              shadowed: true,
              wouldHave: {
                decision: shadowInfo.wouldHaveDecided,
                tier: shadowInfo.wouldHaveTier,
                reason: shadowInfo.wouldHaveReason,
                rule: shadowInfo.wouldHaveRule,
                limitedBy: shadowInfo.wouldHaveLimitedBy,
                tripped: shadowInfo.wouldHaveTripped,
                agentId: action.agentId,
                type: action.type,
              },
            }
          : {}),
      },
    });
    await enqueueNotices(client, action, notices);
    return { action, tripped };
  });
}

export interface AmendActionInput {
  notices?: NoticeTargets;
  target: JsonObject;
  payload: JsonObject;
  /** Rates the amended version inside the transaction under the active policy lock; throws PermissionError if refused. */
  rate: (client: PoolClient, before: Action) => Promise<ActionEvaluation>;
  by: Actor;
  comment: string | null;
}

/**
 * Replaces a queued action's target and payload with a person's amended version (ADR 0011). The
 * version the agent proposed is kept on the first amendment. `action.amended` binds both versions
 * by hash. Any open email approval codes for the previous version are invalidated in the same
 * transaction so nobody can approve an amended payload by replying to an outdated email.
 */
export async function amendAction(pool: Pool, id: string, input: AmendActionInput): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const current = await client.query<ActionRow>('SELECT * FROM actions WHERE id = $1 FOR UPDATE', [id]);
    const row = current.rows[0];
    if (!row) throw new NotFoundError('Action', id);
    if (row.status !== 'queued') throw new ConflictError(`Action ${id} is ${row.status}; only queued actions can be amended`);

    const before = toAction(row);
    const evaluation = await input.rate(client, before);
    const tier = before.riskTier ? stricterTier(before.riskTier, evaluation.tier) : evaluation.tier;
    const reason = tier === evaluation.tier ? evaluation.reason : before.riskReason;
    const updated = await client.query<ActionRow>(
      `UPDATE actions
       SET revision = revision + 1, first_approval_by = NULL, original_target = COALESCE(original_target, target),
           original_payload = COALESCE(original_payload, payload),
           target = $2, payload = $3, risk_tier = $4, risk_reason = $5, policy_version = $6,
           amended_by_type = $7, amended_by_id = $8, amended_at = now(), amendment_comment = $9, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [
        id,
        JSON.stringify(input.target),
        JSON.stringify(input.payload),
        tier,
        reason,
        evaluation.policyVersion,
        input.by.type,
        input.by.id,
        input.comment,
      ],
    );
    // Invalidate previously emailed approval codes so a reply to an older mail cannot approve the edited action.
    await client.query('UPDATE approval_requests SET used_at = now() WHERE action_id = $1 AND used_at IS NULL', [id]);
    const action = toAction(updated.rows[0]!);
    await appendAudit(client, {
      actor: input.by,
      eventType: 'action.amended',
      subject: { type: 'action', id },
      caseId: action.caseId,
      policyVersion: evaluation.policyVersion,
      payload: {
        revision: action.revision,
        beforeSha256: evidenceHash({ target: before.target, payload: before.payload }),
        afterSha256: evidenceHash({ target: action.target, payload: action.payload }),
        tier: action.riskTier,
        comment: input.comment,
      },
    });
    await enqueueNotices(client, action, input.notices);
    return action;
  });
}

export interface DecideActionInput {
  requiresTwo?: boolean;
  /** Recheck both voters' current deployment grants and live roles under the action lock. */
  mayApprove?: (id: string, role: Role) => boolean;
  revision: number | undefined;
  approve: boolean;
  by: Actor;
  comment?: string | null;
  /** How the decision was made: in the console (default), by email reply, or from Slack/Teams. */
  channel?: DecisionChannel;
  /** For email decisions: the reply's Message-ID. */
  viaMessageId?: string;
  /** For Slack/Teams decisions: the verified chat user ID that clicked Approve/Reject. */
  viaExternalUserId?: string;
}

/** A human approves or rejects a queued action. Throws ConflictError if it is no longer queued. */
/**
 * Four eyes on critical actions (ADR 0019): whoever proposed a T3 action, or asked Trimtab to
 * propose it, or changed it before the decision, can't approve it. The audit log says who did; a
 * rejection stays open to them, so they can withdraw it.
 */
async function assertFourEyes(client: PoolClient, actionId: string, by: Actor): Promise<void> {
  const authors = await client.query<{ actor_type: string; actor_id: string }>(
    `SELECT DISTINCT actor_type, actor_id FROM audit_entries
     WHERE subject_type = 'action' AND subject_id = $1 AND event_type IN ('action.proposed', 'action.amended')`,
    [actionId],
  );
  if (authors.rows.some((author) => author.actor_type === by.type && author.actor_id === by.id)) {
    throw new PermissionError('A critical (T3) action needs a second person: you proposed or changed it, so someone else must approve it');
  }
}

export async function decideAction(pool: Pool, id: string, input: DecideActionInput): Promise<Action> {
  return withTransaction(pool, client => decideInTransaction(client, id, input));
}

/** A review that returns a proposal for changes must settle it in the same transaction. */
export async function decideInTransaction(client: PoolClient, id: string, input: DecideActionInput): Promise<Action> {
  const current = await client.query<ActionRow>('SELECT * FROM actions WHERE id = $1 FOR UPDATE', [id]);
  const row = current.rows[0];
  if (!row) throw new NotFoundError('Action', id);
  const to: ActionStatus = input.approve ? 'approved' : 'rejected';
  if (row.status !== 'queued') throw new ConflictError(`Action ${id} is ${row.status}, not queued`);
  if (input.channel === 'slack' || input.channel === 'teams') {
    // Recheck under lock. An unlink, downgrade or deactivation may have raced the callback.
    const verified = await client.query(
      `SELECT id FROM users WHERE id=$1 AND status='active' AND role IN ('admin','approver') AND
       CASE WHEN $2='slack' THEN verified_slack_id=$3 ELSE lower(verified_teams_id)=lower($3) END FOR SHARE`,
      [input.by.id, input.channel, input.viaExternalUserId],
    );
    if (input.by.type !== 'human' || !verified.rowCount) throw new PermissionError('Chat approval identity is no longer authorized');
  }
  if (input.revision !== row.revision) {
    throw new ConflictError('Decision revision missing or stale. Refresh and review the current action.');
  }
  if (input.approve && row.type === 'workflow.write' &&
      !(await client.query('SELECT 1 WHERE clock_timestamp() < $1::timestamptz', [row.payload.expiresAt])).rowCount) {
    throw new ConflictError('This workflow approval has timed out.');
  }
  assertTransition(row.status, to);
  const needsTwo = row.requires_two || input.requiresTwo;
  if (input.approve && (row.risk_tier === 'T3' || needsTwo)) await assertFourEyes(client, id, input.by);
  if (input.approve && needsTwo) {
    if (input.by.type !== 'human' || !input.mayApprove) throw new PermissionError('Two authorized people must approve this revision');
    const voters = await client.query<{ id: string; role: Role }>(
      "SELECT id, role FROM users WHERE id IN ($1, $2) AND status = 'active' ORDER BY id FOR SHARE",
      [input.by.id, row.first_approval_by],
    );
    const eligible = voters.rows.filter(user => input.mayApprove?.(user.id, user.role)).map(user => user.id);
    if (!eligible.includes(input.by.id)) throw new PermissionError('You cannot approve this revision');
    if (row.first_approval_by === input.by.id) throw new ConflictError('Another person must provide the second approval');
    if (!row.first_approval_by || !eligible.includes(row.first_approval_by)) {
      const vote = await client.query<ActionRow>(
        'UPDATE actions SET requires_two = true, first_approval_by = $2, updated_at = now() WHERE id = $1 RETURNING *',
        [id, input.by.id],
      );
      const recorded = vote.rows[0];
      if (!recorded) throw new NotFoundError('Action', id);
      await appendAudit(client, {
        actor: input.by, eventType: 'action.approval_recorded', subject: { type: 'action', id },
        caseId: row.case_id, policyVersion: row.policy_version,
        payload: { revision: row.revision, comment: input.comment ?? null, replaced: row.first_approval_by },
      });
      return toAction(recorded);
    }
  }

  const updated = await client.query<ActionRow>(
    `UPDATE actions
     SET status = $2, decided_by_type = $3, decided_by_id = $4, decided_at = now(),
         decision_comment = $5, updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [id, to, input.by.type, input.by.id, input.comment ?? null],
  );
  const action = toAction(updated.rows[0]!);
  await appendAudit(client, {
    actor: input.by,
    eventType: input.approve ? 'action.approved' : 'action.rejected',
    subject: { type: 'action', id },
    caseId: action.caseId,
    policyVersion: action.policyVersion,
    payload: {
      revision: action.revision,
      comment: action.decision?.comment ?? null,
      tier: action.riskTier,
      channel: input.channel ?? 'console',
      ...(row.first_approval_by && { firstApprovalBy: row.first_approval_by }),
      ...(input.viaMessageId ? { viaMessageId: input.viaMessageId } : {}),
      ...(input.viaExternalUserId ? { viaExternalUserId: input.viaExternalUserId } : {}),
    },
  });
  return action;
}

/** A resume URL can advance another workflow. Consume it before dispatch, once (ADR 0054). */
export async function reserveCallback(pool: Pool, reader: string, seq: number, id: string) {
  return withTransaction(pool, async client => {
    const advanced = await client.query(
      'UPDATE audit_cursors SET last_seq=$2, updated_at=now() WHERE reader=$1 AND last_seq < $2', [reader, seq],
    );
    if (!advanced.rowCount) return null;
    const result = await client.query<{ url: string; caseId: string }>(
      'SELECT callback_url AS url, case_id AS "caseId" FROM actions WHERE id=$1 AND callback_url IS NOT NULL FOR UPDATE', [id],
    );
    const callback = result.rows[0];
    if (!callback) return null;
    await client.query('UPDATE actions SET callback_url=NULL WHERE id=$1', [id]);
    await appendAudit(client, {
      actor: EXECUTOR, subject: { type: 'action', id }, caseId: callback.caseId, eventType: 'callback.started', payload: { seq },
    });
    return callback;
  });
}

export async function finishCallback(pool: Pool, id: string, caseId: string, seq: number, sent: boolean) {
  await withTransaction(pool, async client => {
    await appendAudit(client, {
      actor: EXECUTOR, subject: { type: 'action', id }, caseId, eventType: sent ? 'callback.sent' : 'callback.unconfirmed', payload: { seq },
    });
  });
}

export async function getAction(pool: Pool, id: string): Promise<Action> {
  const result = await pool.query<ActionRow>(
    'SELECT a.*, c.repository FROM actions a JOIN cases c ON c.id = a.case_id WHERE a.id = $1', [id],
  );
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Action', id);
  return toAction(row);
}

export interface ActionQuery {
  status?: ActionStatus;
  caseId?: string;
  /** null lets the service apply a limit after evaluating decision gates. */
  limit?: number | null;
}

/** Oldest first, so a queue is worked through in arrival order. */
export async function listActions(pool: Pool, query: ActionQuery = {}, repositories?: readonly string[]): Promise<Action[]> {
  const result = await pool.query<ActionRow>(
    `SELECT a.*, c.repository FROM actions a JOIN cases c ON c.id = a.case_id
     WHERE ($1::text IS NULL OR a.status = $1) AND ($2::uuid IS NULL OR a.case_id = $2)
       AND ($4::text[] IS NULL OR c.repository = ANY($4))
     ORDER BY a.created_at, a.id
     LIMIT $3`,
    [query.status ?? null, query.caseId ?? null, query.limit === undefined ? 200 : query.limit, repositories],
  );
  return result.rows.map(toAction);
}

/** An agent's proposals in the last hour and day, per action type, without rejected ones (budgets count these). */
/** An agent's proposals per action type in the last hour and day, rejected ones excluded. */
export interface ReplayFacts {
  usage: RecentUsage;
  evidence?: { touchedPaths?: string[]; checksPassed?: boolean; reviewerApproved?: boolean };
  redacted: boolean;
}

export interface RecentUsage {
  hour: Record<string, number>;
  day: Record<string, number>;
}

export async function countRecentProposals(db: Pool | PoolClient, agentId: string): Promise<RecentUsage> {
  const result = await db.query<{ type: string; hour: string; day: string }>(
    `SELECT type,
            count(*) FILTER (WHERE created_at > now() - interval '1 hour') AS hour,
            count(*) AS day
     FROM actions
     WHERE agent_id = $1 AND status <> 'rejected' AND created_at > now() - interval '1 day'
     GROUP BY type`,
    [agentId],
  );
  const hour: Record<string, number> = {};
  const day: Record<string, number> = {};
  for (const row of result.rows) {
    if (Number(row.hour) > 0) hour[row.type] = Number(row.hour);
    day[row.type] = Number(row.day);
  }
  return { hour, day };
}

export async function listActionsForCase(pool: Pool, caseId: string): Promise<Action[]> {
  return listActions(pool, { caseId, limit: 1000 });
}

/** Old verdicts remain available in history, including reviews with no recorded revision. */
export async function latestPlanReview(pool: Pool, plan: Action): Promise<Action | null> {
  const result = await pool.query<ActionRow>(
    `SELECT * FROM actions WHERE case_id = $1 AND type = 'plan.review' AND status = 'executed'
       AND target->>'planActionId' = $2 AND target->>'planRevision' = $3
     ORDER BY created_at DESC, id LIMIT 1`,
    [plan.caseId, plan.id, String(plan.revision)],
  );
  return result.rows[0] ? toAction(result.rows[0]) : null;
}

export async function latestApprovedPlan(pool: Pool, caseId: string): Promise<Action | null> {
  const result = await pool.query<ActionRow>(
    `SELECT * FROM actions WHERE case_id = $1 AND type = 'plan.propose' AND status = 'executed'
     ORDER BY decided_at DESC, id LIMIT 1`, [caseId],
  );
  return result.rows[0] ? toAction(result.rows[0]) : null;
}
