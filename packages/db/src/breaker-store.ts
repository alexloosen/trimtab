import type { Action, ActionStatus, AuditEntry } from '@trimtab/core';
import { getAuditHead, readAudit } from './audit-store.ts';
import type { Pool } from './pool.ts';

/**
 * What the circuit breakers (ADR 0015) look at: an agent's recent actions and runs, and the audit
 * log past their cursor. Matching action types against patterns is the policy's business, so these
 * return enough rows for the caller to filter.
 */

export interface RecentAction {
  id: string;
  caseId: string;
  type: string;
  status: ActionStatus;
}

const RECENT_LIMIT = 200;

/** Actions of the same agent with the same type, target and payload, within the window; for a repeat breaker's evidence. */
export async function findRepeats(pool: Pool, action: Action, minutes: number): Promise<RecentAction[]> {
  const result = await pool.query<{ id: string; case_id: string; type: string; status: ActionStatus }>(
    `SELECT id, case_id, type, status FROM actions
     WHERE agent_id = $1 AND type = $2 AND target = $3::jsonb AND payload = $4::jsonb
       AND created_at > now() - make_interval(mins => $5)
     ORDER BY created_at, id`,
    [action.agentId, action.type, JSON.stringify(action.target), JSON.stringify(action.payload), minutes],
  );
  return result.rows.map((row) => ({ id: row.id, caseId: row.case_id, type: row.type, status: row.status }));
}

/** The agent's decided actions (approved or rejected, by the policy or a person), newest first. */
export async function recentDecidedActions(pool: Pool, agentId: string): Promise<RecentAction[]> {
  const result = await pool.query<{ id: string; case_id: string; type: string; status: ActionStatus }>(
    `SELECT id, case_id, type, status FROM actions
     WHERE agent_id = $1 AND decided_at IS NOT NULL
     ORDER BY decided_at DESC, id LIMIT $2`,
    [agentId, RECENT_LIMIT],
  );
  return result.rows.map((row) => ({ id: row.id, caseId: row.case_id, type: row.type, status: row.status }));
}

/** The agent's finished executions (executed or failed), newest first. */
export async function recentExecutions(pool: Pool, agentId: string): Promise<RecentAction[]> {
  const result = await pool.query<{ id: string; case_id: string; type: string; status: ActionStatus }>(
    `SELECT id, case_id, type, status FROM actions
     WHERE agent_id = $1 AND status IN ('executed', 'failed')
     ORDER BY execution_finished_at DESC, id LIMIT $2`,
    [agentId, RECENT_LIMIT],
  );
  return result.rows.map((row) => ({ id: row.id, caseId: row.case_id, type: row.type, status: row.status }));
}

/** The agent's runs that ended within the window, with their model cost. */
export async function recentRunCost(pool: Pool, agentId: string, minutes: number): Promise<{ usd: number; runs: { id: string; caseId: string }[] }> {
  const result = await pool.query<{ id: string; case_id: string; cost_usd: string | null }>(
    `SELECT id, case_id, cost_usd FROM agent_runs
     WHERE agent_id = $1 AND finished_at > now() - make_interval(mins => $2)
     ORDER BY finished_at, id`,
    [agentId, minutes],
  );
  return {
    usd: result.rows.reduce((sum, row) => sum + Number(row.cost_usd ?? 0), 0),
    runs: result.rows.map((row) => ({ id: row.id, caseId: row.case_id })),
  };
}

/**
 * The audit entries a reader hasn't seen yet. A new reader starts at the end of the log: history is
 * not judged by rules written later. The reader moves its cursor itself once it has handled them.
 */
export async function readAuditAfterCursor(pool: Pool, reader: string, limit = 200): Promise<AuditEntry[]> {
  const head = (await getAuditHead(pool))?.seq ?? 0;
  await pool.query('INSERT INTO audit_cursors (reader, last_seq) VALUES ($1, $2) ON CONFLICT (reader) DO NOTHING', [reader, head]);
  const cursor = await pool.query<{ last_seq: string }>('SELECT last_seq FROM audit_cursors WHERE reader = $1', [reader]);
  return readAudit(pool, { afterSeq: Number(cursor.rows[0]?.last_seq ?? head), limit });
}

export async function moveAuditCursor(pool: Pool, reader: string, seq: number): Promise<void> {
  await pool.query('UPDATE audit_cursors SET last_seq = greatest(last_seq, $2), updated_at = now() WHERE reader = $1', [reader, seq]);
}
