import { EXECUTOR, type Action } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool } from './pool.ts';

export interface Followup {
  kind: 'approval_mail' | 'artifacts';
  recipient: string;
}

export async function dueFollowups(pool: Pool): Promise<(Followup & { id: string; revision: number })[]> {
  const result = await pool.query<Followup & { id: string; revision: number }>(
    'SELECT action_id AS id, kind, recipient, revision FROM action_followups WHERE retry_at <= now() AND failures < 5 ORDER BY retry_at LIMIT 20',
  );
  return result.rows;
}

/** Never store a mail body, one-time code or raw provider error in retry metadata. */
export async function recordFollowup(pool: Pool, action: Action, task: Followup, outcome: 'failed' | 'recovered' | 'obsolete'): Promise<void> {
  await withTransaction(pool, async client => {
    const values = [action.id, action.revision, task.kind, task.recipient];
    if (outcome === 'failed') {
      await client.query(
        `INSERT INTO action_followups(action_id, revision, kind, recipient) VALUES ($1,$2,$3,$4)
         ON CONFLICT (action_id, revision, kind, recipient) DO UPDATE SET failures = action_followups.failures + 1,
           retry_at = now() + interval '1 minute' * power(2, action_followups.failures)`, values,
      );
    } else {
      await client.query('DELETE FROM action_followups WHERE action_id=$1 AND revision=$2 AND kind=$3 AND recipient=$4', values);
    }
    await appendAudit(client, {
      actor: EXECUTOR, subject: { type: 'action', id: action.id }, caseId: action.caseId, eventType: 'followup.' + outcome,
      payload: { kind: task.kind, revision: action.revision, recipient: task.recipient },
    });
  });
}

export async function operationalMetrics(pool: Pool) {
  const result = await pool.query<{ queueSeconds: number; staleRuns: number; failedNotices: number; failedArtifacts: number; uncertain: number }>(
    `SELECT
       (SELECT coalesce(extract(epoch FROM now() - min(updated_at)),0)::int FROM actions WHERE status='approved') AS "queueSeconds",
       (SELECT count(*)::int FROM agent_runs WHERE status='running' AND token_expires_at < now()) AS "staleRuns",
       (SELECT count(*)::int FROM action_followups WHERE kind='approval_mail') AS "failedNotices",
       (SELECT count(*)::int FROM action_followups WHERE kind='artifacts') AS "failedArtifacts",
       (SELECT count(*)::int FROM actions WHERE status='executing' AND execution_started_at < now() - interval '5 minutes') AS uncertain`,
  );
  const metrics = result.rows[0];
  if (!metrics) throw new Error('Missing operational metrics');
  return metrics;
}
