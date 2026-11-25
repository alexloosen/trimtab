import type { Action, ActorType, DecidedAction } from '@trimtab/core';
import { toAction, type ActionRow } from './action-row.ts';
import type { Pool } from './pool.ts';

interface DecidedActionRow {
  id: string;
  case_id: string;
  type: string;
  status: DecidedAction['status'];
  decided_by_type: ActorType;
  decided_by_id: string;
  decided_at: Date;
  amended: boolean;
  undone: boolean;
  in_incident: boolean;
}

/**
 * An agent's actions that a person decided, newest first, with whether each was changed, undone or
 * named by an incident since (ADR 0020). Optionally of one type only.
 */
export async function listDecidedActions(pool: Pool, agentId: string, type?: string): Promise<DecidedAction[]> {
  const result = await pool.query<DecidedActionRow>(
    `SELECT a.id, a.case_id, a.type, a.status, a.decided_by_type, a.decided_by_id, a.decided_at,
            a.amended_at IS NOT NULL AS amended,
            EXISTS (SELECT 1 FROM actions u
                    WHERE u.type = a.type || '.undo' AND u.target->>'actionId' = a.id::text AND u.status = 'executed') AS undone,
            EXISTS (SELECT 1 FROM incident_links l WHERE l.subject_type = 'action' AND l.subject_id = a.id) AS in_incident
     FROM actions a
     WHERE a.agent_id = $1 AND a.decided_by_type = 'human' AND a.status IN ('approved', 'executing', 'executed', 'failed', 'rejected')
       AND ($2::text IS NULL OR a.type = $2)
     ORDER BY a.decided_at DESC, a.created_at DESC`,
    [agentId, type ?? null],
  );
  return result.rows.map((row) => ({
    id: row.id,
    caseId: row.case_id,
    type: row.type,
    status: row.status,
    decidedBy: { type: row.decided_by_type, id: row.decided_by_id },
    decidedAt: row.decided_at.toISOString(),
    amended: row.amended,
    undone: row.undone,
    inIncident: row.in_incident,
  }));
}

/**
 * The trust ramp's proposals for one agent and type (policy.change actions whose payload names
 * them), newest first.
 */
export async function listTrustRampProposals(pool: Pool, agentId: string, type?: string): Promise<Action[]> {
  const result = await pool.query<ActionRow>(
    `SELECT * FROM actions
     WHERE type = 'policy.change' AND payload->'trustRamp'->>'agent' = $1 AND ($2::text IS NULL OR payload->'trustRamp'->>'type' = $2)
     ORDER BY created_at DESC`,
    [agentId, type ?? null],
  );
  return result.rows.map(toAction);
}
