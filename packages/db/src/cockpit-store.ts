import type { AgentRuntime, CockpitOverview, CockpitRunSummary } from '@trimtab/core';
import type { Pool } from './pool.ts';

interface RunJoinRow {
  id: string;
  case_id: string;
  case_number: string;
  case_title: string;
  agent_id: string;
  runtime: AgentRuntime | null;
  model: string | null;
  status: string;
  cost_usd: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

type ExternalOutcomeRow = Omit<CockpitOverview['recentExternalRuns'][number], 'caseNumber' | 'lastConfirmedAt'> & {
  caseNumber: string;
  lastConfirmedAt: Date;
};

function toCockpitRun(row: RunJoinRow): CockpitRunSummary {
  return {
    id: row.id,
    caseId: row.case_id,
    caseNumber: Number(row.case_number),
    caseTitle: row.case_title,
    agentId: row.agent_id,
    runtime: row.runtime,
    model: row.model,
    status: row.status,
    costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

/** Aggregates live operational health, active runs, spend, and 30-day delivery metrics for the Cockpit view. */
export async function readCockpitOverview(pool: Pool, dailyBudgetUsd: number | null): Promise<CockpitOverview> {
  const [countsRes, pausedRes, activeRunsRes, recentRunsRes, externalRes, spendRes, decisionRes, mergedRes] = await Promise.all([
    pool.query<{ queued_count: string; queued_t3_count: string; open_incidents_count: string }>(
      `SELECT
         (SELECT count(*) FROM actions WHERE status = 'queued') AS queued_count,
         (SELECT count(*) FROM actions WHERE status = 'queued' AND risk_tier = 'T3') AS queued_t3_count,
         (SELECT count(*) FROM incidents WHERE status IN ('open', 'contained')) AS open_incidents_count`,
    ),
    pool.query<{ id: string; paused_reason: string | null }>(
      `SELECT id, paused_reason FROM agents WHERE status = 'paused' ORDER BY id`,
    ),
    pool.query<RunJoinRow>(
      `SELECT r.id, r.case_id, c.number AS case_number, c.title AS case_title, r.agent_id, r.runtime, r.model,
              r.status, r.cost_usd, r.created_at, r.started_at, r.finished_at
         FROM agent_runs r
         JOIN cases c ON c.id = r.case_id
        WHERE r.status IN ('queued', 'running')
        ORDER BY r.created_at ASC
        LIMIT 20`,
    ),
    pool.query<RunJoinRow>(
      `SELECT r.id, r.case_id, c.number AS case_number, c.title AS case_title, r.agent_id, r.runtime, r.model,
              r.status, r.cost_usd, r.created_at, r.started_at, r.finished_at
         FROM agent_runs r
         JOIN cases c ON c.id = r.case_id
        WHERE r.status NOT IN ('queued', 'running')
        ORDER BY COALESCE(r.finished_at, r.created_at) DESC
        LIMIT 8`,
    ),
    pool.query<ExternalOutcomeRow>(
      `SELECT r.id, r.case_id AS "caseId", c.number AS "caseNumber", c.title AS "caseTitle",
              r.reporter_id AS "reporterId", r.reported_agent AS "reportedAgent", r.stage, r.status,
              r.last_confirmed_at AS "lastConfirmedAt"
         FROM external_run_activity r JOIN cases c ON c.id = r.case_id
        WHERE NOT r.superseded AND r.status IN ('succeeded', 'failed', 'cancelled')
        ORDER BY r.last_confirmed_at DESC, r.id LIMIT 8`,
    ),
    pool.query<{ usd: string }>(
      `SELECT COALESCE(SUM(cost_usd), 0) AS usd
         FROM agent_runs
        WHERE finished_at >= now() - interval '24 hours' AND cost_usd IS NOT NULL`,
    ),
    pool.query<{ total: string; clean_approved: string }>(
      `SELECT
         count(*) AS total,
         count(*) FILTER (WHERE status IN ('approved', 'executing', 'executed', 'failed') AND amended_at IS NULL) AS clean_approved
         FROM actions
        WHERE decided_by_type = 'human'
          AND decided_at >= now() - interval '30 days'`,
    ),
    pool.query<{ merged_count: string; avg_cycle_minutes: string | null; total_case_spend: string | null }>(
      `WITH merged AS (
         SELECT pr.case_id,
                EXTRACT(EPOCH FROM (pr.updated_at - c.created_at)) / 60.0 AS cycle_minutes
           FROM pull_requests pr
           JOIN cases c ON c.id = pr.case_id
          WHERE pr.state = 'merged'
            AND pr.updated_at >= now() - interval '30 days'
       )
       SELECT
         (SELECT count(*) FROM merged) AS merged_count,
         (SELECT AVG(cycle_minutes) FROM merged) AS avg_cycle_minutes,
         (SELECT SUM(r.cost_usd) FROM agent_runs r WHERE r.case_id IN (SELECT case_id FROM merged) AND r.cost_usd IS NOT NULL) AS total_case_spend`,
    ),
  ]);

  const counts = countsRes.rows[0];
  const decidedLast30Days = Number(decisionRes.rows[0]?.total ?? 0);
  const cleanApproved = Number(decisionRes.rows[0]?.clean_approved ?? 0);
  const mergedPrsLast30Days = Number(mergedRes.rows[0]?.merged_count ?? 0);
  const avgCycleRaw = mergedRes.rows[0]?.avg_cycle_minutes;
  const totalMergedSpendRaw = mergedRes.rows[0]?.total_case_spend;

  return {
    queuedActionsCount: Number(counts?.queued_count ?? 0),
    queuedT3Count: Number(counts?.queued_t3_count ?? 0),
    openIncidentsCount: Number(counts?.open_incidents_count ?? 0),
    pausedAgents: pausedRes.rows.map((row) => ({ id: row.id, reason: row.paused_reason })),
    activeRuns: activeRunsRes.rows.map(toCockpitRun),
    recentRuns: recentRunsRes.rows.map(toCockpitRun),
    recentExternalRuns: externalRes.rows.map(row => ({
      ...row, caseNumber: Number(row.caseNumber), lastConfirmedAt: row.lastConfirmedAt.toISOString(),
    })),
    spendTodayUsd: Math.round(Number(spendRes.rows[0]?.usd ?? 0) * 100) / 100,
    dailyBudgetUsd,
    metrics: {
      decidedLast30Days,
      firstPassApprovalRate: decidedLast30Days > 0 ? Math.round((cleanApproved / decidedLast30Days) * 100) : null,
      mergedPrsLast30Days,
      avgCycleTimeMinutes: avgCycleRaw !== null && avgCycleRaw !== undefined ? Math.round(Number(avgCycleRaw)) : null,
      avgCostPerMergedPrUsd:
        mergedPrsLast30Days > 0 && totalMergedSpendRaw !== null && totalMergedSpendRaw !== undefined
          ? Math.round((Number(totalMergedSpendRaw) / mergedPrsLast30Days) * 100) / 100
          : null,
    },
  };
}
