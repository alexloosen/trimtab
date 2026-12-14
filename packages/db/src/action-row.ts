import type { Action, ActionStatus, ActorType, JsonObject, RiskTier } from '@trimtab/core';

/** A row of the actions table. Internal to the db package: the stores hand out Action objects. */
export interface ActionRow {
  repository?: string | null;
  requires_two: boolean;
  first_approval_by: string | null;
  revision: number;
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
  execution_started_at: Date | null;
  execution_mode: 'simulated' | 'pending' | 'internal' | 'real' | null;
  execution_finished_at: Date | null;
  execution_attempts: number;
  execution_connector: string | null;
  reconciliation: NonNullable<Action['execution']>['reconciliation'];
  execution_result: JsonObject | null;
  execution_error: string | null;
  original_target: JsonObject | null;
  original_payload: JsonObject | null;
  amended_by_type: ActorType | null;
  amended_by_id: string | null;
  amended_at: Date | null;
  amendment_comment: string | null;
  run_id: string | null;
  requested_by_type: ActorType | null;
  requested_by_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export function toAction(row: ActionRow): Action {
  return {
    ...(row.requires_two && { firstApprovalBy: row.first_approval_by }),
    ...(row.repository && { repository: row.repository }),
    id: row.id,
    revision: row.revision,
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
    execution: row.execution_started_at
      ? {
          attemptId: row.id + ':' + row.execution_attempts,
          connectorId: row.execution_connector ?? null,
          reconciliation: row.reconciliation ?? null,
          startedAt: row.execution_started_at.toISOString(),
          finishedAt: row.execution_finished_at?.toISOString() ?? null,
          attempts: row.execution_attempts,
          result: row.execution_result,
          error: row.execution_error,
        }
      : null,
    amendment:
      row.amended_at && row.amended_by_type && row.amended_by_id && row.original_target && row.original_payload
        ? {
            by: { type: row.amended_by_type, id: row.amended_by_id },
            at: row.amended_at.toISOString(),
            comment: row.amendment_comment,
            original: { target: row.original_target, payload: row.original_payload },
          }
        : null,
    runId: row.run_id,
    requestedBy: row.requested_by_type && row.requested_by_id ? { type: row.requested_by_type, id: row.requested_by_id } : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
