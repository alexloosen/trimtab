import {
  ConflictError, EXECUTOR, NotFoundError, confirmedClosure,
  type Action, type Actor, type Case, type JsonObject, type TicketSnapshot,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface Parent {
  status: Case['status'];
  external_ref: string | null;
  resolution_revision: number;
  resolution: Case['resolution'] | null;
  ticket_observation: Case['ticket'] | null;
  ticket_issue: string | null;
}

async function lockCase(client: PoolClient, id: string) {
  const { rows } = await client.query<Parent>('SELECT * FROM cases WHERE id=$1 FOR UPDATE', [id]);
  if (!rows[0]) throw new NotFoundError('Case', id);
  return rows[0];
}

/** Start paths already hold a parent lock. A close proposal takes an exclusive lock before reserving it. */
export async function caseAcceptsWork(client: PoolClient, caseId: string, revision?: number) {
  const result = await client.query(
    `SELECT 1 FROM cases WHERE id=$1 AND status='open'
       AND ($2::integer IS NULL OR resolution_revision <= $2)
       AND NOT EXISTS (SELECT 1 FROM actions WHERE case_id=$1 AND type='clickup.triage.close'
         AND (status IN ('queued','approved','executing') OR reconciliation='required'))`, [caseId, revision ?? null]);
  return !!result.rowCount;
}

export async function assertCaseAvailable(client: PoolClient, caseId: string, revision?: number) {
  if (!await caseAcceptsWork(client, caseId, revision)) {
    throw new ConflictError('Case closed, awaiting closure or on a newer request. Check the ticket before starting.');
  }
}

const outstanding = `
  EXISTS (SELECT 1 FROM agent_runs WHERE case_id=c.id AND status IN ('queued','running'))
  OR EXISTS (SELECT 1 FROM external_run_activity WHERE case_id=c.id AND NOT superseded AND status IN ('running','waiting'))
  OR EXISTS (SELECT 1 FROM pipeline_triggers WHERE case_id=c.id AND status='pending')
  OR EXISTS (SELECT 1 FROM actions WHERE case_id=c.id AND (status IN ('queued','approved','executing') OR reconciliation='required'))`;

/** The executed reply is the durable work queue. A rejection or failure requires deliberate human review. */
export async function pendingResolutions(pool: Pool) {
  const { rows } = await pool.query<{ id: string; case_id: string }>(
    `SELECT a.id, a.case_id FROM actions a JOIN cases c ON c.id=a.case_id
       WHERE c.status='open' AND a.type='clickup.triage.reply' AND a.agent_id='triage'
         AND a.status='executed' AND a.execution_mode='real' AND a.execution_connector='n8n'
         AND a.payload->>'outcome'='already_implemented'
         AND c.external_ref='clickup:' || (a.target->>'taskId') AND a.created_at >= c.revision_started_at
         AND c.ticket_issue IS NULL AND NOT (${outstanding})
         AND NOT EXISTS (SELECT 1 FROM actions newer WHERE newer.case_id=c.id AND newer.created_at>a.created_at)
         AND NOT EXISTS (SELECT 1 FROM actions prior WHERE prior.case_id=c.id AND prior.type='clickup.triage.close'
                         AND prior.target->>'replyId'=a.id::text)
       ORDER BY a.created_at LIMIT 10`);
  return rows;
}

export async function observeTicket(pool: Pool, item: Case, by: Actor, snapshot: TicketSnapshot | null, issue: string | null) {
  return withTransaction(pool, async client => {
    const current = await lockCase(client, item.id);
    if (current.external_ref !== item.externalRef || current.resolution_revision !== (item.requestRevision ?? 1) ||
        current.status !== item.status || (snapshot && current.external_ref !== 'clickup:' + snapshot.taskId) ||
        (current.ticket_observation?.confirmedAt ?? null) !== (item.ticket?.confirmedAt ?? null)) {
      // Another observer may already have reserved the closure. Never overwrite its evidence with our error.
      if (!snapshot) return;
      throw new ConflictError('Ticket changed while checking it. Refresh the case.');
    }
    const observation = snapshot ? { ...snapshot, confirmedAt: new Date().toISOString() } : current.ticket_observation;
    if (!snapshot && (current.ticket_issue === issue ||
        (by.type === 'system' && !await caseAcceptsWork(client, item.id)))) return;
    await client.query('UPDATE cases SET ticket_observation=$2, ticket_issue=$3 WHERE id=$1', [item.id, observation, issue]);
    await appendAudit(client, { actor: by, eventType: 'case.ticket_checked', caseId: item.id, subject: { type: 'case', id: item.id },
      payload: { ...(snapshot && { taskId: snapshot.taskId, version: snapshot.version, status: snapshot.status,
        terminal: snapshot.terminal, requestRevision: snapshot.requestRevision }), issue } });
    return observation;
  });
}

export async function checkCloseTarget(client: PoolClient, id: string, target: JsonObject, automatic: boolean) {
  const current = await lockCase(client, id);
  const observed = current.ticket_observation;
  if (current.status !== 'open' || !observed || current.external_ref !== 'clickup:' + observed.taskId ||
      observed.taskId !== target.taskId || observed.listId !== target.listId || observed.requestRevision !== target.requestRevision ||
      current.resolution_revision !== target.requestRevision || observed.version !== target.version ||
      !observed.closeStatus || observed.closeStatus !== target.closeStatus || current.ticket_issue) {
    throw new ConflictError('The ticket or revision changed. Check its current status.');
  }
  const eligible = await client.query(
    `SELECT 1 FROM cases c JOIN actions a ON a.case_id=c.id WHERE c.id=$1 AND a.id=$2
      AND a.type='clickup.triage.reply' AND a.status='executed' AND a.execution_mode='real'
      AND a.created_at>=c.revision_started_at AND NOT (${outstanding})
      AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.case_id=c.id AND m.direction='in' AND m.created_at>a.created_at)
      AND NOT EXISTS (SELECT 1 FROM external_runs r WHERE r.case_id=c.id AND r.claim_outcome='start'
        AND r.claim_step='implementation' AND r.request_revision >= c.resolution_revision)
      AND NOT EXISTS (SELECT 1 FROM actions newer WHERE newer.case_id=c.id AND newer.created_at>a.created_at
        AND ($3 OR newer.type <> 'clickup.triage.close'))`, [id, target.replyId, automatic]);
  if (!eligible.rowCount) throw new ConflictError('Review newer work, claims or pending effects before closing this case.');
}

/** Called inside the execution transaction, after recording the real effect. No network calls under the lock. */
export async function closeAnsweredCase(client: PoolClient, action: Action, result: JsonObject) {
  const id = action.caseId;
  const snapshot = confirmedClosure(action, result);
  const parent = await lockCase(client, id);
  if (!snapshot || parent.status !== 'open' || parent.external_ref !== 'clickup:' + snapshot.taskId ||
      parent.resolution_revision !== snapshot.requestRevision) throw new ConflictError('The closure receipt does not match this request.');
  const at = new Date().toISOString();
  const reason = 'Already implemented · Instructions posted';
  const updated = await client.query(
    `UPDATE cases c SET status='closed', ticket_observation=$2, ticket_issue=NULL, resolution=$3
       WHERE c.id=$1 AND NOT (${outstanding})`,
    [id, { ...snapshot, confirmedAt: at }, { actionId: action.id, reason, at }]);
  if (!updated.rowCount) throw new ConflictError('Outstanding work prevents closing this case.');
  await appendAudit(client, { actor: EXECUTOR, eventType: 'case.closed', caseId: id, subject: { type: 'case', id },
    policyVersion: action.policyVersion, payload: { reason, actionId: action.id, replyId: action.target.replyId ?? null,
      taskId: snapshot.taskId, requestRevision: snapshot.requestRevision, status: snapshot.status, version: snapshot.version } });
}

export async function reopenCase(pool: Pool, id: string, actionId: string, by: Actor) {
  await withTransaction(pool, async client => {
    const parent = await lockCase(client, id);
    if (parent.status !== 'closed' || parent.resolution?.actionId !== actionId) throw new ConflictError('This closure is no longer current.');
    const revision = parent.resolution_revision + 1;
    await client.query(
      `UPDATE cases SET status='open', resolution=NULL, resolution_revision=$2, revision_started_at=clock_timestamp(),
        ticket_observation=NULL, ticket_issue=NULL WHERE id=$1`, [id, revision]);
    await appendAudit(client, { actor: by, eventType: 'case.reopened', caseId: id, subject: { type: 'case', id },
      payload: { actionId, requestRevision: revision, reason: 'New request · Revision ' + revision } });
  });
}
