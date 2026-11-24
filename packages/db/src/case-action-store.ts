import { randomUUID } from 'node:crypto';
import {
  assertTransition,
  ConflictError,
  NotFoundError,
  PermissionError,
  POLICY_ENGINE,
  type Action,
  type ActionStatus,
  type Actor,
  type ActorType,
  type Case,
  type CaseStatus,
  type CaseSummary,
  type JsonObject,
  type RiskTier,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool } from './pool.ts';

interface CaseRow {
  id: string;
  title: string;
  source: string | null;
  status: CaseStatus;
  created_at: Date;
}

function toCase(row: CaseRow): Case {
  return { id: row.id, title: row.title, source: row.source, status: row.status, createdAt: row.created_at.toISOString() };
}

interface ActionRow {
  id: string;
  case_id: string;
  agent_id: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  reason: string;
  compensation: JsonObject | null;
  risk_tier: RiskTier | null;
  risk_reason: string | null;
  status: ActionStatus;
  policy_version: string | null;
  decided_by_type: ActorType | null;
  decided_by_id: string | null;
  decided_at: Date | null;
  decision_comment: string | null;
  created_at: Date;
  updated_at: Date;
}

function toAction(row: ActionRow): Action {
  return {
    id: row.id,
    caseId: row.case_id,
    agentId: row.agent_id,
    type: row.type,
    target: row.target,
    payload: row.payload,
    reason: row.reason,
    compensation: row.compensation,
    riskTier: row.risk_tier,
    riskReason: row.risk_reason,
    status: row.status,
    policyVersion: row.policy_version,
    decision:
      row.decided_by_type && row.decided_by_id && row.decided_at
        ? {
            by: { type: row.decided_by_type, id: row.decided_by_id },
            at: row.decided_at.toISOString(),
            comment: row.decision_comment,
          }
        : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export interface OpenCaseInput {
  title: string;
  source?: string | null;
  openedBy: Actor;
}

export async function openCase(pool: Pool, input: OpenCaseInput): Promise<Case> {
  return withTransaction(pool, async (client) => {
    const inserted = await client.query<CaseRow>(
      'INSERT INTO cases (id, title, source) VALUES ($1, $2, $3) RETURNING *',
      [randomUUID(), input.title, input.source ?? null],
    );
    const created = toCase(inserted.rows[0]!);
    await appendAudit(client, {
      actor: input.openedBy,
      eventType: 'case.opened',
      subject: { type: 'case', id: created.id },
      caseId: created.id,
      payload: { title: created.title, source: created.source },
    });
    return created;
  });
}

export async function getCase(pool: Pool, id: string): Promise<Case> {
  const result = await pool.query<CaseRow>('SELECT * FROM cases WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Case', id);
  return toCase(row);
}

interface CaseSummaryRow extends CaseRow {
  action_count: string;
  queued_count: string;
  last_activity_at: Date;
}

/** Cases with their action counts, most recently active first. */
export async function listCases(pool: Pool, limit = 100): Promise<CaseSummary[]> {
  const result = await pool.query<CaseSummaryRow>(
    `SELECT c.*,
            count(a.id) AS action_count,
            count(a.id) FILTER (WHERE a.status = 'queued') AS queued_count,
            greatest(c.created_at, max(a.updated_at)) AS last_activity_at
     FROM cases c
     LEFT JOIN actions a ON a.case_id = c.id
     GROUP BY c.id
     ORDER BY last_activity_at DESC, c.id
     LIMIT $1`,
    [limit],
  );
  return result.rows.map((row) => ({
    ...toCase(row),
    actionCount: Number(row.action_count),
    queuedCount: Number(row.queued_count),
    lastActivityAt: row.last_activity_at.toISOString(),
  }));
}

export interface ProposeActionInput {
  caseId: string;
  agentId: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  reason: string;
  compensation?: JsonObject | null;
}

/** What the policy engine decided. Structurally the same as @trimtab/policy's Evaluation. */
export interface ActionEvaluation {
  tier: RiskTier;
  decision: 'allow' | 'queue' | 'deny';
  reason: string;
  rule: string;
  policyVersion: string;
}

const STATUS_FOR_DECISION: Record<ActionEvaluation['decision'], ActionStatus> = {
  allow: 'approved',
  queue: 'queued',
  deny: 'rejected',
};

/**
 * Records what an agent wants to do together with the policy's decision on it, in one transaction:
 * `action.proposed` by the agent, then `action.evaluated` by the policy engine. Nothing is executed.
 */
export async function proposeAction(pool: Pool, input: ProposeActionInput, evaluation: ActionEvaluation): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const parent = await client.query('SELECT 1 FROM cases WHERE id = $1 FOR SHARE', [input.caseId]);
    if (parent.rowCount === 0) throw new NotFoundError('Case', input.caseId);
    // Checked inside the transaction, so pausing an agent takes effect even for proposals already in flight.
    const agent = await client.query<{ status: string }>('SELECT status FROM agents WHERE id = $1 FOR SHARE', [input.agentId]);
    if (!agent.rows[0]) throw new NotFoundError('Agent', input.agentId);
    if (agent.rows[0].status !== 'active') throw new PermissionError(`Agent ${input.agentId} is ${agent.rows[0].status}`);

    const status = STATUS_FOR_DECISION[evaluation.decision];
    assertTransition('proposed', status);
    const decidedByEngine = evaluation.decision !== 'queue';
    const inserted = await client.query<ActionRow>(
      `INSERT INTO actions
         (id, case_id, agent_id, type, target, payload, reason, compensation,
          risk_tier, risk_reason, status, policy_version, decided_by_type, decided_by_id, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CASE WHEN $15 THEN now() END)
       RETURNING *`,
      [
        randomUUID(),
        input.caseId,
        input.agentId,
        input.type,
        JSON.stringify(input.target),
        JSON.stringify(input.payload),
        input.reason,
        input.compensation == null ? null : JSON.stringify(input.compensation),
        evaluation.tier,
        evaluation.reason,
        status,
        evaluation.policyVersion,
        decidedByEngine ? POLICY_ENGINE.type : null,
        decidedByEngine ? POLICY_ENGINE.id : null,
        decidedByEngine,
      ],
    );
    const action = toAction(inserted.rows[0]!);

    await appendAudit(client, {
      actor: { type: 'agent', id: action.agentId },
      eventType: 'action.proposed',
      subject: { type: 'action', id: action.id },
      caseId: action.caseId,
      payload: {
        type: action.type,
        target: action.target,
        payload: action.payload,
        reason: action.reason,
        compensation: action.compensation,
      },
    });
    await appendAudit(client, {
      actor: POLICY_ENGINE,
      eventType: 'action.evaluated',
      subject: { type: 'action', id: action.id },
      caseId: action.caseId,
      policyVersion: evaluation.policyVersion,
      payload: { tier: evaluation.tier, decision: evaluation.decision, reason: evaluation.reason, rule: evaluation.rule },
    });
    return action;
  });
}

