import { ConflictError, NotFoundError, type Actor, type Agent, type AgentRuntime, type AgentStatus } from '@trimtab/core';
import { assignAgentWithin } from './assignment-store.ts';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface AgentRow {
  id: string;
  description: string;
  status: AgentStatus;
  paused_reason: string | null;
  token_hash: string | null;
  token_created_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    description: row.description,
    status: row.status,
    pausedReason: row.paused_reason,
    hasToken: row.token_hash !== null,
    tokenCreatedAt: row.token_created_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const UNIQUE_VIOLATION = '23505';

export interface RegisterAgentInput {
  id: string;
  description: string;
  tokenHash: string;
  by: Actor;
  /** What it runs on (ADR 0028), recorded as its assignment in the same transaction; none if absent. */
  worksWith?: { runtime: AgentRuntime; model: string | null };
}

/**
 * Registers agents that don't exist yet, without a token, e.g. the roles Trimtab starts, which
 * authenticate with run tokens only (ADR 0010). Each one it adds is audited; existing ones are left
 * as they are. Returns the ids it added.
 */
export async function ensureAgents(pool: Pool, agents: readonly { id: string; description: string }[], by: Actor): Promise<string[]> {
  if (agents.length === 0) return [];
  return withTransaction(pool, async (client) => {
    const added: string[] = [];
    for (const agent of agents) {
      const inserted = await client.query('INSERT INTO agents (id, description) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [agent.id, agent.description]);
      if (inserted.rowCount === 0) continue;
      await appendAudit(client, { actor: by, eventType: 'agent.registered', subject: { type: 'agent', id: agent.id }, payload: { description: agent.description } });
      added.push(agent.id);
    }
    return added;
  });
}

export async function registerAgent(pool: Pool, input: RegisterAgentInput): Promise<Agent> {
  return withTransaction(pool, async (client) => {
    let row: AgentRow | undefined;
    try {
      const inserted = await client.query<AgentRow>(
        `INSERT INTO agents (id, description, token_hash, token_created_at)
         VALUES ($1, $2, $3, now())
         RETURNING *`,
        [input.id, input.description, input.tokenHash],
      );
      row = inserted.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) throw new ConflictError(`Agent ${input.id} already exists`);
      throw error;
    }
    const agent = toAgent(row!);
    await appendAudit(client, {
      actor: input.by,
      eventType: 'agent.registered',
      subject: { type: 'agent', id: agent.id },
      payload: { description: agent.description },
    });
    if (input.worksWith) await assignAgentWithin(client, { agentId: agent.id, ...input.worksWith, pricing: null, by: input.by });
    return agent;
  });
}

export async function getAgent(pool: Pool, id: string): Promise<Agent> {
  const result = await pool.query<AgentRow>('SELECT * FROM agents WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Agent', id);
  return toAgent(row);
}

export async function findAgentByTokenHash(pool: Pool, tokenHash: string): Promise<Agent | null> {
  const result = await pool.query<AgentRow>('SELECT * FROM agents WHERE token_hash = $1', [tokenHash]);
  const row = result.rows[0];
  return row ? toAgent(row) : null;
}

export async function listAgents(pool: Pool): Promise<Agent[]> {
  const result = await pool.query<AgentRow>('SELECT * FROM agents ORDER BY id');
  return result.rows.map(toAgent);
}

async function lockAgent(client: PoolClient, id: string): Promise<AgentRow> {
  const result = await client.query<AgentRow>('SELECT * FROM agents WHERE id = $1 FOR UPDATE', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Agent', id);
  return row;
}

/** Pauses or resumes an agent. Throws ConflictError if it already has that status. */
/** Pauses (with a reason) or resumes an agent, audited as `agent.paused` / `agent.resumed`. */
export async function setAgentStatus(pool: Pool, id: string, status: AgentStatus, by: Actor, reason: string | null = null): Promise<Agent> {
  return withTransaction(pool, async (client) => {
    const current = await lockAgent(client, id);
    if (current.status === status) throw new ConflictError(`Agent ${id} is already ${status}`);
    const pausedReason = status === 'paused' ? reason : null;
    const updated = await client.query<AgentRow>(
      'UPDATE agents SET status = $2, paused_reason = $3, updated_at = now() WHERE id = $1 RETURNING *',
      [id, status, pausedReason],
    );
    await appendAudit(client, {
      actor: by,
      eventType: status === 'paused' ? 'agent.paused' : 'agent.resumed',
      subject: { type: 'agent', id },
      payload: pausedReason ? { reason: pausedReason } : {},
    });
    return toAgent(updated.rows[0]!);
  });
}

/** Replaces the agent's token; the old one stops working immediately. */
export async function replaceAgentToken(pool: Pool, id: string, tokenHash: string, by: Actor): Promise<Agent> {
  return withTransaction(pool, async (client) => {
    await lockAgent(client, id);
    const updated = await client.query<AgentRow>(
      'UPDATE agents SET token_hash = $2, token_created_at = now(), updated_at = now() WHERE id = $1 RETURNING *',
      [id, tokenHash],
    );
    await appendAudit(client, {
      actor: by,
      eventType: 'agent.token_rotated',
      subject: { type: 'agent', id },
      payload: {},
    });
    return toAgent(updated.rows[0]!);
  });
}
