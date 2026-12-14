import { randomUUID } from 'node:crypto';
import { EXECUTOR, type Action } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';
import { listEmailApprovers } from './user-store.ts';

export interface Followup {
  kind: 'approval_mail' | 'approval_chat' | 'pull_request_mail' | 'artifacts';
  recipient: string;
  draft?: boolean | null;
}

export interface NoticeTargets {
  mail: boolean;
  chat: string[];
}

type Parent = Pick<Action, 'id' | 'revision' | 'caseId'>;
export interface PendingFollowup extends Followup, Parent {
  failures: number;
}
export interface ClaimedFollowup extends PendingFollowup {
  lease: string;
}

function key(task: Parent & Followup) {
  return [task.id, task.revision, task.kind, task.recipient];
}

async function audit(client: PoolClient, task: Parent & Followup, event: string) {
  await appendAudit(client, {
    actor: EXECUTOR, subject: { type: 'action', id: task.id }, caseId: task.caseId, eventType: 'followup.' + event,
    payload: { kind: task.kind, revision: task.revision, recipient: task.recipient },
  });
}

/** Insert with the producing transaction. A job never contains message text, codes or endpoints. */
export async function enqueueFollowup(client: PoolClient, action: Parent, task: Followup) {
  const job = { ...action, ...task };
  const inserted = await client.query(
    `INSERT INTO action_followups(action_id, revision, kind, recipient, draft)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [...key(job), task.draft ?? null],
  );
  if (inserted.rowCount) await audit(client, job, 'queued');
}

export async function enqueueMail(client: PoolClient, action: Parent, kind: 'approval_mail' | 'pull_request_mail', draft?: boolean) {
  for (const user of await listEmailApprovers(client)) {
    await enqueueFollowup(client, action, { kind, recipient: user.id, draft });
  }
}

export async function enqueueNotices(client: PoolClient, action: Action, targets?: NoticeTargets) {
  if (!targets || action.status !== 'queued') return;
  if (targets.mail) await enqueueMail(client, action, 'approval_mail');
  for (const recipient of targets.chat) await enqueueFollowup(client, action, { kind: 'approval_chat', recipient });
}

export async function dueFollowups(pool: Pool, kinds: Followup['kind'][], actionId?: string): Promise<PendingFollowup[]> {
  const result = await pool.query<PendingFollowup>(
    `SELECT f.action_id AS id, a.case_id AS "caseId", f.kind, f.recipient, f.revision, f.failures, f.draft
     FROM action_followups f JOIN actions a ON a.id=f.action_id
     WHERE f.kind = ANY($1) AND ($2::uuid IS NULL OR f.action_id=$2) AND f.failures < 5
       AND (f.retry_at <= now() OR ($2 IS NOT NULL AND f.failures=0 AND f.lease IS NULL))
     ORDER BY f.retry_at, f.action_id, f.recipient LIMIT 20`, [kinds, actionId ?? null],
  );
  return result.rows;
}

/** Only the holder can acknowledge. An abandoned claim becomes eligible again after its lease. */
export async function claimFollowup(pool: Pool, task: PendingFollowup, wake: boolean): Promise<ClaimedFollowup | null> {
  return withTransaction(pool, async client => {
    const lease = randomUUID();
    const claimed = await client.query(
      `UPDATE action_followups SET retry_at=now() + interval '5 minutes', lease=$5
       WHERE action_id=$1 AND revision=$2 AND kind=$3 AND recipient=$4 AND failures=$6 AND failures < 5
         AND (retry_at <= now() OR ($7 AND failures=0 AND lease IS NULL))`, [...key(task), lease, task.failures, wake],
    );
    if (!claimed.rowCount) return null;
    await audit(client, task, 'started');
    return { ...task, lease };
  });
}

export type FollowupOutcome = 'sent' | 'failed' | 'obsolete' | 'deferred';

export async function finishFollowup(pool: Pool, task: ClaimedFollowup, outcome: FollowupOutcome): Promise<void> {
  await withTransaction(pool, async client => {
    const where = 'WHERE action_id=$1 AND revision=$2 AND kind=$3 AND recipient=$4 AND lease=$5';
    const values = [...key(task), task.lease];
    const changed = outcome === 'failed' || outcome === 'deferred'
      ? await client.query(
        `UPDATE action_followups SET lease=NULL, failures=failures+$6,
         retry_at=now() + interval '1 minute' * power(2, failures) ${where}`, [...values, outcome === 'failed' ? 1 : 0],
      )
      : await client.query('DELETE FROM action_followups ' + where, values);
    if (changed.rowCount) await audit(client, task, outcome === 'sent' && task.failures ? 'recovered' : outcome);
  });
}

export async function operationalMetrics(pool: Pool) {
  const result = await pool.query<{ queueSeconds: number; staleRuns: number; failedNotices: number; failedArtifacts: number; uncertain: number }>(
    `SELECT
       (SELECT coalesce(extract(epoch FROM now() - min(updated_at)),0)::int FROM actions WHERE status='approved') AS "queueSeconds",
       (SELECT count(*)::int FROM agent_runs WHERE status='running' AND token_expires_at < now()) AS "staleRuns",
       (SELECT count(*)::int FROM action_followups WHERE failures>0 AND kind<>'artifacts') AS "failedNotices",
       (SELECT count(*)::int FROM action_followups WHERE failures>0 AND kind='artifacts') AS "failedArtifacts",
       (SELECT count(*)::int FROM actions WHERE reconciliation='required' OR
         (status='executing' AND execution_started_at < now() - interval '5 minutes')) AS uncertain`,
  );
  const metrics = result.rows[0];
  if (!metrics) throw new Error('Missing operational metrics');
  return metrics;
}
