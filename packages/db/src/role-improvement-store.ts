import {
  ConflictError,
  NotFoundError,
  diffAmendedFields,
  type Actor,
  type ActorType,
  type CorrectionExample,
  type JsonObject,
  type RoleCorrectionPattern,
  type RoleImprovementProposal,
  type RoleImprovementStatus,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool } from './pool.ts';

interface CorrectionRow {
  id: string;
  case_id: string;
  case_number: number | null;
  type: string;
  status: string;
  target: JsonObject;
  payload: JsonObject;
  original_target: JsonObject | null;
  original_payload: JsonObject | null;
  amended_by_type: ActorType | null;
  amended_by_id: string | null;
  amended_at: Date | null;
  amendment_comment: string | null;
  decided_by_type: ActorType | null;
  decided_by_id: string | null;
  decided_at: Date | null;
  decision_comment: string | null;
  updated_at: Date;
}

interface ProposalRow {
  id: string;
  agent_id: string;
  status: RoleImprovementStatus;
  summary: string;
  base_markdown: string;
  proposed_markdown: string;
  evidence_action_ids: string[];
  patterns: RoleCorrectionPattern[];
  created_by_type: ActorType;
  created_by_id: string;
  decided_by_type: ActorType | null;
  decided_by_id: string | null;
  decision_comment: string | null;
  created_at: Date;
  decided_at: Date | null;
}

function toProposal(row: ProposalRow): RoleImprovementProposal {
  return {
    id: row.id,
    agentId: row.agent_id,
    status: row.status,
    summary: row.summary,
    baseMarkdown: row.base_markdown,
    proposedMarkdown: row.proposed_markdown,
    evidenceActionIds: row.evidence_action_ids ?? [],
    patterns: Array.isArray(row.patterns) ? row.patterns : [],
    createdBy: { type: row.created_by_type, id: row.created_by_id },
    decidedBy: row.decided_by_type && row.decided_by_id ? { type: row.decided_by_type, id: row.decided_by_id } : null,
    decisionComment: row.decision_comment,
    createdAt: row.created_at.toISOString(),
    decidedAt: row.decided_at?.toISOString() ?? null,
  };
}

/**
 * Lists recent human amendments and rejections for an agent, newest first.
 * Actions amended by a human count as `amended` (even if later approved); actions rejected by a
 * human without an amendment count as `rejected`.
 */
export async function listAgentCorrections(pool: Pool, agentId: string, limit = 100): Promise<CorrectionExample[]> {
  const result = await pool.query<CorrectionRow>(
    `SELECT a.id, a.case_id, c.number AS case_number, a.type, a.status,
            a.target, a.payload, a.original_target, a.original_payload,
            a.amended_by_type, a.amended_by_id, a.amended_at, a.amendment_comment,
            a.decided_by_type, a.decided_by_id, a.decided_at, a.decision_comment, a.updated_at
     FROM actions a
     LEFT JOIN cases c ON c.id = a.case_id
     WHERE a.agent_id = $1
       AND (
         (a.amended_at IS NOT NULL AND a.amended_by_type = 'human')
         OR (a.status = 'rejected' AND a.decided_by_type = 'human')
       )
     ORDER BY COALESCE(a.amended_at, a.decided_at, a.updated_at) DESC
     LIMIT $2`,
    [agentId, limit],
  );

  return result.rows.map((row) => {
    const isAmended = row.amended_at !== null && row.amended_by_type === 'human' && row.amended_by_id !== null;
    const amendedFields =
      isAmended && row.original_target && row.original_payload
        ? diffAmendedFields(
            { target: row.original_target, payload: row.original_payload },
            { target: row.target, payload: row.payload },
          )
        : [];
    const comment = isAmended
      ? row.amendment_comment ?? row.decision_comment
      : row.decision_comment;
    const by: Actor = isAmended
      ? { type: row.amended_by_type!, id: row.amended_by_id! }
      : { type: row.decided_by_type ?? 'human', id: row.decided_by_id ?? 'unknown' };
    const at = (isAmended ? row.amended_at : row.decided_at ?? row.updated_at)!.toISOString();

    return {
      actionId: row.id,
      caseId: row.case_id,
      caseNumber: row.case_number,
      type: row.type,
      kind: isAmended ? 'amended' : 'rejected',
      comment,
      amendedFields,
      at,
      by,
    };
  });
}

