import { NotFoundError, type Actor, type ActorType, type AgentAssignment, type AgentRuntime, type ModelPricing } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface AssignmentRow {
  agent_id: string;
  runtime: AgentRuntime;
  model: string | null;
  input_usd_per_mtok: string | null;
  output_usd_per_mtok: string | null;
  assigned_by_type: ActorType;
  assigned_by_id: string;
  assigned_at: Date;
}

function toAssignment(row: AssignmentRow): AgentAssignment {
  return {
    agentId: row.agent_id,
    runtime: row.runtime,
    model: row.model,
    // numeric comes back as a string, to keep its precision.
    pricing:
      row.input_usd_per_mtok === null || row.output_usd_per_mtok === null
        ? null
        : { inputUsdPerMTok: Number(row.input_usd_per_mtok), outputUsdPerMTok: Number(row.output_usd_per_mtok) },
    assignedBy: { type: row.assigned_by_type, id: row.assigned_by_id },
    assignedAt: row.assigned_at.toISOString(),
  };
}

/** Every agent's assignment, by agent id (ADR 0028). */
export async function listAssignments(pool: Pool): Promise<AgentAssignment[]> {
  const result = await pool.query<AssignmentRow>('SELECT * FROM agent_assignments ORDER BY agent_id');
  return result.rows.map(toAssignment);
}

export async function getAssignment(pool: Pool, agentId: string): Promise<AgentAssignment | null> {
  const result = await pool.query<AssignmentRow>('SELECT * FROM agent_assignments WHERE agent_id = $1', [agentId]);
  return result.rows[0] ? toAssignment(result.rows[0]) : null;
}

export interface AssignInput {
  agentId: string;
  runtime: AgentRuntime;
  model: string | null;
  pricing: ModelPricing | null;
  by: Actor;
}

/**
 * Sets which runtime and model an agent works with, audited as `agent.assigned` with what it was
 * before. Runs already requested keep what they were requested with.
 */
export async function assignAgent(pool: Pool, input: AssignInput): Promise<AgentAssignment> {
  return withTransaction(pool, (client) => assignAgentWithin(client, input));
}

/** assignAgent inside a transaction the caller holds, e.g. the one registering the agent. */
export async function assignAgentWithin(client: PoolClient, input: AssignInput): Promise<AgentAssignment> {
  const agent = await client.query('SELECT 1 FROM agents WHERE id = $1 FOR UPDATE', [input.agentId]);
  if (agent.rowCount === 0) throw new NotFoundError('Agent', input.agentId);
  const previous = await client.query<AssignmentRow>('SELECT * FROM agent_assignments WHERE agent_id = $1', [input.agentId]);
  const saved = await client.query<AssignmentRow>(
    `INSERT INTO agent_assignments (agent_id, runtime, model, input_usd_per_mtok, output_usd_per_mtok, assigned_by_type, assigned_by_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (agent_id) DO UPDATE
       SET runtime = $2, model = $3, input_usd_per_mtok = $4, output_usd_per_mtok = $5,
           assigned_by_type = $6, assigned_by_id = $7, assigned_at = now()
     RETURNING *`,
    [
      input.agentId,
      input.runtime,
      input.model,
      input.pricing?.inputUsdPerMTok ?? null,
      input.pricing?.outputUsdPerMTok ?? null,
      input.by.type,
      input.by.id,
    ],
  );
  // An upsert with RETURNING always returns its row.
  const assignment = toAssignment(saved.rows[0]!);
  const before = previous.rows[0] ? toAssignment(previous.rows[0]) : null;
  await appendAudit(client, {
    actor: input.by,
    eventType: 'agent.assigned',
    subject: { type: 'agent', id: input.agentId },
    payload: {
      runtime: assignment.runtime,
      model: assignment.model,
      pricing: assignment.pricing ? { ...assignment.pricing } : null,
      before: before ? { runtime: before.runtime, model: before.model } : null,
    },
  });
  return assignment;
}