export interface DecideActionInput {
  approve: boolean;
  by: Actor;
  comment?: string | null;
}

/** A human approves or rejects a queued action. Throws ConflictError if it is no longer queued. */
export async function decideAction(pool: Pool, id: string, input: DecideActionInput): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const current = await client.query<ActionRow>('SELECT * FROM actions WHERE id = $1 FOR UPDATE', [id]);
    const row = current.rows[0];
    if (!row) throw new NotFoundError('Action', id);
    const to: ActionStatus = input.approve ? 'approved' : 'rejected';
    if (row.status !== 'queued') throw new ConflictError(`Action ${id} is ${row.status}, not queued`);
    assertTransition(row.status, to);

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
      payload: { comment: action.decision?.comment ?? null, tier: action.riskTier },
    });
    return action;
  });
}

export async function getAction(pool: Pool, id: string): Promise<Action> {
  const result = await pool.query<ActionRow>('SELECT * FROM actions WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Action', id);
  return toAction(row);
}

export interface ActionQuery {
  status?: ActionStatus;
  caseId?: string;
  limit?: number;
}

/** Oldest first, so a queue is worked through in arrival order. */
export async function listActions(pool: Pool, query: ActionQuery = {}): Promise<Action[]> {
  const result = await pool.query<ActionRow>(
    `SELECT * FROM actions
     WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR case_id = $2)
     ORDER BY created_at, id
     LIMIT $3`,
    [query.status ?? null, query.caseId ?? null, query.limit ?? 200],
  );
  return result.rows.map(toAction);
}

export async function listActionsForCase(pool: Pool, caseId: string): Promise<Action[]> {
  return listActions(pool, { caseId, limit: 1000 });
}