export interface InsertRoleImprovementInput {
  agentId: string;
  summary: string;
  baseMarkdown: string;
  proposedMarkdown: string;
  proposedSha256: string;
  evidenceActionIds: string[];
  patterns: RoleCorrectionPattern[];
  by: Actor;
}

export async function insertRoleImprovementProposal(pool: Pool, input: InsertRoleImprovementInput): Promise<RoleImprovementProposal> {
  return withTransaction(pool, async (client) => {
    const result = await client.query<ProposalRow>(
      `INSERT INTO role_improvement_proposals
         (agent_id, status, summary, base_markdown, proposed_markdown, evidence_action_ids, patterns, created_by_type, created_by_id)
       VALUES ($1, 'pending', $2, $3, $4, $5::uuid[], $6::jsonb, $7, $8)
       RETURNING *`,
      [
        input.agentId,
        input.summary,
        input.baseMarkdown,
        input.proposedMarkdown,
        input.evidenceActionIds,
        JSON.stringify(input.patterns),
        input.by.type,
        input.by.id,
      ],
    );
    const proposal = toProposal(result.rows[0]!);
    await appendAudit(client, {
      eventType: 'role_improvement.proposed',
      actor: input.by,
      subject: { type: 'agent', id: proposal.agentId },
      payload: {
        proposalId: proposal.id,
        agentId: proposal.agentId,
        summary: proposal.summary,
        proposedSha256: input.proposedSha256,
        evidenceActionIds: proposal.evidenceActionIds,
      },
    });
    return proposal;
  });
}

export async function getRoleImprovementProposal(pool: Pool, id: string): Promise<RoleImprovementProposal | null> {
  const result = await pool.query<ProposalRow>('SELECT * FROM role_improvement_proposals WHERE id = $1', [id]);
  return result.rows[0] ? toProposal(result.rows[0]) : null;
}

export async function listRoleImprovementProposals(pool: Pool, agentId: string, limit = 25): Promise<RoleImprovementProposal[]> {
  const result = await pool.query<ProposalRow>(
    `SELECT * FROM role_improvement_proposals
     WHERE agent_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [agentId, limit],
  );
  return result.rows.map(toProposal);
}

export async function decideRoleImprovementProposal(
  pool: Pool,
  id: string,
  decision: { approve: boolean; by: Actor; comment?: string; proposedSha256: string },
): Promise<RoleImprovementProposal> {
  return withTransaction(pool, async (client) => {
    const locked = await client.query<ProposalRow>('SELECT * FROM role_improvement_proposals WHERE id = $1 FOR UPDATE', [id]);
    const existing = locked.rows[0];
    if (!existing) throw new NotFoundError('Role improvement proposal', id);
    if (existing.status !== 'pending') {
      throw new ConflictError(`Role improvement proposal ${id} is already ${existing.status}`);
    }
    const nextStatus: RoleImprovementStatus = decision.approve ? 'approved' : 'rejected';
    const updated = await client.query<ProposalRow>(
      `UPDATE role_improvement_proposals
       SET status = $2,
           decided_by_type = $3,
           decided_by_id = $4,
           decision_comment = $5,
           decided_at = now()
       WHERE id = $1
       RETURNING *`,
      [id, nextStatus, decision.by.type, decision.by.id, decision.comment?.trim() || null],
    );
    const proposal = toProposal(updated.rows[0]!);
    await appendAudit(client, {
      eventType: decision.approve ? 'role_improvement.approved' : 'role_improvement.rejected',
      actor: decision.by,
      subject: { type: 'agent', id: proposal.agentId },
      payload: {
        proposalId: proposal.id,
        agentId: proposal.agentId,
        proposedSha256: decision.proposedSha256,
        ...(proposal.decisionComment ? { comment: proposal.decisionComment } : {}),
      },
    });
    return proposal;
  });
}
