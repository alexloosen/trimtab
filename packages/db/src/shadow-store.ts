import type { Action, RiskTier, ShadowReport, ShadowReportBreakdown, ShadowReportEntry } from '@trimtab/core';
import type { ReplayFacts } from './case-action-store.ts';
import { toAction, type ActionRow } from './action-row.ts';
import type { Pool } from './pool.ts';

interface ShadowAuditRow {
  seq: string;
  subject_id: string;
  case_id: string | null;
  occurred_at: Date;
  payload: Record<string, unknown>;
  agent_id: string | null;
  action_type: string | null;
}

/**
 * Computes the Shadow Mode onboarding impact report from the append-only audit log
 * (`action.evaluated` entries recorded with `shadowed: true`).
 */
export async function readShadowReport(
  pool: Pool,
  options: { enabled: boolean; match: string[]; limit?: number },
): Promise<ShadowReport> {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));

  const totalsRes = await pool.query<{ total: string; shadowed: string }>(
    `SELECT count(*) AS total,
            count(*) FILTER (WHERE payload->>'shadowed' = 'true') AS shadowed
     FROM audit_entries
     WHERE event_type = 'action.evaluated'`,
  );
  const totalEvaluated = Number(totalsRes.rows[0]?.total ?? 0);
  const totalShadowed = Number(totalsRes.rows[0]?.shadowed ?? 0);

  const rowsRes = await pool.query<ShadowAuditRow>(
    `SELECT e.seq, e.subject_id, e.case_id, e.occurred_at, e.payload,
            a.agent_id, a.type AS action_type
     FROM audit_entries e
     LEFT JOIN actions a ON a.id::text = e.subject_id
     WHERE e.event_type = 'action.evaluated' AND e.payload->>'shadowed' = 'true'
     ORDER BY e.seq DESC`,
  );

  let wouldQueue = 0;
  let wouldDeny = 0;
  let wouldTrip = 0;
  const breakdownMap = new Map<string, ShadowReportBreakdown>();
  const recent: ShadowReportEntry[] = [];

  for (const row of rowsRes.rows) {
    const wouldHave = (row.payload.wouldHave ?? {}) as Record<string, unknown>;
    const decided = wouldHave.decision === 'deny' ? 'deny' : 'queue';
    const tier = (typeof wouldHave.tier === 'string' ? wouldHave.tier : 'T2') as RiskTier;
    const reason = typeof wouldHave.reason === 'string' ? wouldHave.reason : '';
    const rule = typeof wouldHave.rule === 'string' ? wouldHave.rule : null;
    const limitedBy = typeof wouldHave.limitedBy === 'string' ? wouldHave.limitedBy : null;
    const tripped = typeof wouldHave.tripped === 'string' ? wouldHave.tripped : null;
    const agentId = row.agent_id ?? (typeof wouldHave.agentId === 'string' ? wouldHave.agentId : 'unknown');
    const actionType = row.action_type ?? (typeof wouldHave.type === 'string' ? wouldHave.type : 'unknown');

    if (decided === 'deny') wouldDeny++;
    else wouldQueue++;
    if (tripped) wouldTrip++;

    const key = `${agentId}\0${actionType}`;
    const existing = breakdownMap.get(key) ?? { agentId, actionType, wouldQueue: 0, wouldDeny: 0, wouldTrip: 0 };
    if (decided === 'deny') existing.wouldDeny++;
    else existing.wouldQueue++;
    if (tripped) existing.wouldTrip++;
    breakdownMap.set(key, existing);

    if (recent.length < limit) {
      recent.push({
        seq: Number(row.seq),
        actionId: row.subject_id,
        caseId: row.case_id,
        agentId,
        actionType,
        wouldHaveDecided: decided,
        wouldHaveTier: tier,
        wouldHaveReason: reason,
        wouldHaveRule: rule,
        wouldHaveLimitedBy: limitedBy,
        wouldHaveTripped: tripped,
        at: row.occurred_at.toISOString(),
      });
    }
  }

  const byAgentAndType = [...breakdownMap.values()].sort(
    (a, b) => b.wouldDeny + b.wouldQueue - (a.wouldDeny + a.wouldQueue) || a.agentId.localeCompare(b.agentId),
  );

  return {
    enabled: options.enabled,
    match: options.match,
    totalEvaluated,
    totalShadowed,
    wouldQueue,
    wouldDeny,
    wouldTrip,
    byAgentAndType,
    recent,
  };
}

/** Lists the most recent historical actions (newest first) for read-only policy replay simulation. */
export async function listRecentActionsForSimulation(pool: Pool, limit = 100): Promise<{ action: Action; facts: ReplayFacts | null }[]> {
  const safeLimit = Math.max(1, Math.min(limit, 500));
  const result = await pool.query<ActionRow & { replay_facts: ReplayFacts | null }>(
    `SELECT * FROM actions
     ORDER BY created_at DESC, id DESC
     LIMIT $1`,
    [safeLimit],
  );
  return result.rows.map(row => ({ action: toAction(row), facts: row.replay_facts }));
}
