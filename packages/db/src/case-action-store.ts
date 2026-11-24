import { randomUUID } from 'node:crypto';
import type { Action, ActionStatus, Actor, Case, CaseStatus, JsonObject, RiskTier } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool } from './pool.ts';

export class NotFoundError extends Error {
  constructor(what: string, id: string) {
    super(`${what} ${id} not found`);
    this.name = 'NotFoundError';
  }
}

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
  status: ActionStatus;
  policy_version: string | null;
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
    status: row.status,
    policyVersion: row.policy_version,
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

export interface ProposeActionInput {
  caseId: string;
  agentId: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  reason: string;
  compensation?: JsonObject | null;
}

/** Records what an agent wants to do. Nothing is executed; the action waits for the policy engine. */
export async function proposeAction(pool: Pool, input: ProposeActionInput): Promise<Action> {
  return withTransaction(pool, async (client) => {
    const parent = await client.query('SELECT 1 FROM cases WHERE id = $1 FOR SHARE', [input.caseId]);
    if (parent.rowCount === 0) throw new NotFoundError('Case', input.caseId);
    const inserted = await client.query<ActionRow>(
      `INSERT INTO actions (id, case_id, agent_id, type, target, payload, reason, compensation, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'proposed')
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
    return action;
  });
}

export async function getAction(pool: Pool, id: string): Promise<Action> {
  const result = await pool.query<ActionRow>('SELECT * FROM actions WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Action', id);
  return toAction(row);
}

export async function listActionsForCase(pool: Pool, caseId: string): Promise<Action[]> {
  const result = await pool.query<ActionRow>('SELECT * FROM actions WHERE case_id = $1 ORDER BY created_at, id', [caseId]);
  return result.rows.map(toAction);
}
